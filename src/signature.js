// Reads Solidity signatures such as "transfer(address to, uint256 value) returns (bool)" into ABI items.
//
// The parsers of viem and abitype keep every type that they have seen in memory for good. That is fine for the
// signatures of a program and not for those that anybody can send to a public server.

const MAX_LENGTH = 2000
const MAX_DEPTH = 6
const NAME = /^[A-Za-z_$][\w$]*$/
const ELEMENTARY = /^(address|bool|string|bytes([1-9]|[12]\d|3[0-2])?|u?int([1-9]\d{0,2})?)$/
const LOCATIONS = ['memory', 'calldata', 'storage']
const MUTABILITY = ['view', 'pure', 'payable', 'nonpayable']
const IGNORED = ['external', 'public', 'virtual', 'override', 'anonymous']

const EXAMPLE = {
  function: 'balanceOf(address) view returns (uint256)',
  event: 'Transfer(address indexed from, address indexed to, uint256 value)',
  constructor: 'constructor(address owner, uint256 cap)',
}

export function parseSignature(kind, text) {
  try {
    if (text.length > MAX_LENGTH) throw new Error('it is too long')
    return parse(kind, text)
  } catch (error) {
    const start = JSON.stringify(text.slice(0, 200))
    throw new Error(`Cannot read ${start} as a Solidity ${kind}: ${error.message}. Write it like "${EXAMPLE[kind]}".`)
  }
}

function parse(kind, text) {
  const tokens = text.match(/[\w$]+|[(),;]|(?:\[\d*\])+|\S/g) ?? []
  let position = 0
  const peek = () => tokens[position]
  const next = () => tokens[position++]
  const expect = (token) => {
    if (next() !== token) throw new Error(`"${token}" is missing`)
  }

  if (peek() === kind) next()
  let name
  if (kind !== 'constructor') {
    name = next()
    if (!NAME.test(name ?? '')) throw new Error('it has no name')
  }
  const inputs = parameters(1)
  let stateMutability = 'nonpayable'
  let outputs = []
  // "name(inputs)(outputs)" is the short form of "name(inputs) returns (outputs)".
  if (kind === 'function' && peek() === '(') outputs = parameters(1)
  while (position < tokens.length) {
    const word = next()
    if (MUTABILITY.includes(word) && kind !== 'event') stateMutability = word
    else if (word === 'returns' && kind === 'function') outputs = parameters(1)
    else if (word === ';' && position === tokens.length) break
    else if (!IGNORED.includes(word)) throw new Error(`${JSON.stringify(word)} is not expected there`)
  }
  if (kind === 'event') return { type: kind, name, inputs }
  if (kind === 'constructor') return { type: kind, inputs, stateMutability }
  return { type: kind, name, inputs, outputs, stateMutability }

  function parameters(depth) {
    if (depth > MAX_DEPTH) throw new Error('its structs are nested too deeply')
    expect('(')
    const list = []
    if (peek() === ')') {
      next()
      return list
    }
    for (;;) {
      list.push(parameter(depth))
      const token = next()
      if (token === ')') return list
      if (token !== ',') throw new Error('")" is missing')
    }
  }

  function parameter(depth) {
    let components
    let type
    if (peek() === '(' || peek() === 'tuple') {
      if (peek() === 'tuple') next()
      components = parameters(depth + 1)
      if (!components.length) throw new Error('a struct needs fields')
      type = 'tuple'
    } else {
      type = next() ?? ''
      const bits = ELEMENTARY.exec(type)?.[3]
      if (!ELEMENTARY.test(type) || (bits !== undefined && (Number(bits) % 8 || Number(bits) < 8 || Number(bits) > 256))) {
        throw new Error(`${JSON.stringify(type)} is not a type. Write a struct as its fields in parentheses`)
      }
      if (type === 'uint' || type === 'int') type += '256'
      if (type === 'address' && peek() === 'payable') next()
    }
    if (peek()?.startsWith('[')) {
      const brackets = next()
      if (!/^(\[\d*\])+$/.test(brackets)) throw new Error(`${JSON.stringify(brackets)} is not expected there`)
      // Solidity has no arrays of length 0. Decoding many of them would never end, because they take up no data.
      if (/\[0/.test(brackets) || brackets.split('[').length > MAX_DEPTH + 1) throw new Error(`${brackets} is not a valid array`)
      type += brackets
    }
    const item = { type, ...(components && { components }) }
    if (kind === 'event' && depth === 1) item.indexed = false
    while (NAME.test(peek() ?? '')) {
      const word = next()
      if (word === 'indexed' && kind === 'event' && depth === 1) item.indexed = true
      else if (LOCATIONS.includes(word)) continue
      else if (item.name === undefined) item.name = word
      else throw new Error(`${JSON.stringify(word)} is not expected there`)
    }
    return item
  }
}

// "tuple[]" says little, so write a struct with its fields: "(address to, uint256 value)[]".
export function typeName({ type, components }) {
  if (!components) return type
  return `(${components.map((field) => [typeName(field), field.name].filter(Boolean).join(' ')).join(', ')})${type.slice('tuple'.length)}`
}
