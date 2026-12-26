export const decoder = new TextDecoder('utf-8', { fatal: true })
const maxLine = 4 * 1024 * 1024

export class ExportInputError extends Error {
  constructor(readonly reason: 'partial_line' | 'line_limit') {
    super(reason)
  }
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected array')
  return value
}

export function required(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error('Expected string')
  return value
}

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected message text')
  return value
}

export function* jsonLines(data: Buffer, appendedRecords = false): Generator<unknown> {
  for (let start = 0; start < data.length; ) {
    const next = data.indexOf(10, start)
    const end = next === -1 ? data.length : next
    if (end - start > maxLine) throw new ExportInputError('line_limit')
    if (next === -1 && appendedRecords) throw new ExportInputError('partial_line')
    const line = decoder.decode(data.subarray(start, end)).trim()
    start = end + 1
    if (line) yield JSON.parse(line)
  }
}
