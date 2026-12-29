import { fetchText, parseJson } from './fetch.js'
import { createLimiter } from './limit.js'

export function createExplorer({ url, requestsPerSecond }) {
  const take = createLimiter(requestsPerSecond)

  // Returns null when the explorer does not know the item.
  async function get(path, query = {}) {
    await take()
    const search = new URLSearchParams(query).toString()
    const { status, text } = await fetchText('The block explorer', `${url}/api/v2${path}${search ? `?${search}` : ''}`)
    if (status === 404) return null
    if (status === 429) throw new Error('The block explorer is limiting requests. Try again in a few seconds.')
    if (status !== 200) throw new Error(`The block explorer answered with HTTP ${status}. Try again later.`)
    return parseJson('The block explorer', text)
  }

  // For details that are nice to have: a problem with the explorer must not hide what the chain says.
  // Returns undefined when the explorer did not answer, and null when it does not know the item.
  async function tryGet(path, query) {
    try {
      return await get(path, query)
    } catch {
      return undefined
    }
  }

  return { get, tryGet }
}
