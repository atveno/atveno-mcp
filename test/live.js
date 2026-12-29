// Reads from the public Atveno Testnet, the explorer and the docs, to notice when one of them changes.
// Run it with `npm run test:live`. It sends no transactions.
import assert from 'node:assert/strict'
import { after, before, it } from 'node:test'
import { connect } from './helpers.js'

let tools
before(async () => (tools = await connect({ localFiles: true })))
after(() => tools.stop())

async function ok(name, args) {
  const { text, failed } = await tools.call(name, args)
  assert.equal(failed, false, text)
  return text
}

it('knows the network', async () => {
  const text = await ok('get_network_info')
  assert.match(text, /Chain ID: 20261117/)
  assert.doesNotMatch(text, /Warning/)
})

it('finds the main topics in the docs', async () => {
  for (const [query, path] of [
    ['compile for London PUSH0', '/en/build'],
    ['how many confirmations', '/en/intro/faq'],
    ['get test tokens from the faucet', '/en/'],
    ['mining block reward', '/en/learn/rewards'],
  ]) {
    assert.ok((await ok('search_docs', { query })).includes(`https://docs.atveno.ai${path}`), query)
  }
  assert.match(await ok('read_doc', { page: '/en/build/contracts' }), /london/i)
  assert.match(await ok('read_doc', { page: '/zh/build/contracts' }), /[\u4e00-\u9fff]/)
})

it('follows a transaction from the newest blocks to the explorer', async () => {
  const latest = Number((await ok('get_block')).match(/^Block: (\d+)/)[1])
  for (let number = latest - 5; number > latest - 100; number--) {
    const [, hash, from] = (await ok('get_block', { block: String(number) })).match(/^(0x\w{64}) (0x\w{40}) -> /m) ?? []
    if (!hash) continue
    assert.match(await ok('get_transaction', { hash }), /Confirmations: \d+/)
    assert.match(await ok('get_address', { address: from }), /Balance: [\d.]+ ATV/)
    assert.match(await ok('get_address_history', { address: from }), /newest first:\n\d{4}-/)
    return
  }
  assert.fail('No transaction in the last 100 blocks.')
})

it('describes mining', async () => assert.match(await ok('get_mining_info', { blocks: 20 }), /Block reward: [\d.]+ ATV[^]*Estimated network hashrate: [\d.]+ [kMGTP]H\/s/))

it('searches tokens and events', async () => {
  const token = (await ok('get_token', { token: 'token' })).match(/^Token: (0x\w{40})/m)?.[1]
  assert.ok(token, 'The explorer lists no token.')
  await ok('get_events', { contract: token, limit: 5 })
  await ok('get_contract_source', { contract: token })
  assert.match(await ok('check_london', { address: token }), /Size once deployed: \d+ bytes/)
})

it('prepares a transfer without sending it', async () => {
  assert.match(await ok('prepare_transfer', { to: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', amount: '1' }), /^UNSIGNED TRANSACTION/)
})
