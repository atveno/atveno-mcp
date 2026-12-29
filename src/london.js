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

// solc appends metadata to the code of every contract, and a contract that creates others carries theirs as well. It is
// data, not code, and the hash in it can contain any byte. These are the fields that solc has used since version 0.4.7.
const METADATA =
  /[\xa1-\xa3](?:\x64ipfs\x58\x22[^]{34}|\x65bzzr[01]\x58\x20[^]{32}|\x6cexperimental\xf5|\x64solc\x43[^]{3})+\x00[^]/g

// Behind the code, solc puts data such as long error messages, where the letter "I" would look like BLOBHASH. So after an
// instruction that ends or jumps, only a JUMPDEST can start code again.
const JUMPDEST = 0x5b
const ENDINGS = new Set([0x00, 0x56, 0xf3, 0xfd, 0xfe, 0xff]) // STOP, JUMP, RETURN, REVERT, INVALID, SELFDESTRUCT

// Returns the offsets of every later opcode: { PUSH0: [12, 40] }.
export function findLaterOpcodes(bytecode) {
  const code = Buffer.from(bytecode.slice(2), 'hex')
  const metadata = [...code.toString('latin1').matchAll(METADATA)]
  const found = {}
  let start = 0
  let isCode = true
  for (const { index, 0: text } of [...metadata, { index: code.length, 0: '' }]) {
    for (let i = start; i < index; i++) {
      const op = code[i]
      if (op === JUMPDEST) isCode = true
      if (isCode && LATER_OPCODES[op]) (found[LATER_OPCODES[op]] ??= []).push(i)
      if (ENDINGS.has(op)) isCode = false
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f // skip the bytes that PUSH1 to PUSH32 carry
    }
    start = index + text.length
    isCode = false
  }
  return found
}
