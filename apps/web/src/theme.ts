export const themeTokens = [
  'background',
  'surface',
  'border',
  'text',
  'muted',
  'accent',
  'focus',
  'success',
  'warning',
  'danger',
] as const

type ThemeToken = (typeof themeTokens)[number]
export type ThemePalette = Record<ThemeToken, string>
export const themeSizeLimit = 4096

export const themeExamples = {
  light: {
    background: '#f7fbfa',
    surface: '#ffffff',
    border: '#8a9e99',
    text: '#172b27',
    muted: '#405e55',
    accent: '#155d50',
    focus: '#0b5b4b',
    success: '#086142',
    warning: '#704000',
    danger: '#8c223e',
  },
  dark: {
    background: '#111821',
    surface: '#1a2431',
    border: '#506077',
    text: '#f7f8fb',
    muted: '#c2ccdd',
    accent: '#b8abff',
    focus: '#ddd6ff',
    success: '#8ee0bd',
    warning: '#ffd384',
    danger: '#ffb0bf',
  },
} satisfies Record<'light' | 'dark', ThemePalette>

type ThemeError =
  | { kind: 'size' | 'json' | 'shape' | 'duplicate' | 'unknown' }
  | { kind: 'color'; token: ThemeToken }
  | { kind: 'contrast'; foreground: string; background: string; ratio: number; minimum: number }
export type ThemeResult = { palette: ThemePalette } | { error: ThemeError }

function color(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    ![4, 7].includes(value.length) ||
    !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)
  )
    return undefined
  const hex = value.toLowerCase()
  return hex.length === 4 ? '#' + [...hex.slice(1)].map((digit) => digit + digit).join('') : hex
}

function channels(hex: string) {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16))
}

function luminance(hex: string) {
  const linear = channels(hex)
    .map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
}

function contrast(first: string, second: string) {
  const a = luminance(first) + 0.05
  const b = luminance(second) + 0.05
  return Math.max(a, b) / Math.min(a, b)
}

function mix(foreground: string, background: string, weight: number) {
  const back = channels(background)
  return (
    '#' +
    channels(foreground)
      .map((value, index) =>
        Math.round(value * weight + back[index] * (1 - weight))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

export function themeAppearance(palette: ThemePalette) {
  const rail = mix(palette.surface, palette.background, 0.72)
  const raised = mix(palette.text, palette.surface, 0.06)
  const borderIsVisible = [palette.background, palette.surface, rail, raised].every(
    (background) => contrast(palette.border, background) >= 3,
  )
  return {
    scheme: luminance(palette.background) > luminance(palette.text) ? 'light' : 'dark',
    colors: { ...palette, rail, raised, 'control-border': borderIsVisible ? palette.border : palette.muted },
  } as const
}

function contrastError(palette: ThemePalette): ThemeError | undefined {
  const { colors } = themeAppearance(palette)
  const surfaces = ['background', 'surface', 'rail', 'raised'] as const
  for (const foreground of ['text', 'muted', 'accent', 'focus'] as const) {
    const minimum = foreground === 'focus' ? 3 : 4.5
    for (const background of surfaces) {
      const ratio = contrast(colors[foreground], colors[background])
      if (ratio < minimum) return { kind: 'contrast', foreground, background, ratio, minimum }
    }
  }
  for (const foreground of ['success', 'warning', 'danger'] as const) {
    for (const background of ['surface', 'rail'] as const) {
      const ratio = contrast(colors[foreground], colors[background])
      if (ratio < 4.5) return { kind: 'contrast', foreground, background, ratio, minimum: 4.5 }
    }
    if (foreground !== 'warning') {
      const ratio = contrast(colors[foreground], mix(colors[foreground], colors.rail, 0.12))
      if (ratio < 4.5) return { kind: 'contrast', foreground, background: 'tint', ratio, minimum: 4.5 }
    }
  }
  return undefined
}

function paletteFrom(value: unknown, base?: ThemePalette): ThemeResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: { kind: 'shape' } }
  const entries = Object.entries(value)
  if (!entries.length || (!base && entries.length !== themeTokens.length)) return { error: { kind: 'shape' } }
  const palette = { ...base } as ThemePalette
  for (const [name, raw] of entries) {
    const token = name as ThemeToken
    if (!themeTokens.includes(token)) return { error: { kind: 'unknown' } }
    const normalized = color(raw)
    if (!normalized) return { error: { kind: 'color', token } }
    palette[token] = normalized
  }
  const error = contrastError(palette)
  return error ? { error } : { palette }
}

export function parseTheme(source: string, base: ThemePalette): ThemeResult {
  if (new TextEncoder().encode(source).length > themeSizeLimit) return { error: { kind: 'size' } }
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    return { error: { kind: 'json' } }
  }
  // Compare the raw property count against the parsed object to detect duplicate names.
  const result = paletteFrom(value, base)
  if (
    'palette' in result &&
    (source.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length ?? 0) !== Object.keys(value as object).length
  )
    return { error: { kind: 'duplicate' } }
  return result
}

export function storedTheme(value: unknown): ThemePalette | undefined {
  const result = paletteFrom(value)
  return 'palette' in result ? result.palette : undefined
}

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
