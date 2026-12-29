const stopWords = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have how i in into is it its may of on or our should that the their there these they this to up was were what when where which who will with would you your ' +
    'а без был была были было в во для до его ее её если и из или их к как ко когда ли между мы на не но о об он она по под при с со так то у что это этот'
  ).split(' '),
)

export function lexicalTerms(text: string) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu))]
    .filter((term) => !stopWords.has(term))
    .slice(0, 32)
}

export function literalParts(text: string) {
  return (text.match(/[\p{L}\p{M}\p{N}_./\\:-]+/gu) ?? []).map((part) => part.replace(/[.:]+$/u, ''))
}

function isTechnicalLiteral(part: string) {
  const path = part.split(/[/\\]/u)
  return (
    /[\p{L}\p{N}]/u.test(part) &&
    (/^--[a-z][\w-]*$/i.test(part) ||
      /^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(part) ||
      /^[A-Z]+[0-9]{2,}$/.test(part) ||
      /^(?=[a-zA-Z0-9]*[a-z][A-Z])[a-zA-Z][a-zA-Z0-9]+$/.test(part) ||
      /^[\p{L}\p{N}_-]+\.[a-z][a-z0-9]{0,7}$/iu.test(part) ||
      (path.length > 1 && (/^[./\\]/u.test(part) || path.length > 2 || /[:._\d-]/u.test(part))))
  )
}

export function technicalLiterals(text: string) {
  return [
    ...new Set(
      literalParts(text)
        .filter(isTechnicalLiteral)
        .map((part) => part.toLowerCase()),
    ),
  ].slice(0, 32)
}

export function literalPhrase(literal: string) {
  return (literal.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ')
}
