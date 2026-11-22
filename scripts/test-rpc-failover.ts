/**
 * Offline tests of the Arc RPC failover transport against local servers.
 *
 *   bun run test:rpc-failover
 *
 * Regression for a real incident: a fallback node answered `null` for a transaction receipt that the primary had, and
 * the app reported "transfer not found". A null lookup must never be believed from one endpoint alone.
 */

import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { createPublicClient, type Hash } from 'viem'

import { arcMainnet } from '../config/network'
import { createFailoverTransport } from '../src/services/rpc'

type Handler = (method: string) => { result?: unknown; error?: { code: number; message: string } }

function start(handler: Handler): Promise<{ url: string; calls: string[]; server: Server }> {
  const calls: string[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      const parsed = JSON.parse(body) as { id: number; method: string }
      calls.push(parsed.method)
      const answer = parsed.method === 'eth_chainId' ? { result: '0x13b2' } : handler(parsed.method)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, ...answer }))
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, server })))
}

const HASH = ('0x' + 'ab'.repeat(32)) as Hash
const RECEIPT = { transactionHash: HASH, blockHash: '0x' + 'cd'.repeat(32), blockNumber: '0x10', transactionIndex: '0x0', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), cumulativeGasUsed: '0x5208', gasUsed: '0x5208', contractAddress: null, logs: [], logsBloom: '0x' + '00'.repeat(256), status: '0x1', effectiveGasPrice: '0x1', type: '0x2' }
const clientFor = (urls: string[]) => createPublicClient({ chain: arcMainnet, transport: createFailoverTransport(urls, 5042) })
const run = async (name: string, fn: () => Promise<void>) => {
  await fn()
  console.log(`PASS  ${name}`)
}

const primaryHas = await start((method) => (method === 'eth_getTransactionReceipt' ? { result: RECEIPT } : { result: null }))
const behind = await start(() => ({ result: null }))
const limited = await start(() => ({ error: { code: -32005, message: 'rate limit exceeded' } }))

await run('a receipt is found when the primary (first endpoint) has it, even if a fallback is behind', async () => {
  const receipt = await clientFor([primaryHas.url, behind.url]).getTransactionReceipt({ hash: HASH })
  assert.equal(receipt.status, 'success')
})

await run('a receipt is found on the fallback when the primary is rate limited', async () => {
  const receipt = await clientFor([limited.url, primaryHas.url]).getTransactionReceipt({ hash: HASH })
  assert.equal(receipt.status, 'success')
})

await run('the primary saying null is a real "not found", even if a fallback is down or refuses (a real Base case)', async () => {
  await assert.rejects(clientFor([behind.url, limited.url]).getTransactionReceipt({ hash: HASH }), /could not be found|not be found/i)
})

await run('every endpoint saying null is a real "not found"', async () => {
  await assert.rejects(clientFor([behind.url, behind.url.replace('127.0.0.1', 'localhost')]).getTransactionReceipt({ hash: HASH }), /could not be found|not be found/i)
})

await run('a fallback saying null while the primary is rate limited is NOT reported as not found (the real Arc incident)', async () => {
  const error = await clientFor([limited.url, behind.url]).getTransactionReceipt({ hash: HASH }).then(() => null, (caught: unknown) => caught)
  assert.ok(error instanceof Error, 'an error is thrown')
  assert.ok(!/could not be found/i.test((error).message), `must not claim "not found": ${(error).message}`)
})

await run('other methods keep the first answer (no extra requests for normal calls)', async () => {
  const before = behind.calls.filter((method) => method === 'eth_blockNumber').length
  const second = await start(() => ({ result: '0x99' }))
  const block = await clientFor([second.url, behind.url]).getBlockNumber()
  assert.equal(block, 0x99n)
  assert.equal(behind.calls.filter((method) => method === 'eth_blockNumber').length, before)
  second.server.close()
})

await run('a wrong-chain endpoint is never used', async () => {
  const wrong = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      const parsed = JSON.parse(body) as { id: number; method: string }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: parsed.method === 'eth_chainId' ? '0x1' : RECEIPT }))
    })
  })
  await new Promise<void>((resolve) => wrong.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(wrong.address() as AddressInfo).port}`
  await assert.rejects(clientFor([url]).getTransactionReceipt({ hash: HASH }))
  wrong.close()
})

for (const item of [primaryHas, behind, limited]) item.server.close()
console.log('\nAll RPC failover tests passed.')
process.exit(0)
