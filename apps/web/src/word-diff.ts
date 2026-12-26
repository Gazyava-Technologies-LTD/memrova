type Change = 'same' | 'added' | 'removed'
export type DiffPart = { change: Change; text: string }

const tokens = (text: string) => text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) ?? []

export function wordDiff(before: string, after: string): DiffPart[] {
  if (before === after) return [{ change: 'same', text: before }]
  const left = tokens(before)
  const right = tokens(after)
  let start = 0
  let endLeft = left.length
  let endRight = right.length
  while (start < endLeft && start < endRight && left[start] === right[start]) start++
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
    endLeft--
    endRight--
  }
  const parts: DiffPart[] = []
  function append(change: Change, text: string) {
    if (!text) return
    const previous = parts.at(-1)
    if (previous?.change === change) previous.text += text
    else parts.push({ change, text })
  }
  append('same', left.slice(0, start).join(''))

  const rows = endLeft - start + 1
  const columns = endRight - start + 1
  if (rows * columns > 1_000_000) {
    append('removed', left.slice(start, endLeft).join(''))
    append('added', right.slice(start, endRight).join(''))
  } else {
    // A bounded longest common subsequence preserves unchanged words within edited paragraphs.
    const lengths = new Uint16Array(rows * columns)
    for (let i = rows - 2; i >= 0; i--) {
      for (let j = columns - 2; j >= 0; j--) {
        const index = i * columns + j
        lengths[index] =
          left[start + i] === right[start + j]
            ? 1 + lengths[index + columns + 1]
            : Math.max(lengths[index + columns], lengths[index + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < rows - 1 || j < columns - 1) {
      if (i < rows - 1 && j < columns - 1 && left[start + i] === right[start + j]) {
        append('same', left[start + i])
        i++
        j++
      } else if (
        i < rows - 1 &&
        (j === columns - 1 || lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1])
      ) {
        append('removed', left[start + i++])
      } else {
        append('added', right[start + j++])
      }
    }
  }
  append('same', left.slice(endLeft).join(''))
  return parts
}
