import { z } from 'zod'
import { storedTheme, themeTokens } from './theme.js'

const palette = z
  .record(z.enum(themeTokens), z.string().regex(/^#[0-9a-f]{6}$/i))
  .refine((value) => storedTheme(value) !== undefined, 'Invalid theme contrast')

export const appearance = z.strictObject({
  theme: z.enum(['light', 'dark', 'system']),
  accent: z.enum(['violet', 'mint', 'blue', 'amber']),
  language: z.enum(['en', 'ru']),
  density: z.enum(['compact', 'comfortable']),
  font: z.enum(['system', 'inter', 'mono']),
  scale: z.literal([90, 100, 110, 125]),
  customTheme: palette.optional(),
})
export const appearanceUpdate = z.strictObject({ revision: z.int().nonnegative(), settings: appearance })
export const appearanceResult = appearanceUpdate.extend({ settings: appearance.nullable() })
export type Appearance = z.output<typeof appearance>
export type AppearanceResult = z.output<typeof appearanceResult>
