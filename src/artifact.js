import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'

const MAX_FILE_BYTES = 20 * 1024 * 1024

// A server on the user's own computer can take compiled code from a file, so that thousands of hex digits do not have
// to pass through the conversation. A hosted server never opens files.
export const bytecodeInput = ({ localFiles }) => ({
  bytecode: z.string().max(200_000).optional().describe('Compiled code as 0x hex'),
  ...(localFiles && {
    artifact: z
      .string()
      .max(1000)
      .optional()
      .describe('Better than bytecode: path to the JSON file that Foundry or Hardhat wrote, such as "/project/out/Token.sol/Token.json"'),
  }),
})

// Returns { creation, runtime }. Plain bytecode is returned as creation code.
export async function readBytecode({ localFiles }, { bytecode, artifact }) {
  if (!localFiles || !artifact) {
    if (!bytecode) throw new Error(localFiles ? 'Give bytecode or artifact.' : 'Give bytecode.')
    return { creation: checked(bytecode, 'bytecode') }
  }
  if (!/\.json$/i.test(artifact)) throw new Error('artifact: must be the .json file that the compiler wrote.')
  let content
  try {
    if ((await stat(artifact)).size > MAX_FILE_BYTES) throw new Error()
    content = JSON.parse(await readFile(artifact, 'utf8'))
  } catch {
    throw new Error('artifact: cannot read this file as a compiler artifact. Give the full path.')
  }
  const code = (entry) => (typeof entry === 'string' ? entry : entry?.object)
  const creation = code(content?.bytecode)
  if (!creation || creation === '0x') throw new Error('artifact: no bytecode in this file. Interfaces and abstract contracts have none.')
  const runtime = code(content.deployedBytecode)
  return {
    creation: checked(creation, 'artifact'),
    runtime: runtime && runtime !== '0x' ? checked(runtime, 'artifact') : undefined,
    foundry: typeof content.bytecode === 'object',
    compiler: content.metadata?.compiler?.version,
    evmVersion: content.metadata?.settings?.evmVersion,
    constructorAbi: Array.isArray(content.abi) ? content.abi.find(({ type }) => type === 'constructor') : undefined,
  }
}

function checked(text, name) {
  const code = text.trim().startsWith('0x') ? text.trim() : `0x${text.trim()}`
  if (code.includes('__')) throw new Error(`${name}: the code still has library placeholders. Link the libraries first.`)
  if (!/^0x([0-9a-fA-F]{2})+$/.test(code)) throw new Error(`${name}: not complete hex. Check that nothing was cut off.`)
  return code
}
