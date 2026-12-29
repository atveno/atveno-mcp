import { createServer as createHttpServer } from 'node:http'
import { isIPv4, isIPv6 } from 'node:net'
import { hostHeaderValidation, originValidation, toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { caller } from './limit.js'

const MAX_BODY_BYTES = 512 * 1024
const LOCAL = ['localhost', '127.0.0.1', '[::1]']
const ABOUT = `Atveno MCP server

This address is for AI tools that support the Model Context Protocol.
Endpoint: /mcp
How to add it: https://github.com/atveno/atveno-mcp
`

// `hosts` are the names that this server is reached by. With `anyOrigin`, web pages of any site may call it, which is
// fine for a public server without accounts and wrong for one on somebody's own computer.
// `clientHeader` is the header in which the reverse proxy puts the address of the caller.
export function startHttp(app, { port, host = '127.0.0.1', hosts = [], anyOrigin = false, clientHeader = '' }) {
  const handler = createMcpHandler(() => app.createServer(), { maxRequestBodySize: MAX_BODY_BYTES })
  const mcp = toNodeHandler(handler)
  const hostIsAllowed = hostHeaderValidation([...LOCAL, ...hosts])
  const originIsAllowed = originValidation([...LOCAL, ...hosts])

  const server = createHttpServer(async (request, response) => {
    response.setHeader('x-content-type-options', 'nosniff')
    const path = request.url.split('?')[0]
    if (!hostIsAllowed(request, response)) return
    if (path === '/health') return answer(response, 200, 'ok\n')
    if (path === '/' && request.method === 'GET') return answer(response, 200, ABOUT)
    if (path !== '/mcp') return answer(response, 404, 'Not found\n')
    if (anyOrigin) {
      response.setHeader('access-control-allow-origin', '*')
      response.setHeader('access-control-allow-headers', 'content-type, accept, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id')
      response.setHeader('access-control-allow-methods', 'POST, GET, DELETE, OPTIONS')
      response.setHeader('access-control-max-age', '86400')
      if (request.method === 'OPTIONS') return response.writeHead(204).end()
    } else if (!originIsAllowed(request, response)) return
    if (request.method !== 'POST') return mcp(request, response)

    const body = await readBody(request).catch(() => null)
    if (body === null) return refuse(response, 413, 'The request is too large.')
    let message
    try {
      message = JSON.parse(body)
    } catch {
      return refuse(response, 400, 'The request is not JSON.')
    }
    // MCP has no batches since 2025-06-18, and one could hold hundreds of calls.
    if (Array.isArray(message)) return refuse(response, 400, 'Batches are not supported.')

    const gone = new AbortController()
    response.once('close', () => gone.abort(new Error('The caller has left.')))
    const client = clientOf((clientHeader && request.headers[clientHeader]) || request.socket.remoteAddress)
    await caller.run({ client, signal: gone.signal }, () => mcp(request, response, message))
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const close = async () => {
        server.close()
        await handler.close()
        server.closeAllConnections()
      }
      resolve({ port: server.address().port, close })
    })
  })
}

// An IPv6 connection usually has a whole /64 to itself, so its first four groups stand for one caller.
export function clientOf(address) {
  const text = String(address).trim()
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return mapped[1]
  if (isIPv4(text)) return text
  if (!isIPv6(text)) return 'unknown'
  const [start, end] = text.toLowerCase().split('::')
  const groups = start ? start.split(':') : []
  if (end !== undefined) {
    const rest = end ? end.split(':') : []
    groups.push(...Array(Math.max(0, 8 - groups.length - rest.length)).fill('0'), ...rest)
  }
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function refuse(response, status, message) {
  response.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
  response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message } }))
}

function answer(response, status, text) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text)
}
