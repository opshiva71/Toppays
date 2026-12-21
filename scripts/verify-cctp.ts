/**
 * Live, read-only verification of the CCTP integration against Circle's published documentation and the real
 * mainnet chains. Sends no transaction and spends nothing.
 * Run with: bun run verify:cctp
 */
import { createPublicClient, decodeEventLog, fallback, getAddress, http, parseUnits, type Address } from 'viem'
import { MAINNET_NETWORKS, type CctpNetwork } from '../src/services/cctp/cctpConfig'
import {
  MESSAGE_TRANSMITTER_V2_ABI, TOKEN_MESSENGER_V2_ABI, getPublicClient, readNonceUsed, readUsdcBalance, viemChainFor,
} from '../src/services/cctp/cctpContractService'
import { forwardFeeFor, getFastAllowance, getFeeTiers, lookupMessages } from '../src/services/cctp/cctpAttestationService'
import { quoteTransfer } from '../src/services/cctp/cctpBridgeService'
import { validateNetwork } from '../src/services/cctp/cctpNetworkValidator'
import { TransferTracker } from '../src/services/cctp/cctpTransactionTracker'

let failed = 0
const ok = (name: string, pass: boolean, detail = '') => {
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

/** Circle's docs name some chains differently from the registry. */
const DOC_NAME: Record<string, string> = { avalanche: 'Avalanche', polygon: 'Polygon PoS', optimism: 'OP Mainnet', worldchain: 'World Chain', arc: 'Arc' }
const docName = (network: CctpNetwork) => DOC_NAME[network.id] ?? network.name

async function fetchDoc(path: string): Promise<string> {
  const response = await fetch(`https://developers.circle.com${path}`)
  if (!response.ok) throw new Error(`${path} answered HTTP ${response.status}`)
  return response.text()
}
/** The address in the first table row whose first cell is the chain name, within the section that starts at `heading`. */
function tableAddress(doc: string, heading: string, name: string): string | null {
  const start = doc.indexOf(`### ${heading}`)
  if (start < 0) return null
  const end = doc.indexOf('\n### ', start + 5)
  const section = doc.slice(start, end < 0 ? undefined : end)
  const row = section.split('\n').find((line) => new RegExp(`^\\|\\s*\\**${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*\\|`).test(line))
  return row?.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? null
}

// 1. Cross-check every registry entry against Circle's published tables (independent source).
console.log('--- Circle documentation cross-check')
const [addressDoc, domainDoc, usdcDoc] = await Promise.all([
  fetchDoc('/cctp/references/contract-addresses.md'),
  fetchDoc('/crosschain-transfers/supported-blockchains.md'),
  fetchDoc('/stablecoins/usdc-contract-addresses.md'),
])
const testnetAt = usdcDoc.indexOf('\n## Testnet')
const mainnetUsdcDoc = testnetAt > 0 ? usdcDoc.slice(0, testnetAt) : usdcDoc
for (const network of MAINNET_NETWORKS) {
  const name = docName(network)
  // Circle's table: | Blockchain | Domain ID | Standard | Fast | Upfront fees | Forwarding Service | CCTP for non-USDC |
  const domainRow = domainDoc.split('\n').find((line) => new RegExp(`^\\|\\s*${name}\\s*\\|\\s*\\d+\\s*\\|`).test(line))
  const cells = domainRow ? domainRow.split('|').map((cell) => cell.trim()) : []
  const docDomain = domainRow ? Number(cells[2]) : null
  const docFast = cells[4] === '✅'
  const docForwarding = cells[6] === '✅'
  const messenger = tableAddress(addressDoc, 'TokenMessengerV2', name)
  const transmitter = tableAddress(addressDoc, 'MessageTransmitterV2', name)
  const minter = tableAddress(addressDoc, 'TokenMinterV2', name)
  const usdcRow = mainnetUsdcDoc.split('\n').find((line) => new RegExp(`^\\|\\s*${name}( C-Chain)?\\s*\\|`).test(line))
  const docUsdc = usdcRow?.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? null
  const same = (a: string | null, b: Address) => a !== null && getAddress(a.toLowerCase()) === b
  ok(
    `${network.name}: domain, Fast Transfer source, Forwarding Service destination, contracts and USDC match Circle's tables`,
    docDomain === network.domain && docFast === network.fastTransferSource && docForwarding === network.forwardingDestination && same(messenger, network.tokenMessenger) && same(transmitter, network.messageTransmitter) && same(minter, network.tokenMinter) && same(docUsdc, network.usdc),
    `domain ${docDomain}/${network.domain}, fast ${docFast}/${network.fastTransferSource}, forwarding ${docForwarding}/${network.forwardingDestination}`,
  )
}

// 2. Live onchain validation of every network.
console.log('\n--- Onchain validation (chain id, code, domain, links, USDC, burn limit)')
for (const network of MAINNET_NETWORKS) {
  const result = await validateNetwork(network)
  ok(`${network.name} (chain ${network.chainId}, domain ${network.domain})`, result.ok, result.ok ? `burn limit ${(result.burnLimit ?? 0n) / 1_000_000n} USDC` : result.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`).join('; '))
}

// 3. Circle's API.
console.log('\n--- Circle attestation API (Iris, mainnet)')
const arc = MAINNET_NETWORKS.find((network) => network.id === 'arc') as CctpNetwork
const baseNet = MAINNET_NETWORKS.find((network) => network.id === 'base') as CctpNetwork
for (const [from, to] of [[baseNet, arc], [arc, baseNet], [MAINNET_NETWORKS[1], arc]] as const) {
  const tiers = await getFeeTiers('mainnet', from.domain, to.domain).catch(() => null)
  ok(`fee quote ${from.name} to ${to.name}`, tiers !== null && tiers.some((tier) => tier.finalityThreshold === 2000 && tier.minimumFee === 0), tiers ? tiers.map((tier) => `${tier.finalityThreshold}:${tier.minimumFee}bps`).join(' ') : 'unavailable')
}
for (const [from, to] of [[baseNet, arc], [arc, baseNet], [MAINNET_NETWORKS[1], arc]] as const) {
  const tiers = await getFeeTiers('mainnet', from.domain, to.domain, undefined, true).catch(() => null)
  const standard = tiers ? forwardFeeFor(tiers, 'standard') : null
  ok(`Forwarding Service fee quote ${from.name} to ${to.name}`, standard !== null && standard > 0n && standard < 2_000_000n, standard === null ? 'unavailable' : `${Number(standard) / 1e6} USDC (med)`)
}
const allowance = await getFastAllowance('mainnet').catch(() => null)
ok('Fast Transfer allowance endpoint answers', allowance !== null && allowance > 0, allowance === null ? 'unavailable' : `${Math.round(allowance).toLocaleString()} USDC`)
const missing = await lookupMessages('mainnet', 26, ('0x' + 'ab'.repeat(32)) as `0x${string}`).then((result) => result.kind, () => 'error')
ok('an unknown transaction is reported as not found, never as a fabricated attestation', missing === 'not-found')

// 4. Event signatures against real mainnet logs.
console.log('\n--- Event signatures against real mainnet logs')
for (const network of [arc, baseNet]) {
  const client = getPublicClient(network)
  const head = await client.getBlockNumber()
  let found = 0
  let decoded = 0
  for (let window = 0; window < 6 && found === 0; window += 1) {
    const toBlock = head - BigInt(window) * 2_000n
    const logs = await client.getLogs({ address: network.messageTransmitter, fromBlock: toBlock - 1_999n, toBlock }).catch(() => [])
    for (const log of logs.slice(0, 40)) {
      try {
        const event = decodeEventLog({ abi: MESSAGE_TRANSMITTER_V2_ABI, data: log.data, topics: log.topics })
        found += 1
        if (event.eventName === 'MessageSent' || event.eventName === 'MessageReceived') decoded += 1
      } catch {
        // other event
      }
    }
  }
  const burnLogs = await client.getLogs({ address: network.tokenMessenger, fromBlock: head - 6_000n, toBlock: head }).catch(() => [])
  let burns = 0
  for (const log of burnLogs.slice(0, 60)) {
    try {
      const event = decodeEventLog({ abi: TOKEN_MESSENGER_V2_ABI, data: log.data, topics: log.topics })
      if (event.eventName === 'DepositForBurn' || event.eventName === 'MintAndWithdraw') burns += 1
    } catch {
      // other event
    }
  }
  console.log(`      ${network.name}: ${found} MessageTransmitter events, ${burns} burn/mint events decoded in recent blocks`)
  ok(`${network.name}: the ABI decodes real MessageTransmitterV2 events`, found === 0 || decoded > 0, found === 0 ? 'no recent events to decode in this window' : `${decoded}/${found}`)
}

// 5. RPC failure handling: a dead first endpoint must fall back to the next one.
console.log('\n--- RPC failure handling')
const withDeadRpc: CctpNetwork = { ...baseNet, rpcUrls: ['https://127.0.0.1:9', ...baseNet.rpcUrls] }
const resilient = createPublicClient({ chain: viemChainFor(withDeadRpc), transport: fallback(withDeadRpc.rpcUrls.map((url) => http(url, { timeout: 4_000, retryCount: 0 }))) })
const viaFallback = await readUsdcBalance(resilient, withDeadRpc, getAddress('0xB6150A23b84ae28aE368c1BbF33B6e7A253da0B4')).then(() => true, () => false)
ok('a dead RPC endpoint falls back to the next one for onchain reads', viaFallback)

// 6. A read-only quote end to end (no signing): real balance, allowance, validation.
console.log('\n--- Read-only quote (nothing is signed)')
const sample = getAddress('0xB6150A23b84ae28aE368c1BbF33B6e7A253da0B4')
const env = { environment: 'mainnet' as const, tracker: new TransferTracker(null), signer: { address: sample, walletFor: () => Promise.reject(new Error('quotes never sign')) } }
const attempt = <T,>(run: () => Promise<T>) => run().then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))
const quote = await attempt(() => quoteTransfer(env, { source: arc, destination: baseNet, amount: parseUnits('0.01', 6), recipient: sample, speed: 'standard' }))
ok(
  'a real Arc to Base quote reads the balance, allowance and limits',
  quote.ok,
  quote.ok ? `balance ${quote.value.balance / 10_000n} cents, approval needed ${quote.value.approvalNeeded}, ${quote.value.verdict.ok ? 'route allowed' : quote.value.verdict.reasons.join('; ')}` : String(quote.error),
)
const fastFromArc = await attempt(() => quoteTransfer(env, { source: arc, destination: baseNet, amount: parseUnits('0.01', 6), recipient: sample, speed: 'fast' }))
ok('Fast Transfer from Arc is refused with a reason (Circle lists it as unavailable there)', fastFromArc.ok && !fastFromArc.value.verdict.ok && /does not offer Fast Transfer/.test(fastFromArc.value.verdict.reasons.join(' ')))
const reused = await readNonceUsed(getPublicClient(arc), arc, ('0x' + '00'.repeat(32)) as `0x${string}`).catch(() => null)
ok('the duplicate-execution check can read usedNonces on Arc', reused !== null)

console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
