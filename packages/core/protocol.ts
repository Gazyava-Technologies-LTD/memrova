import { z } from 'zod'
export const version = '0.1.0-alpha.0'
export const protocol = '1'
export const claimSchema = z.strictObject({
  code: z.string().regex(/^[a-f0-9]{16}\.[\w-]{32}$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N} ._-]+$/u),
  version: z.string().regex(/^[\w.-]{1,48}$/),
})
export const grantSchema = z.strictObject({ id: z.uuid(), token: z.string().regex(/^[\w-]{43}$/) })
export const passwordSchema = z.string().min(12).max(512)
export function endpoint(input: string) {
  const u = new URL(input)
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    !(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname)))
  )
    throw new RangeError('Use HTTPS or a loopback HTTP address')
  return u.origin
}
