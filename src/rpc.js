import { createPublicClient, custom, RpcRequestError } from 'viem'
import { atvenoTestnet, CHAIN_ID, RPC_URL } from './config.js'
import { fetchText, parseJson } from './fetch.js'
import { caller, createLimiter } from './limit.js'

// Rough cost of a call for the node. Anything not listed counts as 1.
const WEIGHT = {
  eth_call: 10,
  eth_estimateGas: 10,
  eth_getLogs: 10,
  eth_getBalance: 5,
  eth_getCode: 5,
  eth_getTransactionCount: 5,
}

export function createRpc({ url, weightPerSecond }) {
  const take = createLimiter(weightPerSecond)
  let id = 0

  async function request({ method, params = [] }) {
    await take(WEIGHT[method] ?? 1)
    const body = { jsonrpc: '2.0', id: ++id, method, params }
    const { status, text } = await fetchText('The Atveno RPC', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (status === 429) throw new Error('The Atveno RPC is limiting requests. Try again in a few seconds.')
    if (status !== 200) throw new Error(`The Atveno RPC answered with HTTP ${status}. Try again later.`)
    const { result, error } = parseJson('The Atveno RPC', text)
    if (error) throw new RpcRequestError({ body, error, url: 'the Atveno RPC' })
    return result
  }

  const createClient = () =>
    createPublicClient({
      chain: atvenoTestnet,
      transport: custom({ request }, { retryCount: 0 }),
      // Otherwise a contract could make this server fetch a URL of its choice (EIP-3668).
      ccipRead: false,
      // Otherwise the block number is up to four seconds old, and a new transaction has no confirmations.
      cacheTime: 0,
    })

  // viem lets calls of one client share a request that is under way. Callers must not share: one that leaves would take
  // the request of the others along. So every caller of the web server has a client of its own.
  const clients = new WeakMap()
  const only = createClient()
  function client() {
    const store = caller.getStore()
    if (!store) return only
    if (!clients.has(store)) clients.set(store, createClient())
    return clients.get(store)
  }

  // ATVENO_RPC_URL can point anywhere, so make sure it is this chain before preparing a transaction for it.
  let checked = false
  async function assertChain() {
    if (checked) return
    const chainId = await client().getChainId()
    if (chainId !== CHAIN_ID) throw new Error(`The RPC serves chain ${chainId}, not the Atveno Testnet (${CHAIN_ID}).`)
    checked = true
  }

  // The URL of a private RPC can contain an access key, so answers name only its host.
  const isPublic = url === RPC_URL
  const label = isPublic ? url : `${new URL(url).host}, set with ATVENO_RPC_URL`
  const shellArgument = isPublic ? url : '"$ATVENO_RPC_URL"'

  return {
    get client() {
      return client()
    },
    request,
    assertChain,
    label,
    shellArgument,
  }
}
