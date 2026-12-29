import { getAddress, toHex } from 'viem'
import { z } from 'zod'
import { atv, rows, when } from '../format.js'
import { mapLimited } from '../limit.js'

const LISTED_MINERS = 10
const SETTLED = 20 // a reorg this deep is not expected
const MAX_CACHED = 2000

export function miningTools({ rpc }) {
  const settled = new Map()

  // Blocks that will not change any more are fetched once and shared by all callers.
  async function blockAt(number, head) {
    if (settled.has(number)) return settled.get(number)
    const block = await rpc.request({ method: 'eth_getBlockByNumber', params: [toHex(number), false] })
    if (block && head - number >= SETTLED) {
      if (settled.size >= MAX_CACHED) settled.delete(settled.keys().next().value)
      const { timestamp, difficulty, miner, transactions, uncles } = block
      settled.set(number, { timestamp, difficulty, miner, transactions: transactions.length, uncles: uncles.length })
      return settled.get(number)
    }
    return block && { ...block, transactions: block.transactions.length, uncles: block.uncles.length }
  }

  return [
    {
      name: 'get_mining_info',
      title: 'Get mining information',
      description: 'Current mining state of Atveno: difficulty, block reward, estimated network hashrate, block times and who mined the recent blocks.',
      inputSchema: z.object({
        blocks: z.number().int().min(10).max(300).default(100).describe('How many recent blocks to look at. Use 300 for a steadier hashrate'),
      }),
      async handler({ blocks: count }) {
        const head = Number(await rpc.client.getBlockNumber())
        const numbers = Array.from({ length: Math.min(count + 1, head + 1) }, (_, index) => head - index)
        const blocks = (await mapLimited(numbers, 8, (number) => blockAt(number, head))).filter(Boolean)
        const [latest] = blocks
        const counted = blocks.slice(0, -1) // the oldest one only marks the start
        const seconds = Number(latest.timestamp) - Number(blocks.at(-1).timestamp)
        const work = counted.reduce((sum, { difficulty }) => sum + Number(difficulty), 0)
        const gaps = counted.map((block, index) => Number(block.timestamp) - Number(blocks[index + 1].timestamp))
        const reward = await rpc.request({ method: 'eth_getBlockReward', params: [latest.hash] }).catch(() => null)

        const miners = new Map()
        for (const { miner } of counted) miners.set(miner, (miners.get(miner) ?? 0) + 1)
        const ranked = [...miners].sort((a, b) => b[1] - a[1])
        return [
          rows([
            ['Latest block', `${head}, ${when(Number(latest.timestamp))}`],
            ['Difficulty', `${BigInt(latest.difficulty)} (expected hashes per block)`],
            [`Difficulty ${counted.length} blocks earlier`, BigInt(blocks.at(-1).difficulty)],
            ['Block reward', reward?.minerReward && `${atv(reward.minerReward)} (without priority fees)`],
            ['Estimated network hashrate', seconds > 0 && `${hashrate(work / seconds)}, the work of the last ${counted.length} blocks divided by the time they took. Luck moves it: more blocks give a steadier number`],
            ['Average block time', `${(seconds / counted.length).toFixed(1)} s`],
            ['Shortest and longest', `${Math.min(...gaps)} s and ${Math.max(...gaps)} s`],
            ['Blocks without transactions', counted.filter(({ transactions }) => !transactions).length],
            ['Ommers included', counted.reduce((sum, { uncles }) => sum + uncles, 0)],
          ]),
          `Reward addresses of the last ${counted.length} blocks (a mining pool pays many miners from one address):\n${ranked
            .slice(0, LISTED_MINERS)
            .map(([miner, mined]) => `${getAddress(miner)} ${mined} (${((mined / counted.length) * 100).toFixed(1)}%)`)
            .join('\n')}${ranked.length > LISTED_MINERS ? `\n… and ${ranked.length - LISTED_MINERS} more` : ''}`,
        ].join('\n\n')
      },
    },
  ]
}

function hashrate(perSecond) {
  const names = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s']
  let value = perSecond
  let index = 0
  while (value >= 1000 && index < names.length - 1) [value, index] = [value / 1000, index + 1]
  return `${value.toFixed(1)} ${names[index]}`
}
