import { color, themeExamples, themeTokens, type ThemePalette } from '../../../packages/core/theme.js'
export * from '../../../packages/core/theme.js'

export function currentTheme(): ThemePalette {
  const computed = getComputedStyle(document.documentElement)
  const fallback = computed.colorScheme === 'light' ? themeExamples.light : themeExamples.dark
  return Object.fromEntries(
    themeTokens.map((token) => [
      token,
      color(computed.getPropertyValue(`--${token}`).trim()) ?? fallback[token],
    ]),
  ) as ThemePalette
}
