import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { startSite } from './helpers.js'

const PROGRAM = fileURLToPath(new URL('../bin/atveno-mcp.js', import.meta.url))
const rpcAnswer = { jsonrpc: '2.0', id: 1, result: '0x5' }

// fetch does not let a caller set Host, so send the request by hand.
function send(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request({ port, path, method, headers, host: '127.0.0.1' }, async (response) => {
      let text = ''
      for await (const chunk of response) text += chunk
      resolve({ status: response.statusCode, headers: response.headers, text })
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

const json = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const call = (name, args) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

async function startServer(env = {}) {
  const child = spawn(process.execPath, [PROGRAM, '--http', '--port', '0'], { env: { ...process.env, ...env } })
  const output = { text: '' }
  child.stdout.on('data', (chunk) => (output.text += chunk))
  const [line] = await once(child.stderr, 'data')
  const port = Number(String(line).match(/port (\d+)/)[1])
  return { port, output, stop: async () => { child.kill(); return once(child, 'exit') } }
}

describe('stdio', () => {
  it('works with a client and opens local files only here', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [PROGRAM], stderr: 'pipe' })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    assert.match(client.getInstructions(), /never ask for a private key/)
    const { tools } = await client.listTools()
    assert.equal(tools.length, 16)
    assert.ok(tools.find(({ name }) => name === 'prepare_deployment').inputSchema.properties.artifact)
    const { content } = await client.callTool({ name: 'check_london', arguments: { bytecode: '0x5f' } })
    assert.match(content[0].text, /PUSH0/)
    await client.close()
  })
})

describe('local web server', () => {
  let server
  before(async () => (server = await startServer()))
  after(() => server.stop())

  it('answers a client', async () => {
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)))
    const { tools } = await client.listTools()
    assert.equal(tools.length, 16)
    for (const { inputSchema } of tools) assert.equal(inputSchema.properties?.artifact, undefined)
    await client.close()
  })
  it('refuses other host names and web pages of other sites', async () => {
    assert.equal((await send(server.port, '/health', { headers: { host: 'evil.example' } })).status, 403)
    const headers = { ...json, origin: 'https://evil.example' }
    assert.equal((await send(server.port, '/mcp', { method: 'POST', headers, body: call('check_london', { bytecode: '0x00' }) })).status, 403)
  })
  it('opens no local files', async () => {
    const { text } = await send(server.port, '/mcp', { method: 'POST', headers: json, body: call('check_london', { artifact: PROGRAM }) })
    assert.match(text, /Give bytecode\./)
  })
})

describe('public web server', () => {
  const secret = 'something-private'
  let rpc, server
  before(async () => {
    rpc = await startSite({ '/': rpcAnswer })
    server = await startServer({ ATVENO_MCP_HOSTS: 'mcp.example', ATVENO_RPC_URL: rpc.url, ATVENO_MCP_RPC_WEIGHT: '20', ATVENO_MCP_CLIENT_HEADER: 'X-Real-IP' })
  })
  after(async () => {
    await server.stop()
    rpc.stop()
  })
  const host = { host: 'mcp.example' }

  it('serves its own name, any web page and a health check', async () => {
    assert.equal((await send(server.port, '/health', { headers: host })).text, 'ok\n')
    assert.match((await send(server.port, '/', { headers: host })).text, /Model Context Protocol/)
    assert.equal((await send(server.port, '/other', { headers: host })).status, 404)
    const preflight = await send(server.port, '/mcp', { method: 'OPTIONS', headers: { ...host, origin: 'https://app.example' } })
    assert.deepEqual([preflight.status, preflight.headers['access-control-allow-origin']], [204, '*'])
  })
  it('refuses large bodies and broken JSON', async () => {
    const large = await send(server.port, '/mcp', { method: 'POST', headers: { ...host, ...json }, body: call('search_docs', { query: 'x'.repeat(600_000) }) })
    assert.equal(large.status, 413)
    const batch = `[${call('get_network_info', {})}]`
    assert.match((await send(server.port, '/mcp', { method: 'POST', headers: { ...host, ...json }, body: batch })).text, /Batches are not supported/)
    const broken = await send(server.port, '/mcp', { method: 'POST', headers: { ...host, ...json }, body: '{' })
    assert.equal(broken.status, 400)
  })
  it('turns a busy caller away and still serves the others', async () => {
    const read = (address) => send(server.port, '/mcp', { method: 'POST', headers: { ...host, ...json, 'x-real-ip': address }, body: call('read_contract', { contract: `0x${'1'.repeat(40)}`, function: 'x()(uint256)' }) })
    const answers = Promise.all(Array.from({ length: 20 }, () => read('192.0.2.1')))
    await new Promise((resolve) => setTimeout(resolve, 100))
    const other = await read('192.0.2.2')
    assert.doesNotMatch(other.text, /busy/)
    assert.ok((await answers).some(({ text }) => text.includes('This server is busy')))
    assert.ok(rpc.requests.length < 20, `${rpc.requests.length} requests reached the RPC`)
  })
  it('does not let a caller that left take the requests of others along', async () => {
    const ask = (address, name, args) => ({ method: 'POST', headers: { ...host, ...json, 'x-real-ip': address }, body: call(name, args) })
    const events = { contract: `0x${'1'.repeat(40)}` }
    // Fill the queue of one caller, so that its next request has to wait.
    const { method, headers, body } = ask('192.0.2.4', 'get_events', events)
    const leaving = Array.from({ length: 6 }, () => {
      const outgoing = request({ port: server.port, path: '/mcp', method, headers, host: '127.0.0.1' })
      outgoing.on('error', () => {})
      outgoing.end(body)
      return outgoing
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const others = Promise.all(['get_events', 'get_mining_info'].map((name, index) => send(server.port, '/mcp', ask(`192.0.2.${index + 5}`, name, name === 'get_events' ? events : { blocks: 10 }))))
    await new Promise((resolve) => setTimeout(resolve, 50))
    for (const outgoing of leaving) outgoing.destroy()
    for (const { text } of await others) assert.doesNotMatch(text, /has left/)
  })
  it('stops working for a caller that left', async () => {
    const reached = rpc.requests.length
    const outgoing = request({ port: server.port, path: '/mcp', method: 'POST', headers: { ...host, ...json, 'x-real-ip': '192.0.2.3' }, host: '127.0.0.1' })
    outgoing.on('error', () => {})
    outgoing.end(call('get_mining_info', { blocks: 300 }))
    await new Promise((resolve) => setTimeout(resolve, 500))
    outgoing.destroy()
    await new Promise((resolve) => setTimeout(resolve, 300))
    const after = rpc.requests.length
    await new Promise((resolve) => setTimeout(resolve, 1500))
    assert.ok(after > reached)
    assert.ok(rpc.requests.length - after <= 2, `${rpc.requests.length - after} more requests reached the RPC`)
  })
  it('logs the tool and the result, never the input', async () => {
    await send(server.port, '/mcp', { method: 'POST', headers: { ...host, ...json }, body: call('read_doc', { page: `../${secret}` }) })
    assert.match(server.output.text, /"tool":"read_doc","ms":\d+,"ok":false/)
    assert.ok(!server.output.text.includes(secret))
  })
})

describe('command line', () => {
  it('stops cleanly', async () => {
    const server = await startServer()
    assert.deepEqual(await server.stop(), [0, null])
  })
  it('does not start for the public without knowing the callers', async () => {
    const child = spawn(process.execPath, [PROGRAM, '--http', '--port', '0'], { env: { ...process.env, ATVENO_MCP_HOSTS: 'mcp.example' } })
    const [text] = await once(child.stderr, 'data')
    assert.match(String(text), /ATVENO_MCP_CLIENT_HEADER/)
    assert.equal((await once(child, 'exit'))[0], 1)
  })
  it('explains a wrong option', async () => {
    const child = spawn(process.execPath, [PROGRAM, '--htp'])
    const [text] = await once(child.stderr, 'data')
    assert.match(String(text), /--htp/)
    assert.equal((await once(child, 'exit'))[0], 1)
  })
})
