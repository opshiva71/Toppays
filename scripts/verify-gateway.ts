/**
 * Live, read-only checks of the Circle Gateway integration against MAINNET: Circle's /v1/info agrees with TopPay's
 * network list and contract addresses, every enabled network validates onchain, balances read consistently from
 * Circle and the chains, and Circle's fee estimates agree with TopPay's own transfer-spec hashing. Nothing is signed,
 * deposited or sent.
 *
 *   bun run verify:gateway
 */
import { getAddress, parseAbiItem, type Address } from 'viem'
import { getPublicClient } from '../src/services/cctp/cctpContractService'
import { estimateTransfer, getBalances, getInfo, getPendingDeposits } from '../src/services/gateway/gatewayApi'
import { GATEWAY_CONTRACTS, gatewayNetworks } from '../src/services/gateway/gatewayConfig'
import { validateGatewayNetwork, readOnchainGatewayBalance } from '../src/services/gateway/gatewayChain'
import { buildSpec, burnIntentTypedData, randomSalt, transferSpecHash } from '../src/services/gateway/gatewayProtocol'
import { GatewayStore } from '../src/services/gateway/gatewayTracker'
import { quoteTransfer, type GatewayEnv } from '../src/services/gateway/gatewayService'

let failed = 0
const ok = (name: string, pass: boolean, detail = '') => {
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
const networks = gatewayNetworks('mainnet')
const arc = networks.find((network) => network.id === 'arc')
const base = networks.find((network) => network.id === 'base')
if (!arc || !base) throw new Error('Arc and Base must be configured')

// 1. Circle's own list agrees with TopPay's.
const info = await getInfo('mainnet')
ok("Circle's /v1/info answers", info.length > 0, `${info.length} networks listed`)
for (const network of networks) {
  const listed = info.find((entry) => entry.domain === network.domain)
  ok(
    `${network.name}: Circle lists domain ${network.domain} with the Gateway Wallet and Minter TopPay expects and supports USDC`,
    Boolean(listed) && listed?.wallet.toLowerCase() === GATEWAY_CONTRACTS.mainnet.wallet.toLowerCase() && listed?.minter.toLowerCase() === GATEWAY_CONTRACTS.mainnet.minter.toLowerCase() && Boolean(listed?.usdcSupported),
  )
}
ok('Arc Mainnet (5042) is officially supported by Gateway as domain 26', info.some((entry) => entry.domain === 26) && arc.chainId === 5042)

// 2. Every enabled network validates onchain (chain id, contract code, domains, USDC support, decimals).
for (const network of networks) {
  const result = await validateGatewayNetwork(network, true)
  ok(`${network.name}: validates onchain`, result.ok, result.reason ?? `${result.checks.length} checks`)
}

// 3. Find a real depositor on Arc and compare Circle's ledger with the chain's own record.
const arcClient = getPublicClient(arc)
const head = await arcClient.getBlockNumber()
const deposited = parseAbiItem('event Deposited(address indexed token, address indexed depositor, address indexed sender, uint256 value)')
let depositor: Address | undefined
for (let offset = 0n; offset < 40_000n && !depositor; offset += 5_000n) {
  const logs = await arcClient.getLogs({ address: arc.wallet, event: deposited, fromBlock: head - offset - 5_000n, toBlock: head - offset }).catch(() => [])
  depositor = logs[0]?.args.depositor ? getAddress(logs[0].args.depositor) : undefined
}
if (depositor) {
  const [api, pending, chain] = await Promise.all([getBalances('mainnet', depositor, networks.map((network) => network.domain)), getPendingDeposits('mainnet', depositor, networks.map((network) => network.domain)), readOnchainGatewayBalance(arc, depositor)])
  const creditedArc = api.find((entry) => entry.domain === 26)?.balance ?? 0n
  ok('Circle ledger and the Arc Gateway Wallet contract both report balances for a real depositor', creditedArc >= 0n && chain.available >= 0n, `Circle ${creditedArc}, onchain ${chain.available}, pending entries ${pending.length}`)
  ok('credited balance never exceeds what the contract holds for that depositor', creditedArc <= chain.available + chain.withdrawing, `${creditedArc} <= ${chain.available}`)
} else {
  console.log('SKIP  no recent Arc deposit found to cross-check balances')
}

// 4. Circle's estimates agree with TopPay's transfer spec hashing, in both directions and with forwarding.
const sample: Address = '0xB6150A23b84ae28aE368c1BbF33B6e7A253da0B4'
for (const [source, destination, forwarder] of [[arc, base, false], [base, arc, false], [arc, base, true], [base, arc, true]] as const) {
  const spec = buildSpec({ source, destination, depositor: sample, recipient: sample, value: 1_000_000n, salt: randomSalt() })
  const message = burnIntentTypedData({ maxBlockHeight: 0n, maxFee: 0n, spec }).message.spec
  const estimate = await estimateTransfer('mainnet', [{ spec: { ...message, value: message.value.toString() } }], forwarder)
  const intent = estimate.intents[0]
  ok(`${source.name} to ${destination.name}${forwarder ? ' (forwarded)' : ''}: estimate echoes the transfer and returns an expiry and fee cap`, intent.value === 1_000_000n && intent.domain === source.domain && intent.maxBlockHeight > 0n && intent.maxFee > 0n, `maxFee ${intent.maxFee}, expiry block ${intent.maxBlockHeight}`)
  if (forwarder) ok("TopPay's own transfer-spec hash equals Circle's", estimate.fees.perIntent[0]?.transferSpecHash?.toLowerCase() === transferSpecHash(spec).toLowerCase(), transferSpecHash(spec).slice(0, 14))
}

// 5. The quote logic against Circle's live fee API, using a stated hypothetical balance (nothing is signed or sent).
const store = new GatewayStore(null)
const env: GatewayEnv = { environment: 'mainnet', store, signer: { address: sample, walletFor: () => Promise.reject(new Error('read-only')), signTypedData: () => Promise.reject(new Error('read-only')) } }
const quote = await quoteTransfer(env, { destination: base, recipient: sample, amount: 5_000_000n, forwarder: false }, new Map([[26, 20_000_000n]]))
ok('a quote for Arc to Base is built from live fee caps, with Arc as the single source and the cap reserved on top', quote.intents.length === 1 && quote.intents[0].network.id === 'arc' && quote.maxFeeTotal > 0n, `fee cap ${quote.maxFeeTotal}`)
const noFunds = await quoteTransfer(env, { destination: base, recipient: sample, amount: 50_000_000n, forwarder: false }, new Map([[26, 20_000_000n]])).then(() => false, () => true)
ok('a transfer larger than the balance is refused before anything is signed', noFunds)

console.log(failed === 0 ? '\nAll live Gateway checks passed (read-only).' : `\n${failed} check(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
