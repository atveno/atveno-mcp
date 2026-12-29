import { AsyncLocalStorage } from 'node:async_hooks'

// Who a call is for, so that the limits below can be fair: { client, signal }. Set by the web server.
export const caller = new AsyncLocalStorage()

const MAX_QUEUE_SECONDS = 5
const MAX_WAIT_MS = 10_000
const MAX_CLIENTS = 1000
const busy = () => new Error('This server is busy. Try again in a few seconds.')

// Lets `rate` units per second through, with a burst of the same size. When there is more to do than that, clients take
// turns, so one that sends a lot waits behind its own requests and not in front of everybody else's.
export function createLimiter(rate) {
  if (!rate) return async () => caller.getStore()?.signal?.throwIfAborted()
  const queues = new Map() // client -> { waiting, units }, in the order of their turns
  let available = rate
  let updated = performance.now()
  let timer

  return function take(units = 1) {
    const { client = '', signal } = caller.getStore() ?? {}
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const queue = queues.get(client) ?? { waiting: [], units: 0 }
      if (queue.waiting.length && queue.units + units > rate * MAX_QUEUE_SECONDS) throw busy()
      if (!queues.has(client) && queues.size >= MAX_CLIENTS) throw busy()

      const waiter = { units, settled: false }
      const settle = (finish, value) => {
        if (waiter.settled) return
        waiter.settled = true
        clearTimeout(expiry)
        signal?.removeEventListener('abort', leave)
        finish(value)
      }
      const leave = () => settle(reject, signal.reason)
      const expiry = setTimeout(() => settle(reject, busy()), MAX_WAIT_MS)
      signal?.addEventListener('abort', leave)
      waiter.go = () => settle(resolve)

      queue.waiting.push(waiter)
      queue.units += units
      queues.set(client, queue)
      serve()
    })
  }

  function serve() {
    clearTimeout(timer)
    const now = performance.now()
    available = Math.min(rate, available + ((now - updated) / 1000) * rate)
    updated = now
    while (queues.size) {
      const [client, queue] = queues.entries().next().value
      const [waiter] = queue.waiting
      // A single call may cost more than one second allows. It goes ahead on a full second, and the next ones wait longer.
      const needed = Math.min(waiter.units, rate)
      if (!waiter.settled && needed > available) {
        timer = setTimeout(serve, Math.ceil(((needed - available) / rate) * 1000))
        return
      }
      queue.waiting.shift()
      queue.units -= waiter.units
      if (waiter.settled) {
        // It left or gave up, so its client keeps its turn.
        if (!queue.waiting.length) queues.delete(client)
        continue
      }
      available -= waiter.units
      queues.delete(client)
      if (queue.waiting.length) queues.set(client, queue)
      waiter.go()
    }
  }
}

// Runs `task` for every item, at most `width` at a time, and keeps the order of the results.
export async function mapLimited(items, width, task) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return results
}
