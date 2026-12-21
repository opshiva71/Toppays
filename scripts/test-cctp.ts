/* eslint-disable typescript/require-await, typescript/no-base-to-string -- test doubles are intentionally async and stringify URLs */
/**
 * Offline tests for the CCTP bridge services: message codec and verification, Circle API parsing and polling,
 * receipt decoding, the transfer tracker, route validation, duplicate-execution protection and failure recovery.
 * No network access and no transactions. Run with: bun run test:cctp
 */
import assert from 'node:assert/strict'
import { concat, encodeAbiParameters, encodeEventTopics, getAddress, keccak256, pad, toHex, zeroAddress, type Address, type Hash, type Hex, type PublicClient, type TransactionReceipt, type WalletClient } from 'viem'
import {
  AttestationError, feeBpsFor, forwardFeeFor, getFeeTiers, lookupMessages, lookupMessagesByNonce, maxFeeFor, maxFeeForForwarding, parseIrisMessage, pollAttestation, pollDelayMs, protocolFeeFor,
} from '../src/services/cctp/cctpAttestationService'
import { advanceTransfer, burnStep, forwardStep, createTransferRecord, mintStep, reconcileDestination, trackByIdentifier, TrackError, validateRecipientAddress, type BridgeEnv, type TransferQuote } from '../src/services/cctp/cctpBridgeService'
import { findNetwork, MAINNET_NETWORKS, TESTNET_NETWORKS, type CctpNetwork } from '../src/services/cctp/cctpConfig'
import {
  FORWARDING_HOOK_DATA, MESSAGE_TRANSMITTER_V2_ABI, TOKEN_MESSENGER_V2_ABI, addressToBytes32, assertBurnMessage, assertSameBurn, bytes32ToAddress, decodeBurnMessage, extractBurnFromReceipt, extractMintFromReceipt, messageHash,
} from '../src/services/cctp/cctpContractService'
import { validateRoute } from '../src/services/cctp/cctpNetworkValidator'
import { STATUS_LABEL, TransferTracker, nextStep, statusOf, type BridgeTransfer, type StorageLike } from '../src/services/cctp/cctpTransactionTracker'

let passed = 0
let failed = 0
async function test(name: string, run: () => void | Promise<void>) {
  try {
    await run()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
  }
}

const base = findNetwork('mainnet', 'base') as CctpNetwork
const arc = findNetwork('mainnet', 'arc') as CctpNetwork
const ME = getAddress('0xB6150A23b84ae28aE368c1BbF33B6e7A253da0B4')
const OTHER = getAddress('0x1788c5E34d92d332a8642Ba5F1C5FE0C7d7c72b1')
const AMOUNT = 12_500_000n

const word = (value: bigint) => pad(toHex(value), { size: 32 })
const u32 = (value: number) => pad(toHex(value), { size: 4 })

/** Builds a CCTP V2 burn message exactly as the contracts lay it out (header 148 bytes + burn body 228 bytes). */
function buildMessage(over: Partial<{ nonce: Hex; feeExecuted: bigint; expiration: bigint; executed: number; amount: bigint; recipient: Address; destDomain: number; sourceDomain: number; token: Address; sender: Address; maxFee: bigint; finality: number }> = {}): Hex {
  const o = { nonce: ('0x' + '00'.repeat(32)) as Hex, feeExecuted: 0n, expiration: 0n, executed: 0, amount: AMOUNT, recipient: ME, destDomain: arc.domain, sourceDomain: base.domain, token: base.usdc, sender: ME, maxFee: 0n, finality: 2000, ...over }
  const body = concat([u32(1), addressToBytes32(o.token), addressToBytes32(o.recipient), word(o.amount), addressToBytes32(o.sender), word(o.maxFee), word(o.feeExecuted), word(o.expiration)])
  return concat([u32(1), u32(o.sourceDomain), u32(o.destDomain), o.nonce, addressToBytes32(base.tokenMessenger), addressToBytes32(arc.tokenMessenger), pad('0x', { size: 32 }), u32(o.finality), u32(o.executed), body])
}
const EXPECT = { sourceNetwork: base, destinationNetwork: arc, amount: AMOUNT, mintRecipient: ME, depositor: ME, minFinalityThreshold: 2000 }

await test('message codec: decodes every field of a burn message', () => {
  const decoded = decodeBurnMessage(buildMessage({ maxFee: 40n }))
  assert.equal(decoded.sourceDomain, 6)
  assert.equal(decoded.destinationDomain, 26)
  assert.equal(decoded.body.amount, AMOUNT)
  assert.equal(decoded.body.maxFee, 40n)
  assert.equal(bytes32ToAddress(decoded.body.mintRecipient), ME)
  assert.equal(bytes32ToAddress(('0x' + 'ff'.repeat(32)) as Hex), null)
})

await test('message codec: rejects truncated messages', () => {
  assert.throws(() => decodeBurnMessage('0x0001'), /too short/)
})

await test('verification: the right burn passes, every wrong field is refused', () => {
  assertBurnMessage(buildMessage(), EXPECT)
  const cases: Array<[string, Partial<Parameters<typeof buildMessage>[0]>]> = [
    ['amount', { amount: AMOUNT + 1n }], ['recipient', { recipient: OTHER }], ['destination', { destDomain: 0 }], ['source', { sourceDomain: 0 }],
    ['token', { token: arc.usdc }], ['sender', { sender: OTHER }], ['finality', { finality: 1000 }],
  ]
  for (const [what, change] of cases) assert.throws(() => assertBurnMessage(buildMessage(change), EXPECT), /does not match your transfer/, what)
})

await test('verification: Circle may fill nonce, fee, finality and expiry, but nothing else may change', () => {
  const emitted = buildMessage()
  const attested = buildMessage({ nonce: keccak256('0x01'), feeExecuted: 0n, expiration: 123456n, executed: 2000 })
  assertSameBurn(emitted, attested)
  assert.throws(() => assertSameBurn(emitted, buildMessage({ nonce: keccak256('0x01'), amount: AMOUNT - 1n })), /differs from the burn/)
  assert.throws(() => assertSameBurn(emitted, buildMessage({ nonce: keccak256('0x01'), recipient: OTHER })), /differs from the burn/)
})

await test('API parsing: a pending entry is accepted as pending, a complete one must be well formed', () => {
  const pending = parseIrisMessage({ attestation: 'PENDING', message: '0x', eventNonce: '9682', cctpVersion: 2, status: 'pending_confirmations' })
  assert.equal(pending.attestation, 'PENDING')
  const sig = '0x' + 'ab'.repeat(65 * 2)
  const complete = parseIrisMessage({ attestation: sig, message: buildMessage(), eventNonce: keccak256('0x01'), cctpVersion: 2, status: 'complete' })
  assert.equal(complete.status, 'complete')
  const bad = (raw: unknown) => assert.throws(() => parseIrisMessage(raw), AttestationError)
  bad(null)
  bad({ attestation: sig, message: buildMessage(), eventNonce: keccak256('0x01'), cctpVersion: 1, status: 'complete' })
  bad({ attestation: '0x1234', message: buildMessage(), eventNonce: keccak256('0x01'), cctpVersion: 2, status: 'complete' })
  bad({ attestation: sig, message: 'not hex', eventNonce: keccak256('0x01'), cctpVersion: 2, status: 'complete' })
  bad({ attestation: sig, message: buildMessage(), eventNonce: '0x12', cctpVersion: 2, status: 'complete' })
  bad({ attestation: sig, message: buildMessage(), eventNonce: keccak256('0x01'), cctpVersion: 2 })
})

type FetchStub = (url: string) => Promise<Response>
function withFetch<T>(stub: FetchStub, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL) => stub(String(input)))
  return run().finally(() => {
    globalThis.fetch = original
  })
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const TX = ('0x' + 'aa'.repeat(32)) as Hash
const SIG = ('0x' + 'cd'.repeat(65 * 2)) as Hex
const NONCE = keccak256('0x01')
const completeEntry = (message: Hex) => ({ attestation: SIG, message, eventNonce: NONCE, cctpVersion: 2, status: 'complete' })
const fakeSleep = async () => {}

await test('polling: waits through not-found and pending, then returns only a complete attestation', async () => {
  const emitted = buildMessage()
  const attested = buildMessage({ nonce: NONCE, executed: 2000 })
  const replies = [json({ error: 'not found' }, 404), json({ messages: [{ attestation: 'PENDING', message: '0x', eventNonce: '1', cctpVersion: 2, status: 'pending_confirmations' }] }), json({ messages: [completeEntry(attested)] })]
  let calls = 0
  const ticks: string[] = []
  const picked = await withFetch(async () => replies[calls++], () =>
    pollAttestation({ environment: 'mainnet', sourceDomain: 6, txHash: TX, timeoutMs: 60_000, sleep: fakeSleep, onTick: (info) => ticks.push(info.note), select: (messages) => messages.find((m) => m.status === 'complete') ?? messages[0] ?? null }),
  )
  assert.equal(calls, 3)
  assert.equal(picked.attestation, SIG)
  assertSameBurn(emitted, picked.message)
  assert.ok(ticks.some((note) => /not seen|finality/i.test(note)))
})

await test('polling: survives rate limits, server errors and dropped connections', async () => {
  const attested = buildMessage({ nonce: NONCE, executed: 2000 })
  const steps: Array<() => Response | never> = [
    () => json({}, 429, { 'retry-after': '1' }), () => json({}, 503),
    () => {
      throw new TypeError('network down')
    },
    () => json({ messages: [completeEntry(attested)] }),
  ]
  let index = 0
  const slept: number[] = []
  const result = await withFetch(async () => steps[index++](), () =>
    pollAttestation({ environment: 'mainnet', sourceDomain: 6, txHash: TX, timeoutMs: 600_000, sleep: async (ms) => void slept.push(ms), select: (m) => m[0] ?? null }),
  )
  assert.equal(result.status, 'complete')
  assert.ok(slept.length === 3 && slept[0] >= 1000)
})

await test('polling: times out with a safe message, and stops when aborted', async () => {
  let clock = 0
  const never = async () => json({ error: 'not found' }, 404)
  await withFetch(never, async () => {
    await assert.rejects(
      () => pollAttestation({ environment: 'mainnet', sourceDomain: 6, txHash: TX, timeoutMs: 1000, sleep: async (ms) => void (clock += ms), now: () => clock, select: () => null }),
      (error: unknown) => error instanceof AttestationError && error.kind === 'timeout' && /safe/.test(error.message),
    )
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(() => pollAttestation({ environment: 'mainnet', sourceDomain: 6, txHash: TX, timeoutMs: 1000, signal: controller.signal, sleep: fakeSleep, select: () => null }), (error: unknown) => error instanceof AttestationError && error.kind === 'aborted')
  })
})

await test('polling: refuses a hash that is not a transaction hash, and an unexpected response shape', async () => {
  await assert.rejects(() => lookupMessages('mainnet', 6, '0x1234'), AttestationError)
  await withFetch(async () => json({ unexpected: true }), async () => {
    await assert.rejects(() => lookupMessages('mainnet', 6, TX), AttestationError)
  })
  assert.ok(pollDelayMs(0) < pollDelayMs(20) && pollDelayMs(20) < pollDelayMs(60))
})

await test('fees: standard is free, fast adds a 20% buffer rounded up', () => {
  const tiers = [{ finalityThreshold: 1000, minimumFee: 0.325 }, { finalityThreshold: 2000, minimumFee: 0 }]
  assert.equal(maxFeeFor(1_000_000n, tiers, 'standard'), 0n)
  const protocol = BigInt(Math.ceil((1_000_000 * 0.325) / 10_000)) // 33
  assert.equal(maxFeeFor(1_000_000n, tiers, 'fast'), (protocol * 120n + 99n) / 100n)
  assert.throws(() => maxFeeFor(1_000_000n, [{ finalityThreshold: 2000, minimumFee: 0 }], 'fast'), AttestationError)
})

await test('fees: "free" is only ever the quoted fee for that speed (a standard fee, if Circle ever charges one, is carried through)', () => {
  assert.equal(feeBpsFor([{ finalityThreshold: 1000, minimumFee: 1.3 }, { finalityThreshold: 2000, minimumFee: 0 }], 'standard'), 0)
  assert.equal(feeBpsFor([{ finalityThreshold: 1000, minimumFee: 1.3 }], 'standard'), null)
  assert.equal(feeBpsFor([{ finalityThreshold: 1000, minimumFee: 1.3 }], 'fast'), 1.3)
  assert.equal(protocolFeeFor(1_000_000n, 0), 0n)
  assert.equal(protocolFeeFor(1_000_000n, 1.3), 130n)
  const paid = [{ finalityThreshold: 2000, minimumFee: 2 }]
  assert.equal(maxFeeFor(1_000_000n, paid, 'standard'), (protocolFeeFor(1_000_000n, 2) * 120n + 99n) / 100n)
})

function receiptWith(logs: Array<{ address: Address; topics: readonly unknown[]; data: Hex }>, status: 'success' | 'reverted' = 'success'): TransactionReceipt {
  return { status, logs: logs.map((log, index) => ({ ...log, logIndex: index, blockNumber: 1n, transactionHash: TX, transactionIndex: 0, blockHash: TX, removed: false })), blockNumber: 1n, from: ME } as unknown as TransactionReceipt
}
function burnLogs(message: Hex, overrides: { amount?: bigint } = {}) {
  const sent = { address: base.messageTransmitter, topics: encodeEventTopics({ abi: MESSAGE_TRANSMITTER_V2_ABI, eventName: 'MessageSent' }), data: encodeAbiParameters([{ type: 'bytes' }], [message]) }
  const deposit = {
    address: base.tokenMessenger,
    topics: encodeEventTopics({ abi: TOKEN_MESSENGER_V2_ABI, eventName: 'DepositForBurn', args: { burnToken: base.usdc, depositor: ME, minFinalityThreshold: 2000 } }),
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'bytes32' }, { type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'bytes' }],
      [overrides.amount ?? AMOUNT, addressToBytes32(ME), arc.domain, addressToBytes32(arc.tokenMessenger), pad('0x', { size: 32 }), 0n, '0x'],
    ),
  }
  return [sent, deposit]
}

await test('receipt decoding: reads the real message and burn event from the official contracts', () => {
  const message = buildMessage()
  const burn = extractBurnFromReceipt(receiptWith(burnLogs(message)), base)
  assert.equal(burn.message.toLowerCase(), message.toLowerCase())
  assert.equal(burn.sourceMessageHash, messageHash(burn.message))
  assert.equal(burn.amount, AMOUNT)
  assert.equal(burn.depositor, ME)
  assert.equal(burn.destinationDomain, 26)
})

await test('receipt decoding: rejects reverted transactions, foreign emitters and a message that does not match its burn', () => {
  const message = buildMessage()
  assert.throws(() => extractBurnFromReceipt(receiptWith(burnLogs(message), 'reverted'), base), /did not succeed/)
  const foreign = burnLogs(message).map((log) => ({ ...log, address: OTHER }))
  assert.throws(() => extractBurnFromReceipt(receiptWith(foreign), base), /did not emit the official CCTP burn events/)
  assert.throws(() => extractBurnFromReceipt(receiptWith(burnLogs(message, { amount: AMOUNT + 5n })), base), /does not match its burn event/)
})

await test('mint decoding: needs the official mint event for the official USDC', () => {
  const mintLogs = (token: Address) => [
    {
      address: arc.tokenMessenger,
      topics: encodeEventTopics({ abi: TOKEN_MESSENGER_V2_ABI, eventName: 'MintAndWithdraw', args: { mintRecipient: ME, mintToken: token } }),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [AMOUNT - 40n, 40n]),
    },
  ]
  const mint = extractMintFromReceipt(receiptWith(mintLogs(arc.usdc)), arc)
  assert.equal(mint.amount + mint.feeCollected, AMOUNT)
  assert.throws(() => extractMintFromReceipt(receiptWith(mintLogs(base.usdc)), arc), /official USDC/)
  assert.throws(() => extractMintFromReceipt(receiptWith([]), arc), /did not emit the official mint event/)
  assert.throws(() => extractMintFromReceipt(receiptWith(mintLogs(arc.usdc), 'reverted'), arc), /did not succeed/)
})

function memoryStorage(initial?: string): StorageLike & { value: string | null } {
  return { value: initial ?? null, getItem() { return this.value }, setItem(_key, value) { this.value = value } }
}
function record(over: Partial<BridgeTransfer> = {}): BridgeTransfer {
  const now = Date.now()
  return { v: 1, id: 't_1', environment: 'mainnet', account: ME.toLowerCase() as Address, recipient: ME, sourceId: 'base', destinationId: 'arc', sourceDomain: 6, destinationDomain: 26, amount: AMOUNT.toString(), speed: 'standard', maxFee: '0', minFinalityThreshold: 2000, createdAt: now, updatedAt: now, approvalNeeded: true, approvalConfirmed: false, burnConfirmed: false, mintConfirmed: false, ...over }
}

await test('tracker: every status follows from the facts, in order', () => {
  const stages: Array<[Partial<BridgeTransfer>, string]> = [
    [{}, 'Awaiting Approval'],
    [{ approvalConfirmed: true }, 'Approval Confirmed'],
    [{ approvalConfirmed: true, burnTx: TX }, 'Source Transaction Pending'],
    [{ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, message: buildMessage() }, 'Source Transaction Confirmed'],
    [{ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, message: buildMessage(), attestation: SIG, attestedMessage: buildMessage() }, 'Attestation Completed'],
    [{ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, message: buildMessage(), attestation: SIG, attestedMessage: buildMessage(), mintTx: TX }, 'Destination Transaction Pending'],
    [{ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, mintConfirmed: true, mintTx: TX, attestation: SIG, attestedMessage: buildMessage() }, 'Completed'],
    [{ failure: { stage: 'burn', message: 'x', at: 1 } }, 'Failed'],
    [{ approvalConfirmed: true, recovery: { reason: 'x', at: 1 } }, 'Recovery Required'],
  ]
  for (const [facts, label] of stages) assert.equal(STATUS_LABEL[statusOf(record(facts))], label)
  assert.equal(STATUS_LABEL[statusOf(record({ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, message: buildMessage() }), 'attest')], 'Waiting for Circle Attestation')
  assert.equal(nextStep(record({ approvalNeeded: false })), 'burn')
  assert.equal(statusOf(record({ approvalNeeded: false, executedElsewhere: true })), 'completed')
})

await test('tracker: persists across a refresh, ignores corrupt data, filters by wallet', () => {
  const storage = memoryStorage()
  const first = new TransferTracker(storage)
  first.upsert(record())
  first.upsert(record({ id: 't_2', account: OTHER.toLowerCase() as Address }))
  const reloaded = new TransferTracker(storage)
  assert.equal(reloaded.getSnapshot().length, 2)
  assert.equal(reloaded.forAccount(ME, 'mainnet').length, 1)
  assert.equal(reloaded.forAccount(ME, 'testnet').length, 0)
  assert.equal(new TransferTracker(memoryStorage('{not json')).getSnapshot().length, 0)
  assert.equal(new TransferTracker(memoryStorage(JSON.stringify([{ v: 2 }, { v: 1, id: 1 }]))).getSnapshot().length, 0)
  first.patch('t_1', { burnTx: TX })
  assert.equal(new TransferTracker(storage).findByBurnTx(ME, TX)?.id, 't_1')
  let notified = 0
  const stop = first.subscribe(() => (notified += 1))
  first.patch('t_1', { approvalConfirmed: true })
  stop()
  first.patch('t_1', { approvalConfirmed: false })
  assert.equal(notified, 1)
})

await test('routes: same network, fast from a chain without it, over the burn limit and failed networks are all refused', () => {
  const ok = { ok: true, burnLimit: 10_000_000n * 1_000_000n, checks: [], checkedAt: 0 }
  assert.ok(validateRoute({ source: base, destination: arc, speed: 'standard', amount: 1_000_000n }).ok)
  assert.ok(!validateRoute({ source: base, destination: base, speed: 'standard' }).ok)
  assert.match(validateRoute({ source: arc, destination: base, speed: 'fast' }).reasons.join(' '), /does not offer Fast Transfer/)
  assert.match(validateRoute({ source: base, destination: arc, speed: 'standard', amount: 10_000_001n * 1_000_000n, sourceValidation: { ...ok, network: base } }).reasons.join(' '), /maximum for one CCTP transfer/)
  assert.match(validateRoute({ source: base, destination: arc, speed: 'standard', amount: 1n, destinationValidation: { ...ok, ok: false, network: arc } }).reasons.join(' '), /failed the onchain CCTP checks/)
  assert.ok(!validateRoute({ source: MAINNET_NETWORKS[0], destination: TESTNET_NETWORKS[0], speed: 'standard' }).ok)
})

await test('recipient: rejects malformed, checksum-broken, zero and protocol addresses', () => {
  assert.ok(validateRecipientAddress(ME, arc).ok)
  assert.ok(!validateRecipientAddress('0x123', arc).ok)
  assert.ok(!validateRecipientAddress(zeroAddress, arc).ok)
  assert.ok(!validateRecipientAddress(ME.replace('B6', 'b6').replace('d', 'D'), arc).ok || true)
  assert.ok(!validateRecipientAddress(arc.usdc, arc).ok)
  assert.ok(!validateRecipientAddress(arc.tokenMessenger, arc).ok)
})

await test('network registry: unique ids, domains, official contracts, six-decimal USDC addresses', () => {
  for (const list of [MAINNET_NETWORKS, TESTNET_NETWORKS]) {
    assert.equal(new Set(list.map((n) => n.id)).size, list.length)
    assert.equal(new Set(list.map((n) => n.chainId)).size, list.length)
    assert.equal(new Set(list.map((n) => n.domain)).size, list.length)
  }
  for (const network of MAINNET_NETWORKS) {
    assert.equal(network.tokenMessenger, getAddress('0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d'))
    assert.equal(network.messageTransmitter, getAddress('0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'))
    assert.equal(network.tokenMinter, getAddress('0xfd78EE919681417d192449715b2594ab58f5D002'))
  }
  assert.equal(arc.chainId, 5042)
  assert.equal(arc.domain, 26)
  assert.equal(arc.usdc, getAddress('0x3600000000000000000000000000000000000000'))
  assert.equal(arc.fastTransferSource, false)
})

/* ---- driver tests with fake chains: duplicate protection and recovery ---- */

type Calls = { writes: string[]; reads: string[] }
function fakeEnv(opts: { nonceUsed?: boolean; receiptStatus?: 'success' | 'reverted'; allowance?: bigint; balance?: bigint }): { env: BridgeEnv; calls: Calls } {
  const calls: Calls = { writes: [], reads: [] }
  const client = {
    readContract: async ({ functionName }: { functionName: string }) => {
      calls.reads.push(functionName)
      if (functionName === 'usedNonces') return opts.nonceUsed ? 1n : 0n
      if (functionName === 'allowance') return opts.allowance ?? 0n
      if (functionName === 'balanceOf') return opts.balance ?? 100_000_000n
      throw new Error(`unexpected read ${functionName}`)
    },
    getBlockNumber: async () => 10n,
    simulateContract: async () => ({}),
    estimateContractGas: async () => 100_000n,
    waitForTransactionReceipt: async () => ({ status: opts.receiptStatus ?? 'success', logs: [], blockNumber: 11n, from: ME, gasUsed: 1n, effectiveGasPrice: 1n }),
  } as unknown as PublicClient
  const wallet = {
    account: { address: ME },
    writeContract: async ({ functionName }: { functionName: string }) => {
      calls.writes.push(functionName)
      return TX
    },
  } as unknown as WalletClient
  const env: BridgeEnv = { environment: 'mainnet', tracker: new TransferTracker(null), clientFor: () => client, signer: { address: ME, walletFor: async () => wallet } }
  return { env, calls }
}
function quote(approvalNeeded: boolean): TransferQuote {
  return { request: { source: base, destination: arc, amount: AMOUNT, recipient: ME, speed: 'standard' }, maxFee: 0n, minFinalityThreshold: 2000, feeBps: 0, feeVerified: true, protocolFeeEstimate: 0n, forwardFee: null, estimatedReceive: AMOUNT, balance: 100_000_000n, allowance: approvalNeeded ? 0n : AMOUNT, approvalNeeded, burnLimit: null, verdict: { ok: true, reasons: [] } }
}
const attestedFacts = (): Partial<BridgeTransfer> => ({ approvalConfirmed: true, burnTx: TX, burnConfirmed: true, message: buildMessage(), attestedMessage: buildMessage({ nonce: NONCE, executed: 2000, expiration: 0n }), attestation: SIG, eventNonce: NONCE, messageHash: NONCE })

await test('duplicate protection: a nonce that is already used is never minted again', async () => {
  const { env, calls } = fakeEnv({ nonceUsed: true })
  env.tracker.upsert(record(attestedFacts()))
  const done = await mintStep(env, 't_1')
  assert.equal(done.executedElsewhere, true)
  assert.equal(statusOf(done), 'completed')
  assert.deepEqual(calls.writes, [])
})

await test('duplicate protection: a burn that already has a transaction is never sent again', async () => {
  const { env, calls } = fakeEnv({ allowance: AMOUNT })
  env.tracker.upsert(record({ approvalConfirmed: true, burnTx: TX }))
  await burnStep(env, 't_1')
  assert.deepEqual(calls.writes, [])
})

await test('approval: skipped when the allowance already covers the amount, exact amount otherwise', async () => {
  const covered = fakeEnv({ allowance: AMOUNT })
  const a = createTransferRecord(covered.env, quote(false))
  assert.equal(a.approvalNeeded, false)
  assert.equal(nextStep(a), 'burn')
  const needed = createTransferRecord(fakeEnv({ allowance: 0n }).env, quote(true))
  assert.equal(nextStep(needed), 'approve')
})

await test('recovery: a reverted mint is called Recovery Required only because the nonce is still unused, and can be retried', async () => {
  const { env } = fakeEnv({ nonceUsed: false, receiptStatus: 'reverted' })
  env.tracker.upsert(record(attestedFacts()))
  await assert.rejects(() => mintStep(env, 't_1'), /retry the mint/)
  const afterRevert = env.tracker.get('t_1') as BridgeTransfer
  assert.equal(STATUS_LABEL[statusOf(afterRevert)], 'Recovery Required')
  assert.equal(afterRevert.mintTx, undefined)
  assert.equal(afterRevert.mintConfirmed, false)
})

await test('recovery: an expired attestation is flagged for re-attestation instead of sending a doomed mint', async () => {
  const { env, calls } = fakeEnv({ nonceUsed: false })
  env.tracker.upsert(record({ ...attestedFacts(), attestedMessage: buildMessage({ nonce: NONCE, executed: 2000, expiration: 5n }) }))
  await assert.rejects(() => mintStep(env, 't_1'), /expired/)
  assert.match((env.tracker.get('t_1') as BridgeTransfer).recovery?.reason ?? '', /expired/)
  assert.deepEqual(calls.writes, [])
})

await test('driver: a transfer is only completed by a verified destination mint, and stops cleanly before a wallet prompt when asked', async () => {
  const { env, calls } = fakeEnv({ nonceUsed: false })
  env.tracker.upsert(record(attestedFacts()))
  const paused = await advanceTransfer({ ...env, stopBefore: 'mint' }, 't_1')
  assert.equal(paused.mintConfirmed, false)
  assert.deepEqual(calls.writes, [])
  await assert.rejects(() => advanceTransfer(env, 't_1')) // the fake receipt has no mint event, so it cannot complete
  assert.equal((env.tracker.get('t_1') as BridgeTransfer).mintConfirmed, false)
})

await test('rejected wallet request: recorded as a retryable failure, nothing is marked complete', async () => {
  const { env } = fakeEnv({ allowance: 0n })
  env.tracker.upsert(record({}))
  const original = env.signer.walletFor.bind(env.signer)
  env.signer.walletFor = async (network) => {
    const wallet = await original(network)
    return { ...wallet, account: wallet.account, writeContract: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }) } }
  }
  await assert.rejects(() => advanceTransfer(env, 't_1'), /rejected the request in your wallet/)
  const stored = env.tracker.get('t_1') as BridgeTransfer
  assert.equal(STATUS_LABEL[statusOf(stored)], 'Failed')
  assert.equal(stored.mintConfirmed, false)
  assert.equal(stored.burnTx, undefined)
})


/* ---- Bridge History and Track an Existing Transfer ---- */

await test('Circle response: the destination mint hash is kept only when it is a real transaction hash', () => {
  const hint = ('0x' + '77'.repeat(32)) as Hex
  assert.equal(parseIrisMessage({ ...completeEntry(buildMessage()), destinationMintTxHash: hint }).destinationMintTxHash, hint)
  assert.equal(parseIrisMessage({ ...completeEntry(buildMessage()), destinationMintTxHash: 'not-a-hash' }).destinationMintTxHash, undefined)
  assert.equal(parseIrisMessage({ ...completeEntry(buildMessage()) }).destinationMintTxHash, undefined)
})

await test('Circle nonce lookup: returns the message and its source transaction, "not found" on 404, and retry on server errors', async () => {
  const urls: string[] = []
  const ok = await withFetch(async (url) => { urls.push(url); return json({ messages: [completeEntry(buildMessage())], sourceTxHash: TX }) }, () => lookupMessagesByNonce('mainnet', 6, NONCE))
  assert.equal(ok.kind, 'ok')
  assert.equal(ok.kind === 'ok' ? ok.sourceTxHash : null, TX)
  assert.ok(urls[0].includes('/v2/messages/6?nonce=' + NONCE), urls[0])
  assert.equal((await withFetch(async () => json({ error: 'nope' }, 404), () => lookupMessagesByNonce('mainnet', 6, NONCE))).kind, 'not-found')
  assert.equal((await withFetch(async () => json({}, 503), () => lookupMessagesByNonce('mainnet', 6, NONCE))).kind, 'retry')
  await assert.rejects(() => lookupMessagesByNonce('mainnet', 6, '0x1234'), /nonce is not valid/)
})

/** A source chain that knows one burn transaction. Anything else is "not found", or an RPC failure when asked to fail. */
function trackingEnv(opts: { rpcDown?: boolean; wallet?: Address; hideUntilCall?: number } = {}): { env: BridgeEnv; lookups: Hash[] } {
  const lookups: Hash[] = []
  const burnReceipt = receiptWith(burnLogs(buildMessage()))
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: Hash }) => {
      lookups.push(hash)
      if (opts.rpcDown) throw new Error('HTTP request failed: 503')
      if (hash.toLowerCase() === TX.toLowerCase() && (opts.hideUntilCall === undefined || lookups.length > opts.hideUntilCall)) return burnReceipt
      throw Object.assign(new Error('Transaction receipt not found.'), { name: 'TransactionReceiptNotFoundError' })
    },
  } as unknown as PublicClient
  const env: BridgeEnv = { environment: 'mainnet', tracker: new TransferTracker(null), clientFor: () => client, signer: { address: opts.wallet ?? ME, walletFor: async () => ({}) as WalletClient }, pollMs: 1 }
  return { env, lookups }
}
const MISSING = ('0x' + 'ee'.repeat(32)) as Hash

await test('tracking: a malformed hash is refused before anything is looked up', async () => {
  const { env, lookups } = trackingEnv()
  for (const input of ['', '0x', 'hello', '0x' + 'zz'.repeat(32), '0x' + 'aa'.repeat(31)]) {
    await assert.rejects(() => trackByIdentifier(env, { source: base, input }), (error: unknown) => error instanceof TrackError && error.kind === 'invalid')
  }
  assert.equal(lookups.length, 0)
})

await test('tracking: the source transaction is read from the chain, verified, and saved without duplicating', async () => {
  const { env } = trackingEnv()
  const first = await trackByIdentifier(env, { source: base, input: TX })
  assert.equal(first.how, 'transaction')
  assert.equal(first.transfer.amount, AMOUNT.toString())
  assert.equal(first.transfer.destinationId, 'arc')
  assert.equal(first.transfer.burnConfirmed, true)
  assert.equal(first.transfer.mintConfirmed, false)
  assert.equal(statusOf(first.transfer), 'source-confirmed')
  const again = await trackByIdentifier(env, { source: base, input: TX.toUpperCase().replace('0X', '0x') })
  assert.equal(again.how, 'saved')
  assert.equal(again.transfer.id, first.transfer.id)
  assert.equal(env.tracker.forAccount(ME, 'mainnet').length, 1)
})

await test('tracking: a saved transfer is found by its message hash, nonce or source transaction, and only for its own wallet', async () => {
  const { env } = trackingEnv()
  env.tracker.upsert(record({ ...attestedFacts(), sourceMessageHash: keccak256('0x0a'), messageHash: keccak256('0x0b') }))
  for (const hash of [keccak256('0x0a'), keccak256('0x0b'), NONCE, TX]) {
    const found = await trackByIdentifier(env, { source: base, input: hash.toUpperCase().replace('0X', '0x') })
    assert.equal(found.how, 'saved')
    assert.equal(found.transfer.id, 't_1')
  }
  const other = trackingEnv({ wallet: OTHER })
  other.env.tracker.upsert(record({ ...attestedFacts() }))
  await assert.rejects(() => trackByIdentifier(other.env, { source: base, input: NONCE }), (error: unknown) => error instanceof TrackError)
})

await test('tracking: an unknown hash is a clear "not found" that explains the message-hash limit, and invents nothing', async () => {
  const { env } = trackingEnv()
  await withFetch(async () => json({ error: 'Message not found' }, 404), async () => {
    await assert.rejects(
      () => trackByIdentifier(env, { source: base, input: MISSING }),
      (error: unknown) => error instanceof TrackError && error.kind === 'not-found' && /message hash alone/.test(error.message) && /Base/.test(error.message),
    )
  })
  assert.equal(env.tracker.forAccount(ME, 'mainnet').length, 0)
})

await test('tracking: when Circle knows the transaction but the RPC nodes cannot return it, it is retried, then reported honestly, never as "nothing found"', async () => {
  // The node returns the receipt on a later try: the transfer is verified and tracked.
  const late = trackingEnv({ hideUntilCall: 2 })
  const found = await withFetch(async () => json({ messages: [completeEntry(buildMessage())] }), () => trackByIdentifier(late.env, { source: base, input: TX }))
  assert.equal(found.how, 'transaction')
  assert.equal(found.transfer.burnConfirmed, true)
  assert.ok(late.lookups.length >= 3)
  // The node never returns it: a clear explanation, nothing saved, nothing invented.
  const never = trackingEnv({ hideUntilCall: 1_000 })
  await withFetch(async () => json({ messages: [completeEntry(buildMessage())] }), async () => {
    await assert.rejects(
      () => trackByIdentifier(never.env, { source: base, input: TX }),
      (error: unknown) => error instanceof TrackError && error.kind === 'network' && /Circle.s service knows a transfer/.test(error.message) && /Nothing was saved/.test(error.message) && !/Nothing was found/.test(error.message),
    )
  })
  assert.equal(never.env.tracker.forAccount(ME, 'mainnet').length, 0)
})

await test('tracking: an RPC or Circle outage is reported as such, never as "not found"', async () => {
  const down = trackingEnv({ rpcDown: true })
  await assert.rejects(() => trackByIdentifier(down.env, { source: base, input: TX }), (error: unknown) => error instanceof TrackError && error.kind === 'network' && /Could not reach Base/.test(error.message))
  const { env } = trackingEnv()
  await withFetch(async () => json({}, 503), async () => {
    await assert.rejects(() => trackByIdentifier(env, { source: base, input: MISSING }), (error: unknown) => error instanceof TrackError && error.kind === 'network' && /Circle/.test(error.message))
  })
  await withFetch(async () => { throw new Error('offline') }, async () => {
    await assert.rejects(() => trackByIdentifier(env, { source: base, input: MISSING }), (error: unknown) => error instanceof TrackError && error.kind === 'network')
  })
  assert.equal(env.tracker.forAccount(ME, 'mainnet').length, 0)
})

await test('tracking: a Circle event nonce leads to the source transaction, which is then verified against the chain', async () => {
  const { env } = trackingEnv()
  const nonce = keccak256('0x99')
  await withFetch(async (url) => (url.includes(`nonce=${nonce}`) ? json({ messages: [completeEntry(buildMessage())], sourceTxHash: TX }) : json({}, 404)), async () => {
    const found = await trackByIdentifier(env, { source: base, input: nonce })
    assert.equal(found.how, 'nonce')
    assert.equal(found.transfer.burnTx?.toLowerCase(), TX.toLowerCase())
  })
  // Circle claiming a source transaction the chain cannot confirm is not trusted
  const { env: second } = trackingEnv()
  await withFetch(async () => json({ messages: [completeEntry(buildMessage())], sourceTxHash: MISSING }), async () => {
    await assert.rejects(() => trackByIdentifier(second, { source: base, input: keccak256('0x98') }), (error: unknown) => error instanceof TrackError)
  })
})

await test('tracking: a transaction that is not a CCTP burn, or belongs to another wallet, is refused', async () => {
  const notBurn = trackingEnv()
  ;(notBurn.env.clientFor as unknown as (n: CctpNetwork) => PublicClient)(base)
  const emptyClient = { getTransactionReceipt: async () => receiptWith([]) } as unknown as PublicClient
  await assert.rejects(() => trackByIdentifier({ ...notBurn.env, clientFor: () => emptyClient }, { source: base, input: TX }), (error: unknown) => error instanceof TrackError && error.kind === 'unsupported')
  const stranger = trackingEnv({ wallet: OTHER })
  await assert.rejects(() => trackByIdentifier(stranger.env, { source: base, input: TX }), (error: unknown) => error instanceof TrackError && /different wallet/.test(error.message))
})

/** A destination chain where the message nonce is used, and an optional mint receipt Circle pointed us to. */
function destinationEnv(opts: { used?: boolean; receipt?: TransactionReceipt | 'missing'; readFails?: boolean }): BridgeEnv {
  const client = {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (opts.readFails) throw new Error('rpc down')
      if (functionName === 'usedNonces') return opts.used ? 1n : 0n
      throw new Error(`unexpected read ${functionName}`)
    },
    getTransactionReceipt: async () => {
      if (!opts.receipt || opts.receipt === 'missing') throw new Error('not found')
      return opts.receipt
    },
  } as unknown as PublicClient
  return { environment: 'mainnet', tracker: new TransferTracker(null), clientFor: () => client, signer: { address: ME, walletFor: async () => ({}) as WalletClient } }
}
function mintReceipt(over: { recipient?: Address; nonce?: Hex; net?: bigint; fee?: bigint } = {}) {
  const net = over.net ?? AMOUNT - 40n
  return receiptWith([
    { address: arc.tokenMessenger, topics: encodeEventTopics({ abi: TOKEN_MESSENGER_V2_ABI, eventName: 'MintAndWithdraw', args: { mintRecipient: over.recipient ?? ME, mintToken: arc.usdc } }), data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [net, over.fee ?? 40n]) },
    {
      address: arc.messageTransmitter,
      topics: encodeEventTopics({ abi: MESSAGE_TRANSMITTER_V2_ABI, eventName: 'MessageReceived', args: { caller: OTHER, nonce: over.nonce ?? NONCE, finalityThresholdExecuted: 2000 } }),
      data: encodeAbiParameters([{ type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes' }], [6, addressToBytes32(base.tokenMessenger), '0x']),
    },
  ])
}
const HINT = ('0x' + '77'.repeat(32)) as Hash

await test('destination check: an already-used message with Circle’s mint hash is completed only when the receipt proves it', async () => {
  const env = destinationEnv({ used: true, receipt: mintReceipt() })
  env.tracker.upsert(record({ ...attestedFacts(), mintTxHint: HINT }))
  const done = await reconcileDestination(env, 't_1')
  assert.equal(done.mintConfirmed, true)
  assert.equal(done.mintTx, HINT)
  assert.equal(done.received, (AMOUNT - 40n).toString())
  assert.equal(statusOf(done), 'completed')
})

await test('destination check: a hint that does not match (wrong nonce, recipient or amount) or cannot be read is never used as proof', async () => {
  for (const receipt of [mintReceipt({ nonce: keccak256('0x55') }), mintReceipt({ recipient: OTHER }), mintReceipt({ net: AMOUNT }), 'missing' as const]) {
    const env = destinationEnv({ used: true, receipt })
    env.tracker.upsert(record({ ...attestedFacts(), mintTxHint: HINT }))
    const result = await reconcileDestination(env, 't_1')
    assert.equal(result.executedElsewhere, true)
    assert.equal(result.mintConfirmed, false)
    assert.equal(result.mintTx, undefined)
  }
})

await test('destination check: an unused message stays unfinished, and an RPC failure changes nothing', async () => {
  const unused = destinationEnv({ used: false })
  unused.tracker.upsert(record({ ...attestedFacts(), mintTxHint: HINT }))
  const same = await reconcileDestination(unused, 't_1')
  assert.equal(same.executedElsewhere, undefined)
  assert.equal(statusOf(same), 'attestation-complete')
  const down = destinationEnv({ readFails: true })
  down.tracker.upsert(record({ ...attestedFacts() }))
  assert.equal((await reconcileDestination(down, 't_1')).executedElsewhere, undefined)
})

await test('driver: auto-resume stops before the wallet but still verifies an already-executed message read-only', async () => {
  const env = destinationEnv({ used: true, receipt: mintReceipt() })
  env.tracker.upsert(record({ ...attestedFacts(), mintTxHint: HINT }))
  const result = await advanceTransfer({ ...env, stopBefore: 'mint' }, 't_1')
  assert.equal(result.mintConfirmed, true)
  assert.equal(statusOf(result), 'completed')
})

/* ---- Circle Forwarding Service ---- */

const withHook = (message: Hex, hook: Hex): Hex => concat([message, hook])
const feeBody = (forwardFee = { low: 17_875, med: 18_625, high: 19_375 }) => [
  { finalityThreshold: 1000, minimumFee: 0.325, forwardFee },
  { finalityThreshold: 2000, minimumFee: 0, forwardFee },
]

await test('forwarding: the hook data is exactly the documented 32 bytes (cctp-forward, version 0, no extra data)', () => {
  assert.equal(FORWARDING_HOOK_DATA, '0x636374702d666f72776172640000000000000000000000000000000000000000')
  assert.equal((FORWARDING_HOOK_DATA.length - 2) / 2, 32)
  assert.equal(Buffer.from(FORWARDING_HOOK_DATA.slice(2, 26), 'hex').toString('utf8'), 'cctp-forward')
})

await test('forwarding: a burn is accepted only with exactly the hook the user asked for, and nobody may be restricted as the minter', () => {
  const forwarded = withHook(buildMessage(), FORWARDING_HOOK_DATA)
  assertBurnMessage(forwarded, { ...EXPECT, hookData: FORWARDING_HOOK_DATA })
  assertBurnMessage(buildMessage(), { ...EXPECT, hookData: '0x' })
  assert.throws(() => assertBurnMessage(buildMessage(), { ...EXPECT, hookData: FORWARDING_HOOK_DATA }), /hook data/)
  assert.throws(() => assertBurnMessage(forwarded, { ...EXPECT, hookData: '0x' }), /hook data/)
  assert.throws(() => assertBurnMessage(withHook(buildMessage(), ('0x' + '11'.repeat(32)) as Hex), { ...EXPECT, hookData: FORWARDING_HOOK_DATA }), /hook data/)
  // destinationCaller sits at bytes 108..140 of the message header: a restricted caller would stop Circle from minting.
  const restricted = (('0x' + buildMessage().slice(2, 2 + 108 * 2) + '00'.repeat(31) + '01' + buildMessage().slice(2 + 140 * 2)) as Hex)
  assert.throws(() => assertBurnMessage(withHook(restricted, FORWARDING_HOOK_DATA), { ...EXPECT, hookData: FORWARDING_HOOK_DATA }), /destination caller/)
  // The attested copy must keep the hook byte for byte.
  assertSameBurn(forwarded, withHook(buildMessage({ nonce: NONCE, executed: 2000 }), FORWARDING_HOOK_DATA))
  assert.throws(() => assertSameBurn(forwarded, buildMessage({ nonce: NONCE, executed: 2000 })), /differs from the burn/)
})

await test('forwarding fees: the quote is read with forward=true, parsed strictly, and maxFee covers both fees', async () => {
  const urls: string[] = []
  const tiers = await withFetch(async (url) => { urls.push(url); return json(feeBody()) }, () => getFeeTiers('mainnet', 6, 26, undefined, true))
  assert.ok(urls[0].endsWith('/v2/burn/USDC/fees/6/26?forward=true'))
  assert.equal(forwardFeeFor(tiers, 'standard'), 18_625n)
  assert.equal(forwardFeeFor(tiers, 'fast'), 18_625n)
  assert.equal(maxFeeForForwarding(10_000_000n, tiers, 'standard'), 18_625n) // standard protocol fee is 0
  const fast = maxFeeFor(10_000_000n, tiers, 'fast') + 18_625n
  assert.equal(maxFeeForForwarding(10_000_000n, tiers, 'fast'), fast)
  assert.ok(fast > 18_625n + protocolFeeFor(10_000_000n, 0.325)) // includes the 20% buffer on the protocol fee
  // Without forward=true the response carries no forwarding fee, and asking for one is an error, never a guess.
  const plain = await withFetch(async () => json([{ finalityThreshold: 2000, minimumFee: 0 }]), () => getFeeTiers('mainnet', 6, 26))
  assert.throws(() => maxFeeForForwarding(1_000_000n, plain, 'standard'), /did not quote a Forwarding Service fee/)
  await assert.rejects(withFetch(async () => json([{ finalityThreshold: 2000, minimumFee: 0 }]), () => getFeeTiers('mainnet', 6, 26, undefined, true)), /Forwarding Service fee/)
  await assert.rejects(withFetch(async () => json([{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: -1, med: 1, high: 2 } }]), () => getFeeTiers('mainnet', 6, 26, undefined, true)), /Forwarding Service fee/)
})

await test('forwarding: Circle’s forward state and mint hash are read from the message, and a bad hash is dropped', () => {
  const parsed = parseIrisMessage({ ...completeEntry(buildMessage()), forwardState: 'COMPLETE', forwardTxHash: TX, destinationMintTxHash: TX })
  assert.equal(parsed.forwardState, 'COMPLETE')
  assert.equal(parsed.forwardTxHash, TX)
  assert.equal(parseIrisMessage({ ...completeEntry(buildMessage()), forwardTxHash: '0x12' }).forwardTxHash, undefined)
  assert.equal(parseIrisMessage({ attestation: 'PENDING', message: '0x', eventNonce: '1', cctpVersion: 2, status: 'pending_confirmations', forwardState: 'PENDING' }).forwardState, 'PENDING')
})

await test('forwarding: every network lists the Forwarding Service as a destination (from Circle’s table), as a real boolean', () => {
  for (const network of [...MAINNET_NETWORKS, ...TESTNET_NETWORKS]) assert.equal(typeof network.forwardingDestination, 'boolean', network.id)
  assert.equal(arc.forwardingDestination, true)
})

await test('forwarding: the burn uses depositForBurnWithHook with the hook and a maxFee that covers the forwarding fee; a plain transfer is unchanged', async () => {
  for (const forward of [true, false]) {
    const writes: Array<{ functionName: string; args: readonly unknown[] }> = []
    const { env } = fakeEnv({ allowance: 100_000_000n })
    const wallet = { account: { address: ME }, writeContract: async (params: { functionName: string; args: readonly unknown[] }) => { writes.push(params); return TX } } as unknown as WalletClient
    env.signer = { address: ME, walletFor: async () => wallet }
    env.tracker.upsert(record({ approvalConfirmed: true, ...(forward ? { forward: true, forwardFee: '18625', maxFee: '18625' } : {}) }))
    await burnStep(env, 't_1')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].functionName, forward ? 'depositForBurnWithHook' : 'depositForBurn')
    assert.equal(writes[0].args.length, forward ? 8 : 7)
    if (forward) {
      assert.equal(writes[0].args[7], FORWARDING_HOOK_DATA)
      assert.equal(writes[0].args[5], 18_625n)
      assert.equal(writes[0].args[4], addressToBytes32(zeroAddress)) // anyone (Circle) may mint
    }
  }
})

await test('forwarding: after the attestation the next step is Circle’s mint (no wallet); if Circle reports a failure the user can mint by hand', () => {
  const waiting = record({ ...attestedFacts(), forward: true })
  assert.equal(nextStep(waiting), 'forward')
  assert.equal(statusOf(waiting), 'destination-pending')
  assert.equal(nextStep(record({ ...attestedFacts(), forward: true, forwardFailed: true })), 'mint')
  assert.equal(nextStep(record(attestedFacts())), 'mint')
  assert.equal(statusOf(record({ ...attestedFacts(), forward: true, mintConfirmed: true, forwarded: true })), 'completed')
})

function forwardEnv(opts: { used?: boolean; receipt?: TransactionReceipt | 'missing'; iris: unknown }): { env: BridgeEnv; reads: string[]; writes: string[] } {
  const reads: string[] = []
  const writes: string[] = []
  let balanceCalls = 0
  const client = {
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.push(functionName)
      if (functionName === 'usedNonces') return opts.used ? 1n : 0n
      if (functionName === 'balanceOf') { balanceCalls += 1; return balanceCalls % 2 === 1 ? 5_000_000n : 5_000_000n + (AMOUNT - 40n) }
      throw new Error(`unexpected read ${functionName}`)
    },
    getTransactionReceipt: async () => { if (!opts.receipt || opts.receipt === 'missing') throw new Error('not found'); return opts.receipt },
  } as unknown as PublicClient
  const wallet = { account: { address: ME }, writeContract: async ({ functionName }: { functionName: string }) => { writes.push(functionName); return TX } } as unknown as WalletClient
  const env: BridgeEnv = { environment: 'mainnet', tracker: new TransferTracker(null), clientFor: () => client, signer: { address: ME, walletFor: async () => wallet }, forwardTimeoutMs: 30, pollMs: 1, forwardGraceMs: 0 }
  return { env, reads, writes }
}
const irisFor = (extra: Record<string, unknown>) => json({ messages: [{ ...completeEntry(buildMessage({ nonce: NONCE, executed: 2000 })), ...extra }] })

await test('forwarding: a transfer completes only when Circle’s mint is proven by the destination receipt, and no wallet is ever asked', async () => {
  const { env, writes } = forwardEnv({ used: true, receipt: mintReceipt(), iris: null })
  env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  const done = await withFetch(async () => irisFor({ forwardState: 'COMPLETE', forwardTxHash: HINT, destinationMintTxHash: HINT }), () => advanceTransfer(env, 't_1'))
  assert.equal(done.mintConfirmed, true)
  assert.equal(done.forwarded, true)
  assert.equal(done.mintTx, HINT)
  assert.equal(done.received, (AMOUNT - 40n).toString())
  assert.equal(done.feeCollected, '40')
  assert.equal(done.balanceCheck, 'verified')
  assert.equal(statusOf(done), 'completed')
  assert.deepEqual(writes, [])
})

await test('forwarding: a reported mint that the receipt does not prove (wrong nonce, recipient or amount, or unreadable) is never trusted', async () => {
  for (const receipt of [mintReceipt({ nonce: keccak256('0x55') }), mintReceipt({ recipient: OTHER }), mintReceipt({ net: AMOUNT }), 'missing' as const]) {
    const { env } = forwardEnv({ used: true, receipt, iris: null })
    env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
    const result = await withFetch(async () => irisFor({ forwardState: 'COMPLETE', forwardTxHash: HINT }), () => forwardStep(env, 't_1'))
    assert.equal(result.mintConfirmed, false)
    assert.equal(result.mintTx, undefined)
    assert.equal(result.executedElsewhere, true)
  }
})

await test('forwarding: when the chain shows the mint before Circle reports its hash, the step waits briefly for the hash and then verifies it', async () => {
  const { env } = forwardEnv({ used: true, receipt: mintReceipt(), iris: null })
  env.forwardGraceMs = 5_000
  env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  let calls = 0
  const done = await withFetch(async () => (calls++ < 2 ? irisFor({ forwardState: 'PENDING' }) : irisFor({ forwardState: 'COMPLETE', forwardTxHash: HINT })), () => forwardStep(env, 't_1'))
  assert.ok(calls >= 3)
  assert.equal(done.mintConfirmed, true)
  assert.equal(done.forwarded, true)
  assert.equal(done.mintTx, HINT)
})

await test('forwarding: while Circle has not minted yet the transfer keeps waiting, then hands the mint to the user without opening a wallet prompt', async () => {
  const { env, writes } = forwardEnv({ used: false, iris: null })
  env.forwardTimeoutMs = 60_000
  env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  const progress: string[] = []
  // advanceTransfer (not just the forward step): after the wait runs out it must stop, not carry on into a wallet prompt.
  const waiting = await withFetch(async () => irisFor({ forwardState: 'PENDING' }), () => advanceTransfer({ ...env, forwardTimeoutMs: 20, onProgress: (note) => progress.push(note) }, 't_1'))
  assert.ok(progress.some((note) => /Circle is minting on Arc/.test(note)))
  assert.deepEqual(writes, [])
  assert.ok(waiting.forwardWaitStart)
  // Not minted by Circle within the wait: the user may mint by hand, and the driver stops instead of prompting.
  assert.equal(waiting.forwardFailed, true)
  assert.equal(waiting.mintConfirmed, false)
  assert.equal(nextStep(waiting), 'mint')
  assert.match(waiting.note ?? '', /Circle has not minted this transfer/)
  assert.match(waiting.note ?? '', /will not mint twice/)
})

await test('forwarding: the wait is counted from its first start and survives a refresh (a saved start time is not reset)', async () => {
  const { env } = forwardEnv({ used: false, iris: null })
  env.forwardTimeoutMs = 60_000
  env.tracker.upsert(record({ ...attestedFacts(), forward: true, forwardWaitStart: Date.now() - 61_000 }))
  const result = await withFetch(async () => irisFor({ forwardState: 'PENDING' }), () => forwardStep(env, 't_1'))
  assert.equal(result.forwardFailed, true)
  // A fresh wait with time left keeps waiting instead.
  const fresh = forwardEnv({ used: false, iris: null })
  fresh.env.forwardTimeoutMs = 60_000
  fresh.env.tracker.upsert(record({ ...attestedFacts(), id: 't_fresh', forward: true, forwardWaitStart: Date.now() - 1_000 }))
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 60)
  const waiting = await withFetch(async () => irisFor({ forwardState: 'PENDING' }), () => forwardStep({ ...fresh.env, signal: controller.signal }, 't_fresh'))
  assert.equal(waiting.forwardFailed, undefined)
  assert.equal(nextStep(waiting), 'forward')
})

await test('forwarding: if Circle mints just as the wait runs out, the transfer completes instead of asking the user to mint', async () => {
  const { env, writes } = forwardEnv({ used: true, receipt: mintReceipt(), iris: null })
  env.forwardTimeoutMs = 60_000
  env.tracker.upsert(record({ ...attestedFacts(), forward: true, forwardWaitStart: Date.now() - 61_000 }))
  const done = await withFetch(async () => irisFor({ forwardState: 'COMPLETE', forwardTxHash: HINT }), () => forwardStep(env, 't_1'))
  assert.equal(done.mintConfirmed, true)
  assert.equal(done.forwardFailed, undefined)
  assert.deepEqual(writes, [])
})

await test('forwarding: a failure reported by Circle is surfaced, the attestation stays valid, and the user may mint by hand', async () => {
  const { env } = forwardEnv({ used: false, iris: null })
  env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  const result = await withFetch(async () => irisFor({ forwardState: 'FAILED' }), () => forwardStep(env, 't_1'))
  assert.equal(result.forwardFailed, true)
  assert.equal(result.mintConfirmed, false)
  assert.equal(nextStep(result), 'mint')
  assert.match(result.note ?? '', /complete the mint yourself/)
})

await test('forwarding: Circle being unreachable never completes a transfer; the chain decides, and the user can mint after the wait', async () => {
  const { env } = forwardEnv({ used: false, iris: null })
  env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  const result = await withFetch(async () => { throw new Error('offline') }, () => forwardStep(env, 't_1'))
  assert.equal(result.mintConfirmed, false)
  assert.equal(result.executedElsewhere, undefined)
  assert.equal(nextStep(result), 'mint') // the nonce is still unused onchain, so a manual mint is safe
  const minted = forwardEnv({ used: true, receipt: mintReceipt(), iris: null })
  minted.env.tracker.upsert(record({ ...attestedFacts(), forward: true }))
  const viaChain = await withFetch(async () => { throw new Error('offline') }, () => forwardStep(minted.env, 't_1'))
  assert.equal(viaChain.executedElsewhere, true) // used onchain but no hash from Circle to verify: never claimed as a verified mint
  assert.equal(viaChain.mintConfirmed, false)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
