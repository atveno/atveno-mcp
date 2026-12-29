import { decodeEventLog, erc20Abi, erc721Abi, getAddress, toHex } from 'viem'
import { z } from 'zod'
import { toAddress } from '../abi.js'
import { CHAIN_ID, DOCS_URL, EXPLORER_URL, FAUCET_URL } from '../config.js'
import { atv, gwei, quoted, rows, shown, when } from '../format.js'
import { suggestFees } from '../fees.js'
import { standardCall, tokenInfo, units } from '../token.js'

const HASH = /^0x[0-9a-fA-F]{64}$/
const LISTED_TRANSACTIONS = 25
const LISTED_TRANSFERS = 20
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export const chainTools = ({ rpc, explorer }) => [
  {
    name: 'get_network_info',
    title: 'Atveno network information',
    description:
      'Connection details of the Atveno Testnet (chain ID, RPC, explorer, faucet, compiler target), the latest block and suggested transaction fees. Start here.',
    inputSchema: z.object({}),
    async handler() {
      const [chainId, block, fees] = await Promise.all([rpc.client.getChainId(), rpc.client.getBlock(), suggestFees(rpc)])
      return [
        rows([
          ['Network', 'Atveno Testnet (test tokens without value; the network may be upgraded or reset)'],
          ['Chain ID', `${chainId} (${toHex(chainId)})`],
          chainId !== CHAIN_ID && ['Warning', `the RPC in use is not the Atveno Testnet, which is chain ${CHAIN_ID}`],
          ['RPC', rpc.label],
          ['Explorer', EXPLORER_URL],
          ['Faucet', FAUCET_URL],
          ['Docs', `${DOCS_URL}/en`],
          ['Currency', 'ATV, 18 decimals'],
          ['EVM', 'London. Compile contracts with the EVM version "london"; PUSH0 and later opcodes do not exist here'],
          ['Block tags', '"latest" or a number. "safe" and "finalized" are rejected'],
        ]),
        rows([
          ['Latest block', `${block.number}, ${when(block.timestamp)}`],
          ['Base fee', gwei(fees.baseFee)],
          ['Suggested maxPriorityFeePerGas', gwei(fees.maxPriorityFeePerGas)],
          ['Suggested maxFeePerGas', gwei(fees.maxFeePerGas)],
          ['A plain transfer costs at most', atv(fees.maxFeePerGas * 21_000n)],
        ]),
      ].join('\n\n')
    },
  },
  {
    name: 'get_block',
    title: 'Get a block',
    description: 'Details of one Atveno block: time, miner, difficulty, reward, gas and transactions.',
    inputSchema: z.object({
      block: z.string().max(80).default('latest').describe('Block number, block hash or "latest"'),
    }),
    async handler({ block: input }) {
      const id = input.trim()
      if (id !== 'latest' && !HASH.test(id) && !/^\d+$/.test(id)) throw new Error('block: give a number, a block hash or "latest".')
      const block = await rpc.client
        .getBlock({
          ...(HASH.test(id) ? { blockHash: id } : id === 'latest' ? {} : { blockNumber: BigInt(id) }),
          includeTransactions: true,
        })
        .catch(notFound('BlockNotFoundError'))
      if (!block) return `The chain has no block ${id}.`

      const reward = await rpc.request({ method: 'eth_getBlockReward', params: [block.hash] }).catch(() => null)
      const listed = block.transactions.slice(0, LISTED_TRANSACTIONS)
      return [
        rows([
          ['Block', block.number],
          ['Hash', block.hash],
          ['Time', when(block.timestamp)],
          ['Miner', getAddress(block.miner)],
          ['Block reward', reward?.minerReward && `${atv(reward.minerReward)} (without priority fees)`],
          ['Difficulty', block.difficulty],
          ['Gas used', `${block.gasUsed} of ${block.gasLimit} (${((Number(block.gasUsed) / Number(block.gasLimit)) * 100).toFixed(1)}%)`],
          ['Base fee', gwei(block.baseFeePerGas ?? 0n)],
          ['Ommers', block.uncles.length],
          ['Parent', block.parentHash],
          ['Transactions', block.transactions.length],
          ['Explorer', `${EXPLORER_URL}/block/${block.hash}`],
        ]),
        listed.map((tx) => `${tx.hash} ${getAddress(tx.from)} -> ${tx.to ? getAddress(tx.to) : 'new contract'} ${atv(tx.value)}`).join('\n'),
        listed.length < block.transactions.length && `… and ${block.transactions.length - listed.length} more`,
      ]
        .filter(Boolean)
        .join('\n\n')
    },
  },
  {
    name: 'get_transaction',
    title: 'Get a transaction',
    description:
      'Status and details of one Atveno transaction: pending, successful or failed, how many confirmations it has, the fee paid, token transfers and, for a verified contract, the decoded call.',
    inputSchema: z.object({ hash: z.string().regex(HASH, 'must be 0x followed by 64 hex digits').describe('Transaction hash') }),
    async handler({ hash }) {
      const [tx, receipt, head, indexed] = await Promise.all([
        rpc.client.getTransaction({ hash }).catch(notFound('TransactionNotFoundError')),
        rpc.client.getTransactionReceipt({ hash }).catch(notFound('TransactionReceiptNotFoundError')),
        rpc.client.getBlockNumber(),
        explorer.tryGet(`/transactions/${hash}`),
      ])
      if (!tx) {
        return `No transaction ${hash} on the canonical chain or waiting in the node's pool. Check the hash. A transaction can also be dropped, replaced by another one with the same nonce, or undone by a reorg.`
      }
      const block = receipt && (await rpc.client.getBlock({ blockHash: receipt.blockHash }).catch(() => null))
      const call = indexed?.decoded_input
      return [
        rows([
          ['Transaction', tx.hash],
          ['Status', !receipt ? 'pending, not in a block yet' : receipt.status === 'success' ? 'success' : 'failed (reverted). The fee was still charged'],
          ['Revert reason', receipt?.status === 'reverted' && indexed?.revert_reason && shown(indexed.revert_reason, 300)],
          ['Block', receipt && `${receipt.blockNumber}${block ? `, ${when(block.timestamp)}` : ''}`],
          ['Confirmations', receipt && `${head > receipt.blockNumber ? head - receipt.blockNumber + 1n : 1n}, counting its own block. Finality is probabilistic: wait for more when the value at risk is higher`],
          ['From', getAddress(tx.from)],
          ['To', tx.to ? getAddress(tx.to) : `none, creates ${receipt?.contractAddress ? getAddress(receipt.contractAddress) : 'a contract'}`],
          ['Value', atv(tx.value)],
          ['Fee paid', receipt && atv(receipt.gasUsed * receipt.effectiveGasPrice)],
          ['Gas', receipt ? `${receipt.gasUsed} used of ${tx.gas}` : `limit ${tx.gas}`],
          ['Nonce', tx.nonce],
          ['Type', tx.type],
          ['Input', tx.input !== '0x' && `${(tx.input.length - 2) / 2} bytes, selector ${tx.input.slice(0, 10)}`],
          ['Call', call?.method_call && quoted(call.method_call, 200)],
          ...(call?.parameters ?? []).slice(0, 20).map(({ name, type, value }) => [`  ${quoted(name, 40)} (${type})`, shown(value, 200)]),
          ['Call', !call && standardCall(tx.input)],
          ['Explorer', `${EXPLORER_URL}/tx/${tx.hash}`],
        ]),
        receipt && (await transfers(rpc, receipt.logs)),
      ]
        .filter(Boolean)
        .join('\n\n')
    },
  },
  {
    name: 'get_address',
    title: 'Get an address',
    description:
      'Balance, nonce and type of one Atveno address, the tokens it holds and, for a contract, its name, size and creator.',
    inputSchema: z.object({ address: z.string().max(80).describe('0x address') }),
    async handler({ address: input }) {
      const address = toAddress(input)
      const [balance, mined, pending, code, indexed] = await Promise.all([
        rpc.client.getBalance({ address }),
        rpc.client.getTransactionCount({ address }),
        rpc.client.getTransactionCount({ address, blockTag: 'pending' }),
        rpc.client.getCode({ address }),
        explorer.tryGet(`/addresses/${address}`),
      ])
      const held = await explorer.tryGet(`/addresses/${address}/token-balances`)
      const tokens = Array.isArray(held) ? held : []
      return [
        rows([
          ['Address', address],
          ['Type', code ? `contract, ${(code.length - 2) / 2} bytes of code` : 'account without code'],
          ['Balance', atv(balance)],
          ['Nonce', pending > mined ? `${mined}, with ${pending - mined} transaction(s) waiting` : mined],
          ['Contract name', code && indexed?.name && quoted(indexed.name)],
          ['Verified source', code && indexed && (indexed.is_verified ? 'yes, see get_contract_source' : 'no')],
          ['Created by', code && indexed?.creator_address_hash],
          ['Created in', code && indexed?.creation_transaction_hash],
          ['Explorer', `${EXPLORER_URL}/address/${address}`],
          code && indexed === undefined && ['Note', 'the explorer did not answer, so the name and the creator are missing'],
          held === undefined && ['Tokens', 'unknown, because the explorer did not answer'],
        ]),
        tokens.length &&
          `Tokens (names are chosen by their creators and prove nothing):\n${tokens
            .slice(0, 30)
            .map(({ token, value, token_id: id }) => {
              const amount = token.decimals ? units(value, token.decimals) : value
              return `${amount} ${quoted(token.symbol, 20)} ${quoted(token.name, 60)} ${token.type} ${token.address_hash}${id ? ` id ${id}` : ''}`
            })
            .join('\n')}${tokens.length > 30 ? `\n… and ${tokens.length - 30} more` : ''}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    },
  },
]

// viem reports a missing item as an error. Any other error is passed on.
export const notFound = (name) => (error) => {
  if (error.name === name || error.walk?.((cause) => cause.name === name)) return null
  throw error
}

async function transfers(rpc, logs) {
  const found = logs.filter(({ topics }) => topics[0] === TRANSFER && (topics.length === 3 || topics.length === 4))
  if (!found.length) return ''
  const contracts = [...new Set(found.map(({ address }) => address))].slice(0, 5)
  const known = new Map(await Promise.all(contracts.map(async (address) => [address, await tokenInfo(rpc, address)])))
  const lines = found.slice(0, LISTED_TRANSFERS).map(({ address, topics, data }) => {
    try {
      const { args } = decodeEventLog({ abi: topics.length === 4 ? erc721Abi : erc20Abi, topics, data, eventName: 'Transfer' })
      const token = known.get(address)
      const amount =
        args.tokenId !== undefined ? `NFT ${args.tokenId}` : token ? `${units(args.value, token.decimals)} ${token.symbol}` : `${args.value} base units`
      return `${amount} from ${args.from} to ${args.to}, token contract ${getAddress(address)}`
    } catch {
      return `unreadable Transfer event of ${address}`
    }
  })
  if (found.length > lines.length) lines.push(`… and ${found.length - lines.length} more`)
  return `Token transfers:\n${lines.join('\n')}`
}
