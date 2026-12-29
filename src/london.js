// Opcodes that Ethereum added after London. Atveno runs the London instruction set and stops when it reaches one.
const LATER_OPCODES = {
  0x1e: 'CLZ',
  0x49: 'BLOBHASH',
  0x4a: 'BLOBBASEFEE',
  0x5c: 'TLOAD',
  0x5d: 'TSTORE',
  0x5e: 'MCOPY',
  0x5f: 'PUSH0',
}

export const MAX_CONTRACT_BYTES = 24_576 // EIP-170

// Returns the offsets of every later opcode: { PUSH0: [12, 40] }.
export function findLaterOpcodes(bytecode) {
  const code = Buffer.from(bytecode.slice(2), 'hex')
  const found = {}
  let start = 0
  for (const [from, to] of [...metadata(code), [code.length, code.length]]) {
    for (let i = start; i < from; i++) {
      const op = code[i]
      if (LATER_OPCODES[op]) (found[LATER_OPCODES[op]] ??= []).push(i)
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f // skip the bytes that PUSH1 to PUSH32 carry
    }
    start = Math.max(start, to)
  }
  return found
}

// solc appends metadata to the code of every contract. A contract that creates others also carries theirs. It is data,
// and the hash in it can contain any byte. The first form has a hash of the source, the second only the version.
const METADATA = /\xa2\x64ipfs\x58\x22\x12\x20[^]{32}\x64solc\x43[^]{3}\x00\x33|\xa1\x64solc\x43[^]{3}\x00\x0a/g

function metadata(code) {
  const ranges = [...code.toString('latin1').matchAll(METADATA)].map((match) => [match.index, match.index + match[0].length])
  // Other compilers and settings write other fields. At the very end, the last two bytes hold the length.
  const length = code.length > 2 ? code.readUInt16BE(code.length - 2) + 2 : 0
  const start = code.length - length
  if (length > 2 && start > 0 && (code[start] & 0xf0) === 0xa0 && ranges.at(-1)?.[1] !== code.length) ranges.push([start, code.length])
  return ranges
}
