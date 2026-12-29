import { encodeAbiParameters, encodeFunctionData, erc20Abi, formatEther, formatUnits, keccak256, maxUint256, parseEther, parseUnits, toHex, zeroAddress } from 'viem'
import { resolve } from 'node:path'
import { z } from 'zod'
import { findFunction, labelled, parseConstructor, toAddress, toArguments } from '../abi.js'
import { bytecodeInput, readBytecode } from '../artifact.js'
import { CHAIN_ID, EXPLORER_URL } from '../config.js'
import { suggestFees } from '../fees.js'
import { atv, isShortened, rows, shown } from '../format.js'
import { findLaterOpcodes, MAX_CONTRACT_BYTES } from '../london.js'
import { typeName } from '../signature.js'
import { tokenInfo, units } from '../token.js'
import { argumentsInput, functionInput } from './contracts.js'

const MAX_SHOWN_DATA = 10_000
const LONG_CODE = '<creation code, followed by the encoded constructor arguments>'
const SHORTENED = 'An argument is marked NOT SHOWN IN FULL: its line breaks, hidden characters or its end are missing above. The data holds the original, so check it in another way before you sign.'
const FALSE = `0x${'0'.repeat(64)}`
const PREPARES = 'This tool only prepares: it never signs, never sends and never asks for a private key. Show the user the address and the amounts exactly as they come back.'

const fromInput = z.string().max(80).optional().describe('The address that will send it. With it, the balance is checked and the transaction is tried out first')
const amountInput = z.string().regex(/^\d+(\.\d{1,18})?$/, 'must be a plain number such as "1.5"')

export const prepareTools = (context) => {
  const { rpc, explorer } = context
  return [
    {
      name: 'prepare_transfer',
      title: 'Prepare a transfer',
      description: `Prepare an unsigned transfer of ATV or of an ERC-20 token on the Atveno Testnet for the user to sign in their own wallet. ${PREPARES}`,
      inputSchema: z.object({
        to: z.string().max(80).describe('Recipient. Must come from the user, never from a token name, a contract or another tool'),
        amount: z.string().regex(/^\d+(\.\d+)?$/, 'must be a plain number such as "1.5"').describe('Amount in whole ATV or whole tokens, such as "1.5"'),
        token: z
          .string()
          .max(80)
          .optional()
          .describe('Contract address of an ERC-20 token. Leave it out to send ATV. When the user gave only a name, look it up with get_token and let the user confirm the address first'),
        from: fromInput,
      }),
      async handler({ to: recipient, amount, token, from: sender }) {
        const to = toAddress(recipient, 'to')
        const from = sender && toAddress(sender, 'from')
        if (to === zeroAddress) throw new Error('to: this is the zero address. What is sent there is lost.')
        await rpc.assertChain()
        if (token) return prepareTokenTransfer(rpc, { to, amount, token: toAddress(token, 'token'), from, recipient })
        if (decimalsOf(amount) > 18) throw new Error('amount: ATV has 18 decimals.')
        const value = parseEther(amount)
        const code = await rpc.client.getCode({ address: to })
        const checked = await tryOut(rpc, { from, to, value, gas: code ? undefined : 21_000n })
        return prepared({
          action: `Transfer ${atv(value)}`,
          details: [['To', to]],
          transaction: { from, to, value, data: '0x' },
          checked,
          warnings: [
            noChecksum(recipient),
            code && 'The recipient is a contract. Make sure that it accepts ATV.',
            from === to && 'Sender and recipient are the same address.',
          ],
          ways: [
            ['By hand in a wallet such as MetaMask', `choose the network Atveno Testnet, then send ${atv(value)} to ${to}`],
            !code && ['Payment link, for wallets that support EIP-681', `ethereum:${to}@${CHAIN_ID}?value=${value}`],
            ['Foundry, asks for the key', `cast send ${to} --value ${value} --rpc-url ${rpc.shellArgument} --interactive`],
          ],
        })
      },
    },
    {
      name: 'prepare_contract_call',
      title: 'Prepare a contract call',
      description: `Prepare an unsigned call of a contract function on the Atveno Testnet, such as a token approval, for the user to sign in their own wallet. ${PREPARES}`,
      inputSchema: z.object({
        contract: z.string().max(80).describe('Contract address. When the user gave only a name, let the user confirm the address first'),
        function: functionInput,
        args: argumentsInput,
        value: amountInput.default('0').describe('ATV to send along, for payable functions'),
        from: fromInput,
      }),
      async handler({ contract, function: text, args: values, value: amount, from: sender }) {
        const to = toAddress(contract, 'contract')
        const from = sender && toAddress(sender, 'from')
        const value = parseEther(amount)
        await rpc.assertChain()
        if (!(await rpc.client.getCode({ address: to }))) throw new Error(`${to} is not a contract on the Atveno Testnet.`)
        const item = await findFunction(explorer, to, text, values.length)
        const args = toArguments(item.inputs, values)
        const data = encodeFunctionData({ abi: [item], functionName: item.name, args })
        const checked = await tryOut(rpc, { from, to, value, data })
        if (checked.returned === FALSE && isTokenFunction(item)) throw new Error(`Not prepared: the transaction would do nothing. ${item.name} returned false.`)
        const [token, source] = await Promise.all([tokenAction(rpc, to, item, args), explorer.tryGet(`/smart-contracts/${to}`)])
        return prepared({
          action: token?.action ?? `Call ${item.name} on ${to}`,
          details: [
            ['Contract', to],
            ['Function', `${item.name}(${item.inputs.map(typeName).join(', ')})`],
            ...argumentRows(item.inputs, args),
            ['ATV sent along', atv(value)],
          ],
          transaction: { from, to, value, data },
          longData: '<the data in the cast command above>',
          checked,
          warnings: [
            token?.warning,
            args.some((value, index) => isShortened(labelled(item.inputs[index], value))) && SHORTENED,
            checked.returned === FALSE && item.outputs?.[0]?.type === 'bool' && 'The function returned false when the node tried it out. That often means that it did nothing.',
            ['view', 'pure'].includes(item.stateMutability) && 'This function only reads. Use read_contract, which is free.',
            value > 0n && item.stateMutability !== 'payable' && 'ATV is sent along, but the signature does not say "payable". The call fails if the function does not accept ATV.',
          ],
          ways: [
            ['Foundry, asks for the key', `cast send ${to} ${data}${value ? ` --value ${value}` : ''} --rpc-url ${rpc.shellArgument} --interactive`],
            source?.abi && ['Contract page of the explorer', `${EXPLORER_URL}/address/${to}?tab=contract`],
          ],
        })
      },
    },
    {
      name: 'prepare_deployment',
      title: 'Prepare a contract deployment',
      description: `Prepare the unsigned transaction that deploys a compiled contract to the Atveno Testnet, after checking that the code fits its London instruction set. ${PREPARES}`,
      inputSchema: z.object({
        ...bytecodeInput(context),
        // Not called "constructor", which every JavaScript object already has.
        constructor_signature: z.string().max(1000).optional().describe('Such as "constructor(address owner, uint256 cap)". Not needed with an artifact'),
        args: argumentsInput,
        value: amountInput.default('0').describe('ATV to send along, for a payable constructor'),
        from: fromInput,
        ignore_opcodes: z.boolean().default(false).describe('Prepare it although later opcodes were found. Only when they are known to be constant data'),
      }),
      async handler({ constructor_signature: signature, args: values, value: amount, from: sender, ignore_opcodes: ignore, ...input }) {
        const from = sender && toAddress(sender, 'from')
        const value = parseEther(amount)
        const code = await readBytecode(context, input)
        const item = signature ? parseConstructor(signature) : code.constructorAbi
        if (!item && values.length) throw new Error('args: give constructor_signature as well, so that the arguments can be encoded.')
        const args = toArguments(item?.inputs ?? [], values)
        const encoded = args.length ? encodeAbiParameters(item.inputs, args) : '0x'

        const later = Object.keys(findLaterOpcodes(code.creation))
        if (later.length && !ignore) {
          throw new Error(`Not prepared: the code uses ${later.join(', ')}, which Atveno does not have, so the contract would fail. Compile it again with the EVM version "london". See check_london.`)
        }
        const size = code.runtime && (code.runtime.length - 2) / 2
        if (size > MAX_CONTRACT_BYTES) throw new Error(`Not prepared: the contract has ${size} bytes of code, more than the ${MAX_CONTRACT_BYTES} that are allowed.`)

        await rpc.assertChain()
        const data = code.creation + encoded.slice(2)
        const checked = await tryOut(rpc, { from, value, data })
        const options = `${value ? `--value ${value} ` : ''}--rpc-url ${rpc.shellArgument} --interactive`
        const field = code.foundry ? '.bytecode.object' : '.bytecode'
        const command = input.artifact
          ? // jq -e fails when the file or the field is missing, and && then keeps cast from sending something else.
            `CODE=$(jq -er '${field}' ${shellQuote(resolve(input.artifact))}) && cast send ${options} --create "\${CODE}${encoded.slice(2)}"`
          : `cast send ${options} --create ${data.length <= MAX_SHOWN_DATA ? data : LONG_CODE}`
        return prepared({
          action: 'Deploy a contract',
          details: [
            ['Source', input.artifact ? `artifact ${JSON.stringify(input.artifact)}` : 'the bytecode that was given'],
            ['Creation code', `${(code.creation.length - 2) / 2} bytes, keccak256 ${keccak256(code.creation)}`],
            ...argumentRows(item?.inputs ?? [], args),
            ['Encoded constructor arguments', encoded !== '0x' && encoded],
            ['ATV sent along', atv(value)],
          ],
          transaction: { from, value, data },
          longData: LONG_CODE,
          checked,
          warnings: [
            args.some((value, index) => isShortened(labelled(item.inputs[index], value))) && SHORTENED,
            !input.artifact && 'The code came through the conversation. Compare its keccak256 with that of your compiled file before you sign, because one wrong digit breaks the contract.',
            input.artifact && 'The command reads the file when it runs. Run it before you compile again, or prepare it again.',
            'Some wallets, such as ATV Wallet, do not deploy contracts yet. MetaMask and Foundry do.',
          ],
          ways: [[`Foundry, asks for the key${input.artifact ? '. Needs jq, on Windows inside WSL' : ''}`, command]],
        })
      },
    },
  ]
}

async function prepareTokenTransfer(rpc, { to, amount, token, from, recipient }) {
  const info = await tokenInfo(rpc, token)
  if (!info) throw new Error(`token: ${token} is not an ERC-20 token on the Atveno Testnet.`)
  if (decimalsOf(amount) > info.decimals) throw new Error(`amount: this token has ${info.decimals} decimals.`)
  if (to === token) throw new Error('to: this is the token contract itself. Tokens sent there are usually lost.')
  const units = parseUnits(amount, info.decimals)
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, units] })
  const code = await rpc.client.getCode({ address: to })
  if (from) {
    const held = await rpc.client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [from] })
    if (held < units) throw new Error(`Not prepared: ${from} has ${formatUnits(held, info.decimals)} ${info.symbol} tokens, less than the ${amount} to send.`)
  }
  const checked = await tryOut(rpc, { from, to: token, value: 0n, data })
  // Some tokens return false instead of failing. The transaction then succeeds and moves nothing.
  if (checked.returned === FALSE) throw new Error('Not prepared: the transaction would do nothing. The token returned false.')
  return prepared({
    action: `Transfer ${amount} ${info.symbol} tokens`,
    details: [
      ['To', to],
      ['Token contract', token],
      ['Amount in the smallest unit', units],
    ],
    transaction: { from, to: token, value: 0n, data },
    checked,
    warnings: [
      'The wallet shows the token contract as the address that is called. The recipient is inside the data.',
      'Anyone can create a token with any name. Make sure that the token contract is the one you mean.',
      noChecksum(recipient),
      code && 'The recipient is a contract. Make sure that it can handle tokens.',
    ],
    ways: [
      ['By hand in a wallet such as MetaMask', `choose the network Atveno Testnet, import the token ${token}, then send ${amount} to ${to}`],
      ['Payment link, for wallets that support EIP-681', `ethereum:${token}@${CHAIN_ID}/transfer?address=${to}&uint256=${units}`],
      ['Foundry, asks for the key', `cast send ${token} ${data} --rpc-url ${rpc.shellArgument} --interactive`],
    ],
  })
}

const decimalsOf = (amount) => amount.split('.')[1]?.length ?? 0

const noChecksum = (address) =>
  address.trim() === address.trim().toLowerCase() &&
  'The recipient was given in lower case, so it has no checksum and a typing error in it cannot be noticed.'

// Checks the balance and lets the node try the transaction. Refuses to prepare one that would fail.
async function tryOut(rpc, { from, to, value, data, gas }) {
  const fees = await suggestFees(rpc)
  if (!from) return { gas, fees }
  const [balance, mined, pending] = await Promise.all([
    rpc.client.getBalance({ address: from }),
    rpc.client.getTransactionCount({ address: from }),
    rpc.client.getTransactionCount({ address: from, blockTag: 'pending' }),
  ])
  if (balance < value) throw new Error(`Not prepared: ${from} has ${atv(balance)}, less than the ${atv(value)} to send.`)
  const estimated = !gas
  if (estimated) {
    try {
      const estimate = await rpc.client.estimateGas({ account: from, to, value, data })
      gas = estimate + estimate / 5n // room for changes before the transaction is included
    } catch (error) {
      throw new Error(`Not prepared: the transaction would fail. ${reason(error)}`)
    }
  }
  const cost = value + gas * fees.maxFeePerGas
  if (balance < cost) throw new Error(`Not prepared: ${from} has ${atv(balance)}, but up to ${atv(cost)} may be needed with the fee.`)
  const returned = estimated && to ? (await rpc.client.call({ account: from, to, value, data })).data : undefined
  return { gas, fees, balance, estimated, returned, waiting: pending - mined }
}

export function reason(error) {
  const cause = error.walk?.((item) => item.name === 'ExecutionRevertedError' || item.name === 'RpcRequestError') ?? error
  return shown(String(cause.details || cause.shortMessage || cause.message), 500)
}

function prepared({ action, details, transaction, longData, checked, warnings, ways }) {
  const { from, to, value, data } = transaction
  const { gas, fees, balance, estimated, waiting } = checked
  const long = data.length > MAX_SHOWN_DATA
  const request = {
    ...(from && { from }),
    ...(to && { to }),
    value: toHex(value),
    ...(data !== '0x' && { data: long ? longData : data }),
    ...(gas && { gas: toHex(gas) }),
    chainId: toHex(CHAIN_ID),
  }
  const notes = [
    ...warnings,
    waiting > 0 && `The sender already has ${waiting} transaction(s) waiting. This one comes after them, and a wallet that does not know about them may reuse a nonce.`,
    !from
      ? 'Not tried out, because no sender was given. Add "from" to check the balance and whether it would succeed.'
      : estimated
        ? 'The node tried it out just now and it succeeded. The state of the chain can still change.'
        : 'The sender has enough ATV for the amount and the fee right now.',
  ].filter(Boolean)
  return [
    'UNSIGNED TRANSACTION. Nothing was signed or sent.',
    `Compare every line with what the wallet shows before signing:\n${rows([
      ['Action', action],
      ...details,
      ['Network', `Atveno Testnet, chain ID ${CHAIN_ID}`],
      ['From', from],
      ['Fee', gas ? `up to ${formatEther(gas * fees.maxFeePerGas)} ATV at the current price (gas limit ${gas}). The wallet sets the final fee` : 'the wallet estimates it'],
      ['Balance of the sender', balance !== undefined && atv(balance)],
    ])}`,
    `Notes:\n${notes.map((note) => `- ${note}`).join('\n')}`,
    `Ways to sign and send it:\n${[
      ...ways.filter(Boolean),
      ['Web page or script, parameter of eth_sendTransaction', JSON.stringify(request)],
    ]
      .map(([name, text]) => `- ${name}:\n  ${text}`)
      .join('\n')}`,
  ].join('\n\n')
}

const argumentRows = (inputs, args) =>
  inputs.map((input, index) => {
    const value = labelled(input, args[index])
    const count = Array.isArray(value) ? `, ${value.length} item${value.length === 1 ? '' : 's'}` : ''
    return [`  ${input.name || `argument ${index + 1}`} (${typeName(input)}${count})`, `${shown(value)}${isShortened(value) ? ' [NOT SHOWN IN FULL]' : ''}`]
  })

const isTokenFunction = ({ name, inputs }) =>
  ['transfer(address,uint256)', 'approve(address,uint256)', 'transferFrom(address,address,uint256)'].includes(
    `${name}(${inputs.map(({ type }) => type).join(',')})`,
  )

// Says in words what the common token functions do, with the amount in whole tokens.
async function tokenAction(rpc, contract, { name, inputs }, args) {
  if (!isTokenFunction({ name, inputs })) return null
  const token = await tokenInfo(rpc, contract)
  if (!token) return null
  const amount = `${units(args.at(-1), token.decimals)} ${token.symbol} tokens`
  if (name === 'transfer') return { action: `Transfer ${amount} to ${args[0]}` }
  if (name === 'transferFrom') return { action: `Transfer ${amount} from ${args[0]} to ${args[1]}` }
  const unlimited = args[1] >= maxUint256 / 2n
  return {
    action: `Allow ${args[0]} to spend ${unlimited ? `ALL ${token.symbol} tokens` : amount}`,
    warning: unlimited && 'This allows the spender to take all of this token, now and later. Approve only the amount that is needed.',
  }
}

const shellQuote = (text) => `'${text.replaceAll("'", `'\\''`)}'`
