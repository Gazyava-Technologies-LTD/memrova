import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { resolve } from 'node:path'
import { zstdDecompressSync, gunzipSync } from 'node:zlib'
import type { DatabaseSync } from 'node:sqlite'
import { atomic, hash, ingest, prepareCache, report, type Accept, type ImportOptions } from './shared.js'
import { codexTurns, type CodexTurn } from './codex-turns.js'
import { claudeLinks } from './claude-links.js'
import { claude, codex, object, session } from './records.js'

export interface LogOptions extends ImportOptions {
  source: 'codex' | 'claude-code'
  rescan?: boolean
  onCodexTurn?: (turn: CodexTurn) => void
}
interface Checkpoint {
  bytes: number
  signature: string
  seq: number
  skip_partial: number
  context_pos: number
}

const maxLine = 4 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const decode = (line: Buffer) => object(JSON.parse(decoder.decode(line)))

function reader(fd: number, path: string) {
  const info = fstatSync(fd)
  if (!info.isFile() || !Number.isSafeInteger(info.size)) throw new Error('Invalid transcript file')
  const read = (offset: number, count: number) => {
    const bytes = Buffer.alloc(count)
    if (readSync(fd, bytes, 0, count, offset) !== count) throw new Error('Transcript changed during scan')
    return bytes
  }
  if (!/\.(gz|zst|zstd)$/i.test(path)) return { size: info.size, read }
  if (info.size > 64 * 1024 * 1024) throw new Error('Archive too large')
  const decompress = /\.gz$/i.test(path) ? gunzipSync : zstdDecompressSync
  const body = decompress(read(0, info.size), { maxOutputLength: 128 * 1024 * 1024 })
  return { size: body.length, read: (offset: number, count: number) => body.subarray(offset, offset + count) }
}

function* lines(input: ReturnType<typeof reader>, offset: number) {
  let pending = Buffer.alloc(0)
  while (offset < input.size) {
    const count = Math.min(input.size - offset, 65536)
    const data = Buffer.concat([pending, input.read(offset, count)])
    offset += count
    let start = 0
    for (;;) {
      const end = data.indexOf(10, start)
      if (end === -1) break
      yield { line: data.subarray(start, end), complete: true }
      start = end + 1
    }
    pending = data.subarray(start)
    if (pending.length > maxLine) break
  }
  if (pending.length) yield { line: pending, complete: false }
}

// Polling is safe across process restarts. Confirm both ends of the processed
// prefix before resuming an append-only transcript after rotation/truncation.
export function scanLog(cache: DatabaseSync, options: LogOptions, accept: Accept) {
  if (options.source !== 'codex' && options.source !== 'claude-code')
    throw new Error('Unsupported history source')
  prepareCache(cache, options)
  const result = report()
  const file = hash(options.source, options.profile, options.project, resolve(options.path))
  const fd = openSync(options.path, 'r')
  try {
    const input = reader(fd, options.path)
    const signature = (length: number) => {
      const sample = Math.min(4096, length)
      return hash(input.read(0, sample), input.read(length - sample, sample))
    }
    const last = cache.prepare('SELECT * FROM import_offsets WHERE source_key=?').get(file) as unknown as
      | Checkpoint
      | undefined
    const checkpoint =
      last && last.bytes <= input.size && signature(last.bytes) === last.signature ? last : undefined
    const privatePartial = checkpoint?.skip_partial === 2 ? checkpoint.bytes : undefined
    const cursor =
      !(options.rescan === true && options.importExisting === true) && checkpoint
        ? checkpoint
        : { bytes: 0, seq: 0, context_pos: 0, skip_partial: 0, signature: '' }
    // A verified, fully consumed file needs no transaction. A partial record or
    // an explicit historical rescan must still go through the policy checks.
    if (cursor === checkpoint && cursor.bytes === input.size) return result
    const initialSkip = !last && options.importExisting !== true && options.since === undefined
    let meta: ReturnType<typeof decode> | undefined
    let turn: ReturnType<typeof decode> | undefined
    if (cursor.bytes && options.source === 'codex' && input.size > cursor.bytes) {
      meta = decode(lines(input, 0).next().value!.line)
      if (cursor.context_pos) turn = decode(lines(input, cursor.context_pos).next().value!.line)
    }
    const turns =
      options.source === 'codex' && options.onCodexTurn
        ? codexTurns(cache, options, file, cursor.bytes, options.onCodexTurn)
        : undefined
    const links =
      options.source === 'claude-code' ? claudeLinks(cache, options, file, cursor.bytes > 0) : undefined
    const stream = lines(input, cursor.bytes)
    let done = false
    while (!done) {
      atomic(cache, () => {
        if (cursor.bytes === 0) links?.clear()
        for (let count = 0; count < 128; count++) {
          const item = stream.next()
          if (item.done) {
            done = true
            break
          }
          const { line, complete } = item.value
          // A historical rescan can start before a line first seen during a private interval.
          if (cursor.bytes === privatePartial) cursor.skip_partial = 2
          if (line.length > maxLine) {
            result.stopped = 'line_limit'
            done = true
            break
          }
          if (!complete) {
            if (options.paused || options.privateMode) cursor.skip_partial = 2
            else if (initialSkip) cursor.skip_partial = 1
            result.stopped = 'partial_line'
            done = true
            break
          }
          let row, value
          try {
            value = decode(line)
            if (options.source === 'claude-code') row = claude(value, result, cursor.seq)
            else if (cursor.bytes === 0) {
              meta = value
              session(meta)
            } else if (value.type === 'turn_context') {
              turn = value
              session(meta!, turn)
              cursor.context_pos = cursor.bytes
            } else row = codex(value, session(meta!, turn), result, cursor.seq)
          } catch {
            result.stopped = 'unknown_format'
            done = true
            break
          }
          let accepted: string | undefined
          if (row) {
            if (initialSkip || cursor.skip_partial === 1) row.skip = true
            const policy = cursor.skip_partial === 2 ? { ...options, privateMode: true } : options
            const countBefore = result.added
            const id = ingest(cache, policy, row, result, accept, links?.parent(value))
            if (id && result.added > countBefore) accepted = id
            // Some 2.1.358 turns give a separate opaque block its own UUID.
            // Only bridge that exact shape. Never store the block or its contents.
            const parts = (value.message as { content?: unknown } | undefined)?.content
            if (
              links &&
              !id &&
              !row.skip &&
              !cursor.skip_partial &&
              value.type === 'assistant' &&
              Array.isArray(parts) &&
              parts.length > 0 &&
              parts.every((item) => item?.type === 'thinking' || item?.type === 'redacted_thinking')
            )
              links.attachment(value, true)
            else links?.accepted(value, id)
            cursor.seq++
          } else if (links && value.type === 'attachment') {
            if (initialSkip || cursor.skip_partial) links.clear()
            else links.attachment(value)
          }
          turns?.observe(
            value,
            meta,
            row,
            accepted,
            !initialSkip && !cursor.skip_partial && !options.paused && !options.privateMode,
          )
          cursor.skip_partial = 0
          cursor.bytes += line.length + 1
        }
        // A rescan may be interrupted between batches. Keep the existing private
        // barrier on disk until the protected line has a durable denied ID.
        if (privatePartial !== undefined && cursor.bytes <= privatePartial) return
        turns?.save(
          cursor.bytes,
          !!cursor.skip_partial ||
            !!options.paused ||
            !!options.privateMode ||
            (result.stopped !== null && result.stopped !== 'partial_line'),
        )
        cache
          .prepare('INSERT OR REPLACE INTO import_offsets VALUES(?, ?, ?, ?, ?, ?)')
          .run(
            file,
            cursor.bytes,
            signature(cursor.bytes),
            cursor.seq,
            cursor.skip_partial,
            cursor.context_pos,
          )
      })
    }
    return result
  } finally {
    closeSync(fd)
  }
}
