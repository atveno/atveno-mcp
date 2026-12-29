import { formatAbiItem } from 'abitype'
import { decodeEventLog, encodeEventTopics, encodeFunctionData, decodeFunctionResult, getAddress, toEventSelector, toHex } from 'viem'
import { z } from 'zod'
import { findFunction, parseEvent, toAddress, toArguments, toValue } from '../abi.js'
import { quoted, rows, shown } from '../format.js'
import { bytecodeInput, readBytecode } from '../artifact.js'
import { findLaterOpcodes, MAX_CONTRACT_BYTES } from '../london.js'
import { typeName } from '../signature.js'
import { oneToken, tokenInfo } from '../token.js'

const STEP = 5000n
const DEFAULT_BLOCKS = 50_000n
const MAX_REQUESTS = 25

export const functionInput = z
  .string()
  .min(1)
  .max(1000)
  .describe(
    'Solidity signature, such as "balanceOf(address) view returns (uint256)". For a contract that is verified on the explorer, the name alone is enough',
  )
export const argumentsInput = z
  .array(z.string().max(100_000))
  .max(50)
  .default([])
  .describe('Arguments in order, each as a string. Whole numbers in the smallest unit. Arrays and structs as JSON, such as "[1, 2]"')

// The answer would be too large, so look at fewer blocks at a time. The gateway, the node and `fetchText` say it differently.
const isTooMuch = (error) => error.tooLarge || error.code === -32005 || (error.code === -32602 && /exceeds max/.test(error.details ?? error.message))

export const contractTools = (context) => {
  const { rpc, explorer } = context
  return [
    {
      name: 'read_contract',
      title: 'Read from a contract',
      description: 'Call a read-only function of an Atveno contract and decode the result. Costs nothing and changes nothing.',
      inputSchema: z.object({
        contract: z.string().max(80).describe('Contract address'),
        function: functionInput,
        args: argumentsInput,
        block: z.string().regex(/^(latest|\d+)$/, 'must be a number or "latest"').default('latest').describe('Block number or "latest"'),
        from: z.string().max(80).optional().describe('Caller, for functions that depend on it'),
      }),
      async handler({ contract, function: text, args, block, from }) {
        const to = toAddress(contract, 'contract')
        const item = await findFunction(explorer, to, text, args.length)
        const data = encodeFunctionData({ abi: [item], functionName: item.name, args: toArguments(item.inputs, args) })
        const { data: result } = await rpc.client.call({
          to,
          data,
          account: from ? toAddress(from, 'from') : undefined,
          ...(block === 'latest' ? {} : { blockNumber: BigInt(block) }),
        })
        if (!result) {
          const code = await rpc.client.getCode({ address: to, ...(block === 'latest' ? {} : { blockNumber: BigInt(block) }) })
          throw new Error(code ? `${item.name} returned nothing. Check that the contract has this function.` : `${to} has no code at this block.`)
        }
        if (!item.outputs.length) return `Raw result: ${result}\nAdd "returns (…)" to the signature to decode it.`
        let decoded
        try {
          decoded = decodeFunctionResult({ abi: [item], functionName: item.name, data: result })
        } catch {
          return `The result does not fit the return types in the signature. Raw result: ${result.slice(0, 2000)}`
        }
        const values = item.outputs.length === 1 ? [decoded] : decoded
        return rows(item.outputs.map((output, index) => [`${output.name || 'result'} (${typeName(output)})`, shown(values[index])]))
      },
    },
    {
      name: 'get_events',
      title: 'Get contract events',
      description: `Find events that Atveno contracts emitted, newest first. Searches backwards in steps of ${STEP} blocks, up to ${STEP * BigInt(MAX_REQUESTS)} blocks per call, and says which blocks it searched and where to continue. No result only means none in those blocks.`,
      inputSchema: z.object({
        contract: z.string().max(80).optional().describe('Contract address. Without it, events of all contracts match'),
        event: z
          .string()
          .max(1000)
          .optional()
          .describe('Solidity event, such as "Transfer(address indexed from, address indexed to, uint256 value)". Mark indexed parameters'),
        filter: z.record(z.string().max(80), z.string().max(200)).optional().describe('Values of indexed parameters, such as {"to": "0x…"}'),
        from_block: z.number().int().min(0).optional().describe(`Oldest block. Defaults to ${DEFAULT_BLOCKS} blocks before to_block, about 6 days. For everything a contract did, use the block that created it`),
        to_block: z.number().int().min(0).optional().describe('Newest block. Defaults to the latest'),
        cursor: z.string().regex(/^\d{1,15}:\d{1,9}$/).optional().describe('From the previous answer, to go on from there'),
        limit: z.number().int().min(1).max(100).default(25).describe('How many events to return'),
      }),
      async handler({ contract, event, filter, from_block: from, to_block: to, cursor, limit }) {
        if (!contract && !event) throw new Error('Give a contract, an event or both.')
        const item = event && parseEvent(event)
        const query = { ...(contract && { address: toAddress(contract, 'contract') }), ...(item && { topics: topics(item, filter) }) }
        if (!item && filter) throw new Error('filter needs the event signature.')

        const head = await rpc.client.getBlockNumber()
        // The cursor "120:7" stands for everything before log 7 of block 120.
        const [cursorBlock, cursorLog] = cursor ? cursor.split(':').map(BigInt) : []
        const start = cursorBlock ?? (to === undefined ? head : BigInt(to))
        const newest = start > head ? head : start
        const oldest = from === undefined ? (newest > DEFAULT_BLOCKS ? newest - DEFAULT_BLOCKS : 0n) : BigInt(from)
        if (oldest > newest) throw new Error(`from_block ${oldest} is after the newest block to search, ${newest}.`)

        const found = []
        let end = newest
        let step = STEP
        let requests = 0
        while (end >= oldest && found.length <= limit && requests < MAX_REQUESTS) {
          const begin = end - step + 1n > oldest ? end - step + 1n : oldest
          requests++
          try {
            const logs = await rpc.request({ method: 'eth_getLogs', params: [{ ...query, fromBlock: toHex(begin), toBlock: toHex(end) }] })
            found.push(...logs.reverse().filter((log) => BigInt(log.blockNumber) !== cursorBlock || BigInt(log.logIndex) < cursorLog))
            end = begin - 1n
          } catch (error) {
            if (!isTooMuch(error) || begin === end) throw error
            step = (end - begin + 1n) / 2n
          }
        }

        const listed = found.slice(0, limit)
        const cut = found.length > limit
        const last = listed.at(-1)
        const searched = cut ? BigInt(last.blockNumber) : end + 1n
        const lines = listed.map((log) => `Block ${BigInt(log.blockNumber)} ${log.transactionHash} ${getAddress(log.address)}\n  ${describe(item, log)}`)
        const next = cut ? `${searched}:${BigInt(last.logIndex)}` : `${searched}:0`
        const more = cut
          ? `More events exist. Call again with the same arguments and cursor "${next}".`
          : searched > 0n
            ? `Older blocks were not searched. To go on, call again with cursor "${next}"${from !== undefined && searched === oldest ? ' and an older from_block' : ''}.`
            : ''
        const token = listed.length && item && query.address && (await tokenInfo(rpc, query.address))
        const unit = token && `Amounts are in the smallest unit: this token has ${token.decimals} decimals, so 1 token is ${oneToken(token.decimals)}.`
        return [`${listed.length} event(s) in blocks ${searched} to ${newest}, newest first.`, unit, ...lines, more].filter(Boolean).join('\n')
      },
    },
    {
      name: 'check_london',
      title: 'Check a contract for Atveno',
      description:
        'Check whether compiled contract code runs on Atveno, which has the London instruction set: finds PUSH0, MCOPY, TLOAD and other later opcodes, checks the size limit and, for an artifact, shows the constructor. Use it before deploying, or on an address when a contract fails without a reason.',
      inputSchema: z.object({
        address: z.string().max(80).optional().describe('A deployed contract'),
        ...bytecodeInput(context),
      }),
      async handler({ address, ...input }) {
        let runtime
        let read
        if (address) {
          const contract = toAddress(address)
          runtime = await rpc.client.getCode({ address: contract })
          if (!runtime) throw new Error(`${contract} has no code.`)
        } else {
          read = await readBytecode(context, input)
          runtime = read.runtime ?? read.creation
        }
        const size = (runtime.length - 2) / 2
        const found = Object.entries(findLaterOpcodes(runtime))
        return [
          found.length
            ? `Does not fit Atveno. Opcodes later than London:\n${found.map(([name, at]) => `${name}: ${at.length} time(s), first at byte ${at[0]}`).join('\n')}\n\nCompile again with the EVM version "london" (Foundry: evm_version = "london" in foundry.toml; Hardhat: settings.evmVersion). Hits in constant data are possible but rare.`
            : 'No opcode later than London. The code fits Atveno.',
          rows([
            [
              read && !read.runtime ? 'Size of the code that was given' : 'Size once deployed',
              `${size} bytes, ${size > MAX_CONTRACT_BYTES ? 'TOO LARGE: at most' : 'of at most'} ${MAX_CONTRACT_BYTES}`,
            ],
            ['Compiler', read?.compiler && quoted(read.compiler)],
            ['Compiled for EVM version', read?.evmVersion && quoted(read.evmVersion)],
            ['Constructor', read?.constructorAbi && formatAbiItem(read.constructorAbi)],
          ]),
        ].join('\n\n')
      },
    },
  ]
}

function topics(item, filter = {}) {
  const indexed = item.inputs.filter((input) => input.indexed)
  for (const name of Object.keys(filter)) {
    if (!indexed.some((input) => input.name === name)) {
      throw new Error(`filter: ${JSON.stringify(name)} is not an indexed parameter of the event. Mark it "indexed" in the signature if the contract does.`)
    }
  }
  const args = Object.fromEntries(indexed.filter(({ name }) => Object.hasOwn(filter, name)).map((input) => [input.name, toValue(input, filter[input.name], input.name)]))
  return encodeEventTopics({ abi: [item], eventName: item.name, args })
}

function describe(item, log) {
  if (!item) return `topics ${log.topics.join(' ') || 'none'} data ${log.data.slice(0, 200)}${log.data.length > 200 ? '…' : ''}`
  // Without "indexed" in the signature, assume that the first parameters are the indexed ones, as is common.
  const count = log.topics.length - 1
  const marked = item.inputs.some(({ indexed }) => indexed)
  const abi = [marked ? item : { ...item, inputs: item.inputs.map((input, index) => ({ ...input, indexed: index < count })) }]
  try {
    const { args } = decodeEventLog({ abi, topics: log.topics, data: log.data })
    const values = Object.entries(args ?? {}).map(([name, value]) => `${name}: ${shown(value)}`)
    return `${item.name}(${values.join(', ')})${marked || !count ? '' : ` [assumed that the first ${count} parameter(s) are indexed]`}`
  } catch {
    return `${toEventSelector(item)} does not fit the signature: topics ${log.topics.length}, data ${log.data.slice(0, 200)}`
  }
}
