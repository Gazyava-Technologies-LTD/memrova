import type { FastifyInstance } from 'fastify'
import type { Socket } from 'node:net'

// Undici and browsers may preconnect a replacement after closing an event
// stream. Node's idle keep-alive cleanup can miss a socket with no HTTP parser
// activity. Leave connections with a request (including a partial body) alone.
export function drainPreconnections(app: FastifyInstance) {
  const waiting = new Set<Socket>()
  let closing = false
  function accepted(socket: Socket) {
    if (closing) {
      socket.destroy()
      return
    }
    waiting.add(socket)
    socket.once('close', () => waiting.delete(socket))
  }
  app.server.on('connection', accepted)
  app.server.on('secureConnection', accepted)
  app.server.on('request', (request) => waiting.delete(request.socket))
  app.addHook('preClose', async () => {
    closing = true
    for (const socket of waiting) if (socket.bytesRead === 0) socket.destroy()
  })
}
