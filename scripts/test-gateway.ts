/* eslint-disable typescript/require-await, typescript/no-base-to-string */
/**
 * Offline tests for the Circle Gateway integration: the protocol encodings and signatures, the attestation and receipt
 * checks, the source planner, the saved records, and the deposit and transfer flows driven against injected fake
 * chains and a fake Circle API. Nothing here touches a network or sends a transaction. The same services are proven
 * against the real testnet by `bun run e2e:gateway-testnet`.
 */
import assert from 'node:assert/strict'
import { concat, encodeAbiParameters, encodeEventTopics, pad, recoverTypedDataAddress, toHex, zeroAddress, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { findGatewayNetwork, gatewayNetworks, GATEWAY_API, GATEWAY_CONTRACTS, GATEWAY_DOMAINS, type GatewayNetwork } from '../src/services/gateway/gatewayConfig'
import { ATTESTATION_USED_EVENT, DEPOSITED_EVENT, assertAttestationMatches, burnIntentTypedData, buildSpec, decodeAttestationPayload, decodeTransferSpec, encodeTransferSpec, extractDeposit, extractMints, parseDecimalUsdc, parseUsdcAmount, signedIntentJson, toBytes32, transferSpecHash, type BurnIntent, type TransferSpec } from '../src/services/gateway/gatewayProtocol'
import { allocate, isFunded, sourceOrder } from '../src/services/gateway/gatewayPlanner'
import { GatewayStore, depositStatus, type GatewayDeposit, type GatewayTransfer } from '../src/services/gateway/gatewayTracker'
import { createDeposit, quoteTransfer, runDeposit, runTransfer, submitTransfer, validateRecipient, type GatewayApi, type GatewayEnv, type GatewayQuote } from '../src/services/gateway/gatewayService'

let passed = 0
let failed = 0
const results: Promise<void>[] = []
function test(name: string, run: () => void | Promise<void>) {
  results.push(
    (async () => {
      try {
        await run()
        passed += 1
        console.log(`PASS  ${name}`)
      } catch (error) {
        failed += 1
        console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
      }
    })(),
  )
}

const ME = '0x1111111111111111111111111111111111111111' as Address
const OTHER = '0x2222222222222222222222222222222222222222' as Address
const ARC = findGatewayNetwork('testnet', 'arc-testnet') as GatewayNetwork
const BASE = findGatewayNetwork('testnet', 'base-sepolia') as GatewayNetwork
const SALT = ('0x' + '33'.repeat(32)) as Hex
const mkSpec = (over: Partial<Parameters<typeof buildSpec>[0]> = {}): TransferSpec => buildSpec({ source: ARC, destination: BASE, depositor: ME, recipient: ME, value: 1_000_000n, salt: SALT, ...over })

/* ---------------------------------- config ---------------------------------- */
test('config: Arc is enabled only because Circle lists it (domain 26), and the contract addresses are Circle\'s', () => {
  const mainnet = gatewayNetworks('mainnet')
  const arc = mainnet.find((network) => network.id === 'arc')
  assert.ok(arc && arc.domain === 26 && arc.chainId === 5042)
  assert.deepEqual([...GATEWAY_DOMAINS.mainnet].sort((a, b) => a - b), [0, 1, 2, 3, 6, 7, 10, 13, 14, 26])
  assert.equal(GATEWAY_CONTRACTS.mainnet.wallet.toLowerCase(), '0x77777777dcc4d5a8b6e418fd04d8997ef11000ee')
  assert.equal(GATEWAY_CONTRACTS.mainnet.minter.toLowerCase(), '0x2222222d7164433c4c09b0b0d809a9b52c04c205')
  assert.ok(GATEWAY_API.mainnet.startsWith('https://gateway-api.circle.com'))
  assert.ok(!mainnet.some((network) => ['sei', 'hyperevm', 'solana', 'ink'].includes(network.id)), 'networks Circle supports but TopPay has not verified stay off')
})

/* --------------------------------- protocol --------------------------------- */
test('spec: encode, decode and hash round-trip; any changed field changes the hash', () => {
  const spec = mkSpec({ value: 123_456n })
  const decoded = decodeTransferSpec(encodeTransferSpec(spec))
  assert.equal(decoded.value, 123_456n)
  assert.equal(decoded.destinationRecipient.toLowerCase(), ME.toLowerCase())
  assert.equal(transferSpecHash(decoded), transferSpecHash(spec))
  const hashes = new Set([transferSpecHash(spec), transferSpecHash(mkSpec({ value: 123_457n })), transferSpecHash(mkSpec({ recipient: OTHER, value: 123_456n })), transferSpecHash(mkSpec({ salt: ('0x' + '44'.repeat(32)) as Hex, value: 123_456n }))])
  assert.equal(hashes.size, 4)
  assert.throws(() => decodeTransferSpec('0x1234'))
})

test('burn intent: typed data has Circle\'s exact shape and the signature recovers the signer', async () => {
  const key = generatePrivateKey()
  const account = privateKeyToAccount(key)
  const intent: BurnIntent = { maxBlockHeight: 99_999_999n, maxFee: 12_345n, spec: mkSpec({ depositor: account.address, recipient: account.address }) }
  const typed = burnIntentTypedData(intent)
  assert.equal(typed.primaryType, 'BurnIntent')
  assert.deepEqual(typed.domain, { name: 'GatewayWallet', version: '1' })
  assert.equal(typed.message.spec.destinationRecipient, toBytes32(account.address))
  const signature = await account.signTypedData(typed)
  assert.equal((await recoverTypedDataAddress({ ...typed, signature })).toLowerCase(), account.address.toLowerCase())
  const json = JSON.stringify(signedIntentJson(intent, signature))
  assert.ok(!/\bn\b/.test(json) && (JSON.parse(json) as { signature: string }).signature === signature, 'bigints are sent as strings')
})

const setPayload = (specs: TransferSpec[]): Hex =>
  concat(['0x1e12db71', pad(toHex(specs.length), { size: 4 }), ...specs.map((spec) => concat(['0xff6fb334', pad(toHex(500n), { size: 32 }), pad(toHex((encodeTransferSpec(spec).length - 2) / 2), { size: 4 }), encodeTransferSpec(spec)]))])
const singlePayload = (spec: TransferSpec): Hex => concat(['0xff6fb334', pad(toHex(500n), { size: 32 }), pad(toHex((encodeTransferSpec(spec).length - 2) / 2), { size: 4 }), encodeTransferSpec(spec)])

test('attestation: single and set payloads decode; a payload that differs from what was signed is refused', () => {
  const a = mkSpec({ value: 1_000_000n })
  const b = mkSpec({ value: 2_000_000n, salt: ('0x' + '55'.repeat(32)) as Hex })
  assert.equal(decodeAttestationPayload(singlePayload(a)).length, 1)
  assert.equal(decodeAttestationPayload(setPayload([a, b])).length, 2)
  assert.doesNotThrow(() => assertAttestationMatches(singlePayload(a), [a], BASE))
  assert.doesNotThrow(() => assertAttestationMatches(setPayload([a, b]), [b, a], BASE))
  assert.throws(() => assertAttestationMatches(singlePayload(mkSpec({ value: 1_000_001n })), [a], BASE), /does not match what you signed/)
  assert.throws(() => assertAttestationMatches(singlePayload(mkSpec({ recipient: OTHER })), [a], BASE), /does not match what you signed/)
  assert.throws(() => assertAttestationMatches(setPayload([a, b]), [a], BASE), /covers 2 transfer/)
  assert.throws(() => assertAttestationMatches(singlePayload(a), [a], ARC), /destination you chose/)
  assert.throws(() => decodeAttestationPayload('0xdeadbeef00'), /malformed|unexpected format/)
  assert.throws(() => decodeAttestationPayload(concat([singlePayload(a), '0x00'])), /trailing bytes/)
})

const receiptOf = (logs: TransactionReceipt['logs'], status: 'success' | 'reverted' = 'success'): TransactionReceipt => ({ status, logs, blockNumber: 100n, from: ME, gasUsed: 1n, effectiveGasPrice: 1n }) as unknown as TransactionReceipt
const depositedLog = (network: GatewayNetwork, depositor: Address, value: bigint, emitter: Address = network.wallet) => ({
  address: emitter,
  topics: encodeEventTopics({ abi: [DEPOSITED_EVENT], eventName: 'Deposited', args: { token: network.usdc, depositor, sender: depositor } }),
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
})
const mintedLog = (network: GatewayNetwork, spec: TransferSpec, over: { recipient?: Address; value?: bigint; emitter?: Address } = {}) => ({
  address: over.emitter ?? network.minter,
  topics: encodeEventTopics({ abi: [ATTESTATION_USED_EVENT], eventName: 'AttestationUsed', args: { token: network.usdc, recipient: over.recipient ?? spec.destinationRecipient, transferSpecHash: transferSpecHash(spec) } }),
  data: encodeAbiParameters([{ type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }], [spec.sourceDomain, toBytes32(ME), toBytes32(ME), over.value ?? spec.value]),
})

test('receipts: a deposit counts only from the real Gateway Wallet with the right depositor and value', () => {
  const ok = receiptOf([depositedLog(ARC, ME, 5_000_000n)] as never)
  assert.equal(extractDeposit(ok, ARC, { depositor: ME, value: 5_000_000n }).value, 5_000_000n)
  assert.throws(() => extractDeposit(receiptOf([depositedLog(ARC, ME, 5_000_000n, OTHER)] as never), ARC, { depositor: ME, value: 5_000_000n }), /no matching Deposited event/)
  assert.throws(() => extractDeposit(receiptOf([depositedLog(ARC, OTHER, 5_000_000n)] as never), ARC, { depositor: ME, value: 5_000_000n }), /no matching Deposited event/)
  assert.throws(() => extractDeposit(receiptOf([depositedLog(ARC, ME, 4_000_000n)] as never), ARC, { depositor: ME, value: 5_000_000n }), /no matching Deposited event/)
  assert.throws(() => extractDeposit(receiptOf([depositedLog(ARC, ME, 5_000_000n)] as never, 'reverted'), ARC, { depositor: ME, value: 5_000_000n }), /reverted/)
})

test('receipts: a mint counts only when every signed transfer was minted to the right recipient for the right value', () => {
  const a = mkSpec({ value: 1_000_000n })
  const b = mkSpec({ value: 2_000_000n, salt: ('0x' + '66'.repeat(32)) as Hex })
  assert.equal(extractMints(receiptOf([mintedLog(BASE, a), mintedLog(BASE, b)] as never), BASE, [a, b]).total, 3_000_000n)
  assert.throws(() => extractMints(receiptOf([mintedLog(BASE, a)] as never), BASE, [a, b]), /does not contain every transfer/)
  assert.throws(() => extractMints(receiptOf([mintedLog(BASE, a, { recipient: OTHER })] as never), BASE, [a]), /does not match what you signed/)
  assert.throws(() => extractMints(receiptOf([mintedLog(BASE, a, { value: 999n })] as never), BASE, [a]), /does not match what you signed/)
  assert.throws(() => extractMints(receiptOf([mintedLog(BASE, a, { emitter: OTHER })] as never), BASE, [a]), /does not contain every transfer/)
  assert.throws(() => extractMints(receiptOf([mintedLog(BASE, a)] as never, 'reverted'), BASE, [a]), /reverted/)
})

test('amounts: only valid USDC amounts parse; Circle decimal balances convert exactly', () => {
  assert.equal(parseUsdcAmount('1.5'), 1_500_000n)
  assert.equal(parseUsdcAmount('0.000001'), 1n)
  for (const bad of ['', '1.1234567', '-1', '1e3', 'abc', '1,5', '.5']) assert.equal(parseUsdcAmount(bad), null)
  assert.equal(parseDecimalUsdc('4.89267'), 4_892_670n)
  assert.equal(parseDecimalUsdc('0'), 0n)
  assert.throws(() => parseDecimalUsdc('NaN'))
})

/* --------------------------------- planner ---------------------------------- */
const plan = (amount: bigint, balances: [number, bigint][], destination: number, fee = 5_000n) => allocate({ amount, balances: new Map(balances), destinationDomain: destination, arcDomain: 26, feeCap: () => fee })
test('planner: prefers the destination chain, then Arc, then the largest balance', () => {
  assert.deepEqual(sourceOrder(new Map([[0, 50n], [26, 10n], [6, 5n]]), 6, 26), [6, 26, 0])
  assert.deepEqual(sourceOrder(new Map([[0, 50n], [3, 90n], [26, 0n]]), 7, 26), [3, 0])
})
test('planner: a single funded source is used, and the fee is reserved on top of the amount', () => {
  const result = plan(10_000_000n, [[26, 10_005_000n], [0, 90_000_000n]], 6)
  assert.ok(result.ok && result.intents.length === 1 && result.intents[0].domain === 26)
  assert.equal(plan(10_000_000n, [[26, 10_005_000n]], 6).ok, true)
  assert.equal(plan(10_000_000n, [[26, 10_004_999n]], 6).ok, false, 'one base unit short of amount plus fee')
  assert.equal(plan(10_000_000n, [[26, 10_000_000n]], 6).ok, false)
})
test('planner: splits across sources when no single one can pay, never exceeding the balance plus fee', () => {
  const result = plan(15_000_000n, [[26, 9_000_000n], [0, 8_000_000n]], 6)
  assert.ok(result.ok)
  if (result.ok) {
    assert.equal(result.intents.reduce((sum, intent) => sum + intent.value, 0n), 15_000_000n)
    assert.ok(result.intents.every((intent) => intent.value + intent.maxFee <= (intent.domain === 26 ? 9_000_000n : 8_000_000n)))
    assert.ok(isFunded(result.intents, new Map([[26, 9_000_000n], [0, 8_000_000n]])))
  }
  const impossible = plan(100_000_000n, [[26, 9_000_000n], [0, 8_000_000n]], 6)
  assert.ok(!impossible.ok && (impossible.shortfall ?? 0n) > 0n)
  assert.equal(plan(1n, [], 6).ok, false)
})

/* ---------------------------------- records --------------------------------- */
test('records: saved to storage, reloaded, and corrupt or foreign data is ignored', () => {
  const memory = new Map<string, string>()
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => void memory.set(key, value) }
  const store = new GatewayStore(storage)
  const deposit: GatewayDeposit = { kind: 'deposit', id: 'd1', environment: 'testnet', account: ME.toLowerCase(), networkId: 'arc-testnet', amount: '1000000', approvalNeeded: true, baseline: '0', createdAt: 1, updatedAt: 1 }
  store.upsert(deposit)
  assert.equal(depositStatus(store.get('d1') as GatewayDeposit), 'awaiting-approval')
  store.patch<GatewayDeposit>('d1', { approvalConfirmed: true, depositTx: ('0x' + 'aa'.repeat(32)) as Hex })
  assert.equal(depositStatus(store.get('d1') as GatewayDeposit), 'deposit-pending')
  const reloaded = new GatewayStore(storage)
  assert.equal(reloaded.get('d1')?.kind, 'deposit')
  assert.equal(reloaded.forAccount(ME, 'testnet').length, 1)
  assert.equal(reloaded.forAccount(OTHER, 'testnet').length, 0)
  assert.equal(reloaded.forAccount(ME, 'mainnet').length, 0)
  memory.set('toppay.gateway.v1', '{not json')
  assert.equal(new GatewayStore(storage).getSnapshot().length, 0)
  memory.set('toppay.gateway.v1', JSON.stringify([{ kind: 'deposit', id: 'x' }, 7, null]))
  assert.equal(new GatewayStore(storage).getSnapshot().length, 0)
  assert.throws(() => store.patch('missing', {}), /no longer exists/)
})

test('recipient: valid addresses only; protocol addresses and the zero address are refused', () => {
  assert.ok(validateRecipient(ME, 'testnet').ok)
  assert.ok(!validateRecipient('', 'testnet').ok)
  assert.ok(!validateRecipient('0x123', 'testnet').ok)
  assert.ok(!validateRecipient(zeroAddress, 'testnet').ok)
  assert.ok(!validateRecipient(GATEWAY_CONTRACTS.testnet.wallet, 'testnet').ok)
  assert.ok(!validateRecipient(GATEWAY_CONTRACTS.testnet.minter, 'testnet').ok)
  assert.ok(!validateRecipient(BASE.usdc, 'testnet').ok)
})

/* ------------------------- service flows with fake chains ------------------------- */
interface Chain {
  balance: bigint
  allowance: bigint
  blockNumber: bigint
  usedSpecs: Set<Hex>
  receipt?: TransactionReceipt
  denylisted?: boolean
  writes: { functionName: string; args: readonly unknown[] }[]
}
const makeChains = () => {
  const chains = new Map<number, Chain>([
    [ARC.domain, { balance: 50_000_000n, allowance: 0n, blockNumber: 10n, usedSpecs: new Set(), writes: [] }],
    [BASE.domain, { balance: 0n, allowance: 0n, blockNumber: 10n, usedSpecs: new Set(), writes: [] }],
  ])
  const client = (network: GatewayNetwork): PublicClient =>
    ({
      readContract: async (params: { functionName: string; args?: readonly unknown[] }) => {
        const chain = chains.get(network.domain) as Chain
        switch (params.functionName) {
          case 'balanceOf': return chain.balance
          case 'allowance': return chain.allowance
          case 'isDenylisted': return chain.denylisted ?? false
          case 'isTransferSpecHashUsed': return chain.usedSpecs.has(params.args?.[0] as Hex)
          case 'availableBalance': return 0n
          case 'withdrawingBalance': return 0n
          default: throw new Error(`unexpected read ${params.functionName}`)
        }
      },
      simulateContract: async () => ({}),
      estimateContractGas: async () => 100_000n,
      getBlockNumber: async () => (chains.get(network.domain) as Chain).blockNumber,
      waitForTransactionReceipt: async () => {
        const chain = chains.get(network.domain) as Chain
        if (!chain.receipt) throw new Error('no receipt')
        return chain.receipt
      },
    }) as unknown as PublicClient
  const walletFor = async (network: GatewayNetwork) => ({
    account: { address: ME },
    writeContract: async (params: { functionName: string; args: readonly unknown[] }) => {
      const chain = chains.get(network.domain) as Chain
      chain.writes.push({ functionName: params.functionName, args: params.args })
      if (params.functionName === 'approve') chain.allowance = params.args[1] as bigint
      return ('0x' + String(chain.writes.length).padStart(64, '0')) as Hex
    },
  })
  return { chains, client, walletFor }
}
const baseApi = (over: Partial<GatewayApi> = {}): GatewayApi => ({
  getBalances: async () => [{ domain: ARC.domain, balance: 20_000_000n }, { domain: BASE.domain, balance: 0n }],
  getPendingDeposits: async () => [],
  estimateTransfer: async (_env, specs) => ({
    intents: specs.map(({ spec }) => ({ maxBlockHeight: 900n, maxFee: 6_000n, domain: Number(spec.sourceDomain), value: BigInt(String(spec.value)), salt: String(spec.salt) as Hex, recipient: `0x${String(spec.destinationRecipient).slice(-40)}`.toLowerCase() })),
    fees: { total: 6_000n, forwardingFee: undefined, perIntent: [] },
  }),
  createTransfer: async () => {
    throw new Error('createTransfer should not be called here')
  },
  getTransfer: async () => {
    throw new Error('getTransfer should not be called here')
  },
  ...over,
})
const mkEnv = (parts: ReturnType<typeof makeChains>, over: Partial<GatewayEnv> = {}): GatewayEnv => ({
  environment: 'testnet',
  store: new GatewayStore(null),
  signer: { address: ME, walletFor: parts.walletFor as never, signTypedData: async () => ('0x' + '11'.repeat(65)) as Hex },
  clients: parts.client,
  validate: async () => ({ ok: true }),
  api: baseApi(),
  pollMs: 1,
  ...over,
})

test('deposit: approves exactly the amount (never unlimited), deposits, verifies the event, then waits for Circle to credit', async () => {
  const parts = makeChains()
  const arc = parts.chains.get(ARC.domain) as Chain
  let credited = 0n
  const env = mkEnv(parts, { api: baseApi({ getBalances: async () => [{ domain: ARC.domain, balance: credited }], getPendingDeposits: async () => [] }) })
  arc.receipt = receiptOf([depositedLog(ARC, ME, 5_000_000n)] as never)
  const deposit = await createDeposit(env, { network: ARC, amount: 5_000_000n })
  assert.equal(deposit.approvalNeeded, true)
  setTimeout(() => (credited = 5_000_000n), 30)
  const done = await runDeposit(env, deposit.id)
  assert.deepEqual(arc.writes.map((write) => write.functionName), ['approve', 'deposit'])
  assert.equal(arc.writes[0].args[1], 5_000_000n)
  assert.notEqual(arc.writes[0].args[1], 2n ** 256n - 1n)
  assert.ok(done.depositConfirmed && done.creditedAt && done.depositTx && done.approvalTx)
  assert.equal(depositStatus(done), 'credited')
})

test('deposit: stays "waiting for credit" (never credited) while Circle\'s ledger does not show the amount', async () => {
  const parts = makeChains()
  const arc = parts.chains.get(ARC.domain) as Chain
  arc.allowance = 5_000_000n
  arc.receipt = receiptOf([depositedLog(ARC, ME, 5_000_000n)] as never)
  let clock = 0
  const env = mkEnv(parts, { now: () => (clock += 120_000) }) // Circle's balance stays at the baseline, so time simply runs out
  const deposit = await createDeposit(env, { network: ARC, amount: 5_000_000n })
  assert.equal(deposit.approvalNeeded, false)
  await runDeposit(env, deposit.id)
  const saved = env.store.get(deposit.id) as GatewayDeposit
  assert.ok(saved.depositConfirmed && !saved.creditedAt)
  assert.equal(depositStatus(saved), 'deposit-confirmed')
})

test('deposit: refused before anything is sent when the balance is short, the network failed its check, or the address is denylisted', async () => {
  const parts = makeChains()
  const env = mkEnv(parts)
  await assert.rejects(createDeposit(env, { network: ARC, amount: 999_000_000n }), /less than the amount/)
  await assert.rejects(createDeposit(mkEnv(parts, { validate: async () => ({ ok: false, reason: 'wrong chain' }) }), { network: ARC, amount: 1_000_000n }), /wrong chain|not available/)
  ;(parts.chains.get(ARC.domain) as Chain).denylisted = true
  await assert.rejects(createDeposit(env, { network: ARC, amount: 1_000_000n }), /denylist|blocked/i)
  assert.equal((parts.chains.get(ARC.domain) as Chain).writes.length, 0)
})

test('deposit: a wallet rejection is recorded as failed, nothing is deposited, and retrying never repeats a sent transaction', async () => {
  const parts = makeChains()
  const arc = parts.chains.get(ARC.domain) as Chain
  const reject = Object.assign(new Error('User rejected the request.'), { code: 4001 })
  const env = mkEnv(parts, { signer: { address: ME, walletFor: (async () => ({ account: { address: ME }, writeContract: async () => Promise.reject(reject) })) as never, signTypedData: async () => '0x' } })
  const deposit = await createDeposit(env, { network: ARC, amount: 1_000_000n })
  await assert.rejects(runDeposit(env, deposit.id), /rejected/)
  const saved = env.store.get(deposit.id) as GatewayDeposit
  assert.ok(saved.failure && !saved.approvalTx && !saved.depositTx)
  assert.equal(arc.writes.length, 0)
})

const makeQuote = (parts: ReturnType<typeof makeChains>, over: { forwarder?: boolean } = {}): Promise<GatewayQuote> => {
  const env = mkEnv(parts)
  return quoteTransfer(env, { destination: BASE, recipient: ME, amount: 5_000_000n, forwarder: over.forwarder ?? false }, new Map([[ARC.domain, 20_000_000n]]))
}

test('quote: built from the fee estimate and a funded source; refused when the balance cannot cover amount plus fee', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts)
  assert.equal(quote.intents.length, 1)
  assert.equal(quote.intents[0].intent.maxFee, 6_000n)
  assert.equal(quote.amount, 5_000_000n)
  const env = mkEnv(parts)
  await assert.rejects(quoteTransfer(env, { destination: BASE, recipient: ME, amount: 20_000_000n, forwarder: false }, new Map([[ARC.domain, 20_000_000n]])), /cover|balance|fee/i)
  await assert.rejects(quoteTransfer(env, { destination: BASE, recipient: 'nope', amount: 1_000_000n, forwarder: false }, new Map([[ARC.domain, 20_000_000n]])), /address/i)
})

test('transfer: a rejected signature submits nothing to Circle and leaves a failed, explained record', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts)
  let called = 0
  const reject = Object.assign(new Error('User rejected the request.'), { code: 4001 })
  const env = mkEnv(parts, { api: baseApi({ createTransfer: async () => { called += 1; throw new Error('must not be called') } }), signer: { address: ME, walletFor: parts.walletFor as never, signTypedData: async () => Promise.reject(reject) } })
  await assert.rejects(submitTransfer(env, quote), /rejected/)
  assert.equal(called, 0)
  const record = env.store.getSnapshot()[0] as GatewayTransfer
  assert.equal(record.status, 'failed')
  assert.match(record.failure?.message ?? '', /rejected/)
})

test('transfer: an out-of-date quote is refused before the wallet is asked to sign', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts)
  let signed = 0
  const env = mkEnv(parts, { now: () => quote.quotedAt + 10 * 60_000, signer: { address: ME, walletFor: parts.walletFor as never, signTypedData: async () => { signed += 1; return '0x' } } })
  await assert.rejects(submitTransfer(env, quote), /out of date/)
  assert.equal(signed, 0)
  assert.equal(env.store.getSnapshot().length, 0)
})

test('transfer: an attestation that is not what was signed is never minted', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts)
  const wrong = singlePayload(mkSpec({ value: 4_000_000n }))
  const env = mkEnv(parts, { api: baseApi({ createTransfer: async () => ({ transferId: 'tx-1', attestation: wrong, signature: '0xabcd' as Hex, expirationBlock: 800n, totalFee: 5_000n }) as never }) })
  await assert.rejects(submitTransfer(env, quote), /does not match/)
  assert.equal((parts.chains.get(BASE.domain) as Chain).writes.length, 0)
  assert.equal((env.store.getSnapshot()[0] as GatewayTransfer).status, 'failed')
})

const readyTransfer = async (parts: ReturnType<typeof makeChains>, override: Partial<GatewayEnv> = {}) => {
  const quote = await makeQuote(parts)
  const spec = quote.intents[0].intent.spec
  const env = mkEnv(parts, { api: baseApi({ createTransfer: async () => ({ transferId: 'tx-ok', attestation: singlePayload(spec), signature: '0xabcd' as Hex, expirationBlock: 800n, totalFee: 5_000n }) as never }), ...override })
  const saved = await submitTransfer(env, quote)
  return { env, saved, spec }
}

test('transfer: minted once, completed only after the mint events match; running it again does nothing', async () => {
  const parts = makeChains()
  const { env, saved, spec } = await readyTransfer(parts)
  assert.equal(saved.status, 'attestation-ready')
  const base = parts.chains.get(BASE.domain) as Chain
  base.receipt = receiptOf([mintedLog(BASE, spec)] as never)
  const done = await runTransfer(env, saved.id)
  assert.equal(done.status, 'completed')
  assert.equal(done.received, '5000000')
  assert.deepEqual(base.writes.map((write) => write.functionName), ['gatewayMint'])
  const again = await runTransfer(env, saved.id)
  assert.equal(again.status, 'completed')
  assert.equal(base.writes.length, 1)
})

test('transfer: if the mint receipt is missing the signed transfer it is not completed', async () => {
  const parts = makeChains()
  const { env, saved } = await readyTransfer(parts)
  ;(parts.chains.get(BASE.domain) as Chain).receipt = receiptOf([] as never)
  await assert.rejects(runTransfer(env, saved.id), /does not contain every transfer/)
  assert.notEqual((env.store.get(saved.id) as GatewayTransfer).status, 'completed')
})

test('transfer: an attestation already used onchain is not minted again, and an expired one is never sent', async () => {
  const usedParts = makeChains()
  const used = await readyTransfer(usedParts)
  ;(usedParts.chains.get(BASE.domain) as Chain).usedSpecs.add(used.saved.intents[0].transferSpecHash)
  const usedResult = await runTransfer(used.env, used.saved.id)
  assert.equal(usedResult.status, 'completed')
  assert.equal((usedParts.chains.get(BASE.domain) as Chain).writes.length, 0)

  const expiredParts = makeChains()
  const expired = await readyTransfer(expiredParts)
  ;(expiredParts.chains.get(BASE.domain) as Chain).blockNumber = 900n
  const expiredResult = await runTransfer(expired.env, expired.saved.id)
  assert.equal(expiredResult.status, 'expired')
  assert.equal((expiredParts.chains.get(BASE.domain) as Chain).writes.length, 0)
})

test('transfer: a record whose saved hash was altered is refused', async () => {
  const parts = makeChains()
  const { env, saved } = await readyTransfer(parts)
  env.store.patch<GatewayTransfer>(saved.id, { intents: [{ ...saved.intents[0], transferSpecHash: ('0x' + '99'.repeat(32)) as Hex }] })
  await assert.rejects(runTransfer(env, saved.id), /does not match its own record/)
  assert.equal((parts.chains.get(BASE.domain) as Chain).writes.length, 0)
})

test('forwarded transfer: followed through Circle, completed only after the destination receipt verifies the mint', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts, { forwarder: true })
  const spec = quote.intents[0].intent.spec
  const mintTx = ('0x' + 'ab'.repeat(32)) as Hex
  let polls = 0
  const env = mkEnv(parts, {
    api: baseApi({
      createTransfer: async () => ({ transferId: 'fwd-1', totalFee: 60_000n }),
      getTransfer: async () => ((polls += 1) < 3 ? { status: 'pending' } : { status: 'finalized', transactionHash: mintTx }) as never,
    }),
  })
  ;(parts.chains.get(BASE.domain) as Chain).receipt = receiptOf([mintedLog(BASE, spec)] as never)
  const saved = await submitTransfer(env, quote)
  assert.equal(saved.status, 'forwarding')
  const done = await runTransfer(env, saved.id)
  assert.equal(done.status, 'completed')
  assert.equal(done.mintTx, mintTx)
  assert.ok(polls >= 3)
  assert.equal((parts.chains.get(BASE.domain) as Chain).writes.length, 0, 'the user sends no mint transaction when Circle forwards')
})

test('forwarded transfer: Circle reporting a failure fails the record and does not claim success', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts, { forwarder: true })
  const env = mkEnv(parts, { api: baseApi({ createTransfer: async () => ({ transferId: 'fwd-2' }), getTransfer: async () => ({ status: 'failed', failureReason: 'mint reverted' }) as never }) })
  const saved = await submitTransfer(env, quote)
  await assert.rejects(runTransfer(env, saved.id), /mint reverted/)
  assert.equal((env.store.get(saved.id) as GatewayTransfer).status, 'failed')
})

test('forwarded transfer: when Circle cannot be reached it keeps waiting instead of failing', async () => {
  const parts = makeChains()
  const quote = await makeQuote(parts, { forwarder: true })
  let t = 0
  const env = mkEnv(parts, { now: () => (t += 4 * 60_000), api: baseApi({ createTransfer: async () => ({ transferId: 'fwd-3' }), getTransfer: async () => { throw new Error('network down') } }) })
  const saved = await submitTransfer(env, quote)
  const result = await runTransfer(env, saved.id)
  assert.equal(result.status, 'forwarding')
})

await Promise.all(results)
console.log(`\n${passed} passed, ${failed} failed.`)
process.exit(failed === 0 ? 0 : 1)
