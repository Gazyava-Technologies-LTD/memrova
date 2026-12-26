import { z } from 'zod'
import { claimSchema, grantSchema, version } from './protocol.js'
import {
  streamSchema,
  pushSchema,
  pullSchema,
  pushResult,
  pullResult,
  operationSchema,
} from '../sync/protocol.js'
import { contextInput, searchInput } from '../memory/index.js'

export const searchRequest = searchInput.extend({ stream: streamSchema })
export const contextRequest = contextInput.extend({ stream: streamSchema })
type Route = {
  path: string
  method: 'post' | 'get' | 'patch'
  schema: z.ZodType
  response?: z.ZodType
  public?: boolean
}
const routes: Route[] = [
  { path: 'pairings/claim', method: 'post', schema: claimSchema, response: grantSchema, public: true },
  { path: 'sync/push', method: 'post', schema: pushSchema, response: pushResult },
  { path: 'sync/pull', method: 'get', schema: pullSchema, response: pullResult },
  { path: 'search', method: 'post', schema: searchRequest },
  { path: 'context', method: 'post', schema: contextRequest },
  ...operationSchema.options
    .filter((s) => s.shape.type.value !== 'message.put')
    .map((s) => {
      const type = s.shape.type.value
      return {
        path: type === 'memory.update' ? 'memories/{id}' : type === 'memory.create' ? 'memories' : 'handoffs',
        method: type === 'memory.update' ? ('patch' as const) : ('post' as const),
        schema: s.extend({ stream: streamSchema }),
      }
    }),
]
function schema(zod: z.ZodType) {
  const { $schema, ...body } = z.toJSONSchema(zod, { io: 'input' })
  return body
}
export function openapi() {
  const paths: Record<string, unknown> = {}
  for (const route of routes) {
    const parameters: unknown[] = [
      { name: 'x-memrova-protocol', in: 'header', required: true, schema: { type: 'string', const: '1' } },
    ]
    const body = schema(route.schema)
    if (route.method === 'get') {
      for (const [name, value] of Object.entries(body.properties ?? {}))
        parameters.push({ name, in: 'query', required: body.required?.includes(name), schema: value })
    }
    if (route.method === 'patch')
      parameters.push(
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
      )
    paths['/v1/' + route.path] = {
      [route.method]: {
        security: route.public ? [] : [{ bearer: [] }],
        parameters,
        requestBody:
          route.method === 'get'
            ? undefined
            : { required: true, content: { 'application/json': { schema: body } } },
        responses: {
          '200': {
            description: 'Success',
            content: {
              'application/json': { schema: route.response ? schema(route.response) : { type: 'object' } },
            },
          },
          default: { description: 'Error with code, request_id and retryable' },
        },
      },
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Memrova client API', version },
    paths,
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
  }
}
