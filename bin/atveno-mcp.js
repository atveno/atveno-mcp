#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { VERSION } from '../src/config.js'
import { startHttp } from '../src/http.js'
import { createApp } from '../src/server.js'

const HELP = `atveno-mcp ${VERSION}: Atveno docs, chain data and unsigned transactions for AI tools

Usage: atveno-mcp            for an AI tool that starts it by itself (stdio)
       atveno-mcp --http     as a web server on http://127.0.0.1:3002/mcp

Options:
  --http               run as a web server
  --port <number>      port of the web server (default 3002)
  --host <address>     address to listen on (default 127.0.0.1)
  --version, --help

Environment:
  ATVENO_RPC_URL       another RPC of the Atveno Testnet, such as your own node

For a public web server:
  ATVENO_MCP_HOSTS     names it is reached by, separated by commas. Also allows calls from any web page
  ATVENO_MCP_CLIENT_HEADER
                       header with the address of the caller, such as x-real-ip. Needed with
                       ATVENO_MCP_HOSTS, so that callers share the limits below fairly. The reverse
                       proxy must overwrite it, or callers can write in it what they like
  ATVENO_MCP_RPC_WEIGHT, ATVENO_MCP_EXPLORER_RATE
                       limits per second for all callers together (default 60 and 10 with --http)
`

const number = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number`)
  return value
}

async function main() {
  const { values } = parseArgs({
    options: {
      http: { type: 'boolean' },
      port: { type: 'string', default: '3002' },
      host: { type: 'string' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(HELP)
  if (values.version) return console.log(VERSION)

  const rpcUrl = process.env.ATVENO_RPC_URL || undefined
  if (!values.http) {
    const app = createApp({ rpcUrl, localFiles: true })
    const handle = serveStdio(() => app.createServer())
    process.once('SIGINT', () => handle.close())
    process.once('SIGTERM', () => handle.close())
    return
  }

  const hosts = (process.env.ATVENO_MCP_HOSTS ?? '').split(',').map((name) => name.trim()).filter(Boolean)
  const clientHeader = (process.env.ATVENO_MCP_CLIENT_HEADER ?? '').trim().toLowerCase()
  if (hosts.length && !clientHeader) {
    throw new Error('ATVENO_MCP_HOSTS needs ATVENO_MCP_CLIENT_HEADER as well. Without it, all callers look like the reverse proxy, and one of them can use up the limits of all.')
  }
  const app = createApp({
    rpcUrl,
    rpcWeightPerSecond: number('ATVENO_MCP_RPC_WEIGHT', 60),
    explorerRequestsPerSecond: number('ATVENO_MCP_EXPLORER_RATE', 10),
    // Only the name of the tool and how it went. What people ask for is not logged.
    onCall: (call) => console.log(JSON.stringify({ time: new Date().toISOString(), ...call })),
  })
  const { port, close } = await startHttp(app, {
    port: Number(values.port),
    host: values.host,
    hosts,
    anyOrigin: hosts.length > 0,
    clientHeader,
  })
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  console.error(`atveno-mcp ${VERSION} listens on port ${port}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
