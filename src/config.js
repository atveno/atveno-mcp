import { readFileSync } from 'node:fs'
import { defineChain } from 'viem'

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

// The public Atveno Testnet. Current values: https://docs.atveno.ai/en/intro/network
export const CHAIN_ID = 20261117
export const RPC_URL = 'https://rpc-testnet.atveno.ai'
export const EXPLORER_URL = 'https://scan.atveno.ai'
export const DOCS_URL = 'https://docs.atveno.ai'
export const FAUCET_URL = 'https://faucet.atveno.ai'

export const atvenoTestnet = defineChain({
  id: CHAIN_ID,
  name: 'Atveno Testnet',
  nativeCurrency: { name: 'ATV', symbol: 'ATV', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'Atveno Explorer', url: EXPLORER_URL } },
  testnet: true,
})
