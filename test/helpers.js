import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { createWalletClient, http } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { atvenoTestnet, CHAIN_ID } from '../src/config.js'
import { createApp } from '../src/server.js'

// The accounts that every Anvil has. They are public and must never hold anything of value.
const MNEMONIC = 'test test test test test test test test test test test junk'
export const [owner, alice, bob] = [0, 1, 2].map((index) => mnemonicToAccount(MNEMONIC, { addressIndex: index }))

export const artifactPath = (profile = 'out', name = 'Token') => fileURLToPath(new URL(`contracts/${profile}/Token.sol/${name}.json`, import.meta.url))
export const artifact = (profile, name) => JSON.parse(readFileSync(artifactPath(profile, name), 'utf8'))

// A local chain with the chain ID and the rules of the Atveno Testnet.
export async function startChain() {
  const anvil = spawn('anvil', ['--port', '0', '--chain-id', String(CHAIN_ID), '--hardfork', 'london', '--mnemonic', MNEMONIC])
  let url
  for await (const line of createInterface({ input: anvil.stdout })) {
    const port = line.match(/Listening on 127\.0\.0\.1:(\d+)/)?.[1]
    if (port) {
      url = `http://127.0.0.1:${port}`
      break
    }
  }
  anvil.stdout.resume()
  if (!url) throw new Error('Anvil did not start.')
  const wallet = createWalletClient({ account: owner, chain: atvenoTestnet, transport: http(url) })
  const stop = async () => {
    anvil.kill()
    await once(anvil, 'exit')
  }
  return { url, wallet, stop }
}

// Stands in for the docs site or the explorer. `routes` maps a path with its query to a body, or to a status code.
export async function startSite(routes) {
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url)
    const body = routes[request.url] ?? 404
    response.writeHead(typeof body === 'number' ? body : 200).end(typeof body === 'object' ? JSON.stringify(body) : typeof body === 'number' ? '' : body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}`, routes, requests, stop: () => server.close() }
}

// Stands in for the RPC. `answer` gets a request and returns { result } or { error }.
export async function startRpc(answer) {
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const { id, method, params } = JSON.parse(body)
    response.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer({ method, params }) }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() }
}

// Calls the tools the way an AI client does.
export async function connect(options) {
  const app = createApp(options)
  const handler = createMcpHandler(() => app.createServer())
  const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } })
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }),
  )
  return {
    client,
    call: async (name, args = {}) => {
      const { content, isError } = await client.callTool({ name, arguments: args })
      return { text: content[0].text, failed: Boolean(isError) }
    },
    stop: async () => {
      await client.close()
      await handler.close()
    },
  }
}
