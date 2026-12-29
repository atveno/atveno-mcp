import { getAddress, isAddress, isHex } from 'viem'
import { parseSignature, typeName } from './signature.js'

export function toAddress(text, name = 'address') {
  const value = String(text).trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${name}: ${JSON.stringify(value.slice(0, 80))} is not an address.`)
  if (!isAddress(value)) {
    throw new Error(`${name}: ${value} has a wrong checksum, so at least one character is not what it should be. Get the address again.`)
  }
  return getAddress(value)
}

export const parseFunction = (text) => parseSignature('function', text)
export const parseEvent = (text) => parseSignature('event', text)
export const parseConstructor = (text) => parseSignature('constructor', text)

// Turns the strings of a tool call into the values that the ABI encoder expects.
export function toArguments(inputs, values) {
  if (inputs.length !== values.length) {
    const expected = inputs.map((input) => [typeName(input), input.name].filter(Boolean).join(' ')).join(', ')
    throw new Error(`Expected ${inputs.length} argument${inputs.length === 1 ? '' : 's'} (${expected}), got ${values.length}.`)
  }
  return inputs.map((input, index) => toValue(input, values[index], input.name || `argument ${index + 1}`))
}

export function toValue(input, value, name) {
  const { type } = input
  const wrong = (expected) => new Error(`${name}: ${JSON.stringify(value)?.slice(0, 120)} is not ${expected}.`)

  const array = type.match(/^(.*)\[(\d*)\]$/)
  if (array) {
    const items = fromJson(value)
    if (!Array.isArray(items)) throw wrong(`a JSON array for ${type}`)
    if (array[2] && items.length !== Number(array[2])) throw wrong(`an array of ${array[2]} items`)
    return items.map((item, index) => toValue({ ...input, type: array[1] }, item, `${name}[${index}]`))
  }
  if (type === 'tuple') {
    const fields = fromJson(value)
    if (!fields || typeof fields !== 'object') throw wrong(`a JSON array or object for ${typeName(input)}`)
    const names = input.components.map((field) => field.name)
    if (Array.isArray(fields)) {
      if (fields.length !== names.length) throw wrong(`a struct of ${names.length} fields, ${typeName(input)}`)
      return input.components.map((field, index) => toValue(field, fields[index], `${name}.${field.name || index}`))
    }
    for (const key of Object.keys(fields)) {
      if (!names.includes(key)) throw new Error(`${name}: the struct ${typeName(input)} has no field ${JSON.stringify(key.slice(0, 80))}.`)
    }
    return input.components.map((field) => {
      if (!field.name || !Object.hasOwn(fields, field.name)) {
        throw new Error(`${name}: ${field.name || 'a field without a name'} is missing. The struct is ${typeName(input)}.`)
      }
      return toValue(field, fields[field.name], `${name}.${field.name}`)
    })
  }
  if (type === 'address') return toAddress(value, name)
  if (type === 'bool') {
    if (value === true || value === 'true') return true
    if (value === false || value === 'false') return false
    throw wrong('true or false')
  }
  if (/^u?int/.test(type)) {
    // A JSON number above 2^53 has already lost digits.
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
      throw new Error(`${name}: write ${value} as a string in the JSON, because a number this large loses digits.`)
    }
    if (!/^-?\d+$|^0x[0-9a-fA-F]+$/.test(String(value).trim())) throw wrong('a whole number. Use the smallest unit, such as wei')
    return BigInt(String(value).trim())
  }
  if (type.startsWith('bytes')) {
    if (!isHex(value) || value.length % 2) throw wrong('0x-prefixed hex')
    const size = Number(type.slice(5))
    if (size && value.length !== 2 + size * 2) throw wrong(`${size} bytes of hex`)
    return value
  }
  if (typeof value !== 'string') throw wrong('text in quotes')
  return value
}

// The same value for a person to read: structs with the names of their fields.
export function labelled(input, value) {
  const array = input.type.match(/^(.*)\[\d*\]$/)
  if (array) return value.map((item) => labelled({ ...input, type: array[1] }, item))
  if (!input.components) return value
  const fields = input.components.map((field, index) => [field.name || String(index), labelled(field, value[index])])
  return Object.fromEntries(fields)
}

function fromJson(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

// A function given by name alone is looked up in the ABI that the explorer has for a verified contract.
export async function findFunction(explorer, contract, text, argumentCount) {
  if (text.includes('(')) return parseFunction(text)
  const name = text.trim()
  const source = await explorer.get(`/smart-contracts/${contract}`)
  if (!Array.isArray(source?.abi)) {
    throw new Error(`${contract} is not verified on the explorer, so its functions are unknown. Give the full signature, like "balanceOf(address) view returns (uint256)".`)
  }
  const named = source.abi.filter((item) => item.type === 'function' && item.name === name)
  const matching = named.filter((item) => item.inputs.length === argumentCount)
  if (matching.length === 1) return matching[0]
  if (!named.length) throw new Error(`The verified ABI of ${contract} has no function called ${JSON.stringify(name.slice(0, 80))}.`)
  const options = named.map((item) => `${item.name}(${item.inputs.map(({ type }) => type).join(',')})`)
  throw new Error(`Give the full signature. The contract has: ${options.join(', ')}.`)
}
