import { decodeFunctionData, erc20Abi, formatUnits, parseAbi } from 'viem'
import { quoted, shown } from './format.js'

const erc20 = parseAbi(['function decimals() view returns (uint8)', 'function symbol() view returns (string)'])

// What a token contract says about itself, or null when it is not an ERC-20 token.
export async function tokenInfo(rpc, address) {
  try {
    const [decimals, symbol] = await Promise.all([
      rpc.client.readContract({ address, abi: erc20, functionName: 'decimals' }),
      rpc.client.readContract({ address, abi: erc20, functionName: 'symbol' }).catch(() => ''),
    ])
    return validDecimals(decimals) ? { decimals, symbol: symbol ? quoted(symbol, 20) : '(no symbol)' } : null
  } catch {
    return null
  }
}

// A contract can claim any number of decimals. With more than 77, not even one token fits into a uint256.
const validDecimals = (decimals) => Number.isInteger(Number(decimals)) && Number(decimals) >= 0 && Number(decimals) <= 77

export const units = (amount, decimals) =>
  validDecimals(decimals) ? formatUnits(BigInt(amount), Number(decimals)) : `${amount} base units of`

export const oneToken = (decimals) => (validDecimals(decimals) ? `1${'0'.repeat(Number(decimals))}` : 'unknown')

// Calls of the standard token functions can be read without the ABI of the contract.
const STANDARD = { '0xa9059cbb': 'transfer', '0x23b872dd': 'transferFrom', '0x095ea7b3': 'approve' }

export const standardMethod = (selector) => STANDARD[selector]

export function standardCall(input) {
  if (!STANDARD[input.slice(0, 10)]) return ''
  try {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: input })
    return `${functionName}(${args.map((value) => shown(value)).join(', ')}), read as a standard token call`
  } catch {
    return ''
  }
}
