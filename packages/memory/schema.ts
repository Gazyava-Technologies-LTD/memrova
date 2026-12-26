import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { redact } from '../adapters/privacy.js'

const text = (length: number) =>
  z
    .string()
    .min(1)
    .max(length)
    .refine((s) => s.trim() !== '' && !s.includes('\0') && redact(s) === s, 'Unsafe text')
const id = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/)
  .refine((s) => redact(s) === s)
const source = z.strictObject({ message_id: id, conversation_id: id.optional() })
const head = z.string().regex(/^[a-f0-9]{7,64}$/i)
const branch = text(256).refine((s) => !/[\r\n]/.test(s))

export const memorySchema = z
  .strictObject({
    kind: z.enum([
      'preference',
      'instruction',
      'fact',
      'environment',
      'architecture',
      'decision',
      'relationship',
      'task',
      'progress',
      'problem',
      'solution',
      'mistake',
    ]),
    body: text(8192),
    status: z.enum([
      'verified',
      'user_stated',
      'observed',
      'inferred',
      'unverified',
      'outdated',
      'conflicted',
    ]),
    evidence: z.array(source).min(1).max(64),
    branch: branch.optional(),
    worktree: text(256).optional(),
    model: text(256).optional(),
    device: id.optional(),
    reason: text(1024).optional(),
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
    lifecycle: z.enum(['in_progress', 'blocked', 'done']).optional(),
    expires_at: z.iso.datetime().optional(),
    verification: z
      .strictObject({
        command: text(1024),
        result: text(2048),
        head,
        evidence: id,
      })
      .optional(),
    edges: z
      .array(
        z.strictObject({
          relation: z.enum(['uses', 'depends_on', 'decided_in', 'fixes', 'supersedes', 'verified_by']),
          target: id,
          evidence: id,
        }),
      )
      .max(32)
      .optional(),
  })
  .refine(
    (value) => value.status !== 'verified' || !!value.verification,
    'Verified memory requires a reproducible check, version and result',
  )
  .refine((value) => !value.worktree || !!value.branch, 'A worktree requires a branch')

const path = text(512).refine((p) => !/(^\/|\\|:|[\x00-\x1f]|(^|\/)\.{1,2}(\/|$))/.test(p))
const hashes = z.record(path, z.string().regex(/^[a-f0-9]{64}$/))
const steps = z.array(text(2048)).max(32)

export const handoffSchema = z
  .strictObject({
    task_id: id,
    project_id: id.optional(),
    branch,
    worktree: text(256).optional(),
    head: head.optional(),
    goal: text(2048),
    done: steps,
    checks: z
      .array(
        z.strictObject({
          name: text(256),
          result: text(1024),
          evidence: id,
        }),
      )
      .max(32),
    pending: steps,
    failed_attempts: steps,
    dirty_paths: z.array(path).max(128),
    dirty_hashes: hashes.optional(),
    next: text(2048),
    sources: z.array(id).min(1).max(64),
    updated_at: z.iso.datetime().optional(),
    lifecycle: z.enum(['in_progress', 'blocked', 'done']).optional(),
  })
  .refine(
    (value) => Object.keys(value.dirty_hashes ?? {}).every((p) => value.dirty_paths.includes(p)),
    'Dirty file hashes require a matching relative path',
  )

export type Memory = z.infer<typeof memorySchema>
export type Handoff = z.infer<typeof handoffSchema>

export function evidenceIds(payload: Memory | Handoff): string[] {
  return [
    ...new Set(
      'goal' in payload
        ? [...payload.sources, ...payload.checks.map((check) => check.evidence)]
        : [
            ...payload.evidence.map((source) => source.message_id),
            ...(payload.verification ? [payload.verification.evidence] : []),
            ...(payload.edges ?? []).map((edge) => edge.evidence),
          ],
    ),
  ]
}

export const contextInput = z.strictObject({
  branch,
  worktree: text(256).optional(),
  task_id: id.optional(),
  device: id.optional(),
  head: head.optional(),
  files: hashes.optional(),
  budget: z.int().nonnegative().max(100_000).default(4000),
  remaining: z.int().nonnegative().optional(),
  reserve: z.int().nonnegative().default(512),
  agent: id.optional(),
  query: text(512).optional(),
})

export function fingerprint(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC').replace(/\s+/gu, '')).digest('hex')
}

// Missing origin tags do not make a previously emitted packet independent evidence.
export function isRecursive(db: DatabaseSync, stream: string, value: string): boolean {
  if (/<memrova-(context|internal)\b/i.test(value)) return true
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_fingerprints'").get()) return false
  return !!db
    .prepare('SELECT 1 FROM context_fingerprints WHERE stream=? AND digest=?')
    .get(stream, fingerprint(value))
}
