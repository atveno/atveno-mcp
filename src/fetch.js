import { caller } from './limit.js'

const TIMEOUT_MS = 15_000
const MAX_BYTES = 8 * 1024 * 1024

// Fetches a text body with a time limit and a size limit. `name` is what an error message calls the service.
export async function fetchText(name, url, init = {}) {
  const cancelled = caller.getStore()?.signal
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(cancelled ? [cancelled] : [])])
  let response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal })
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? `did not answer within ${TIMEOUT_MS / 1000} seconds` : 'cannot be reached'
    throw new Error(`${name} ${reason}. Try again later.`)
  }

  const chunks = []
  let size = 0
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > MAX_BYTES) break
      chunks.push(chunk)
    }
  } catch {
    throw new Error(`${name} closed the connection early. Try again later.`)
  }
  if (size > MAX_BYTES) throw Object.assign(new Error(`${name} returned more than ${MAX_BYTES / 1024 / 1024} MB.`), { tooLarge: true })
  return { status: response.status, text: Buffer.concat(chunks).toString('utf8') }
}

export function parseJson(name, text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${name} returned something that is not JSON. Try again later.`)
  }
}
