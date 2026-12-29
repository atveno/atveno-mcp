import { formatEther, formatGwei } from 'viem'

export const atv = (wei) => `${formatEther(BigInt(wei))} ATV`
export const gwei = (wei) => `${formatGwei(BigInt(wei))} gwei`

export function when(seconds) {
  const age = Math.max(0, Math.round(Date.now() / 1000 - Number(seconds)))
  const [amount, unit] =
    age < 120 ? [age, 'second'] : age < 7200 ? [age / 60, 'minute'] : age < 172800 ? [age / 3600, 'hour'] : [age / 86400, 'day']
  const rounded = Math.round(amount)
  return `${new Date(Number(seconds) * 1000).toISOString().replace('.000Z', 'Z')} (${rounded} ${unit}${rounded === 1 ? '' : 's'} ago)`
}

// "Label: value" lines. Rows without a value are left out.
export function rows(entries) {
  return entries
    .filter((entry) => entry && ![undefined, null, false, ''].includes(entry[1]))
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n')
}

// Names, symbols and other text that anyone can put on the chain. On one line and short, so that it reads as data and
// cannot pass for part of the answer.
function clean(text, max) {
  const line = String(text ?? '')
    .slice(0, max * 4)
    .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

export const quoted = (text, max = 80) => JSON.stringify(clean(text, max))

const MAX_CHARACTERS = 20_000

// A decoded value of any type, with the same care for the strings in it.
export function shown(value, max = 2000) {
  return render(value, (text) => clean(text, text.startsWith('0x') ? MAX_CHARACTERS : max), (text) => clean(text, MAX_CHARACTERS))
}

// Whether `shown` leaves something out: line breaks, hidden characters or the end of something long.
export function isShortened(value, max = 2000) {
  const unchanged = (text) => text
  return shown(value, max) !== render(value, unchanged, unchanged)
}

function render(value, text, whole) {
  const walk = (item) => {
    if (typeof item === 'bigint') return item.toString()
    if (typeof item === 'string') return text(item)
    if (Array.isArray(item)) return item.map(walk)
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]))
    return item
  }
  const result = walk(value)
  if (typeof result !== 'string') return whole(JSON.stringify(result))
  return typeof value === 'bigint' || /^0x[0-9a-fA-F]*…?$/.test(result) ? result : JSON.stringify(result)
}

// One part of a long text, with a note on how to get the next one.
export function part(text, offset, size) {
  const end = Math.min(text.length, offset + size)
  const note = end < text.length ? `\n\n[Characters ${offset} to ${end} of ${text.length}. Continue with offset ${end}.]` : ''
  return text.slice(offset, end) + note
}
