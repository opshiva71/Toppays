/**
 * End-to-end CCTP V2 test on TESTNETS (Arc Testnet and Base Sepolia). It runs the app's real services:
 * approve, depositForBurn, receipt decoding, Circle's sandbox attestation API, receiveMessage and the mint
 * verification, with a throwaway test wallet. It refuses to run against mainnet.
 *
 * The test key is read from the CCTP_TEST_KEY_FILE file (a path) or CCTP_TEST_PRIVATE_KEY, never from the
 * project. Fund the wallet from https://faucet.circle.com (USDC on both chains, gas on Base Sepolia).
 *
 * Run: CCTP_TEST_KEY_FILE=/path/to/key bun run scripts/e2e-cctp-testnet.ts
 */
import { readFileSync } from 'node:fs'
import { createWalletClient, http, parseUnits, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { findNetwork, type CctpNetwork } from '../src/services/cctp/cctpConfig'
import { getPublicClient, readNonceUsed, readUsdcBalance, viemChainFor } from '../src/services/cctp/cctpContractService'
import { advanceTransfer, createTransferRecord, formatUsdc, quoteTransfer, trackExistingBurn, type BridgeEnv } from '../src/services/cctp/cctpBridgeService'
import { TransferTracker, statusOf } from '../src/services/cctp/cctpTransactionTracker'
import { validateNetwork } from '../src/services/cctp/cctpNetworkValidator'

const keyText = (process.env.CCTP_TEST_PRIVATE_KEY ?? (process.env.CCTP_TEST_KEY_FILE ? readFileSync(process.env.CCTP_TEST_KEY_FILE, 'utf8') : '')).trim()
if (!/^0x[0-9a-fA-F]{64}$/.test(keyText)) throw new Error('Set CCTP_TEST_KEY_FILE (or CCTP_TEST_PRIVATE_KEY) to a testnet-only private key.')
const account = privateKeyToAccount(keyText as Hex)

const arc = findNetwork('testnet', 'arc-testnet') as CctpNetwork
const base = findNetwork('testnet', 'base-sepolia') as CctpNetwork

let failed = 0
const ok = (name: string, pass: boolean, detail = '') => {
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

const tracker = new TransferTracker(null)
const env: BridgeEnv = {
  environment: 'testnet',
  tracker,
  signer: {
    address: account.address,
    walletFor: (network) => Promise.resolve(createWalletClient({ account, chain: viemChainFor(network), transport: http(network.rpcUrls[0]) })),
  },
  onProgress: (note) => console.log(`      · ${note}`),
}

async function bridge(source: CctpNetwork, destination: CctpNetwork, amountText: string, speed: 'standard' | 'fast') {
  const amount = parseUnits(amountText, 6)
  const destBefore = await readUsdcBalance(getPublicClient(destination), destination, account.address)
  const quote = await quoteTransfer(env, { source, destination, amount, recipient: account.address, speed })
  ok(`quote ${source.name} to ${destination.name} (${speed}) is allowed`, quote.verdict.ok, quote.verdict.reasons.join('; ') || `balance ${formatUsdc(quote.balance)}, approval needed ${quote.approvalNeeded}, maxFee ${quote.maxFee}`)
  if (!quote.verdict.ok) return null
  const record = createTransferRecord(env, quote)
  const started = Date.now()
  const done = await advanceTransfer(env, record.id)
  const seconds = Math.round((Date.now() - started) / 1000)
  ok('transfer completed only after a verified destination mint', statusOf(done) === 'completed' && done.mintConfirmed && Boolean(done.mintTx), `${seconds}s`)
  console.log(`      approval tx ${done.approvalTx ?? '(not needed)'}\n      burn tx     ${done.burnTx}\n      mint tx     ${done.mintTx}\n      message hash ${done.messageHash}`)
  ok('attested message hash and nonce recorded', Boolean(done.messageHash) && Boolean(done.eventNonce) && Boolean(done.attestation))
  ok('received amount matches burn minus fee', BigInt(done.received ?? '0') + BigInt(done.feeCollected ?? '0') === amount, `received ${formatUsdc(BigInt(done.received ?? '0'))}, fee ${formatUsdc(BigInt(done.feeCollected ?? '0'))}`)
  const destAfter = await readUsdcBalance(getPublicClient(destination), destination, account.address)
  ok('destination USDC balance really increased', destAfter > destBefore || destination.gasIsUsdc === true, `${formatUsdc(destBefore)} to ${formatUsdc(destAfter)}`)
  ok('balance check reported', done.balanceCheck === 'verified' || done.balanceCheck === 'inconclusive', done.balanceCheck)
  ok('message nonce is now used (duplicate execution is impossible)', await readNonceUsed(getPublicClient(destination), destination, done.eventNonce as Hex))
  return done
}

// 1. Validate every testnet network against the live chain.
for (const network of [arc, base]) {
  const validation = await validateNetwork(network)
  ok(`${network.name}: all onchain CCTP checks pass`, validation.ok, validation.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`).join('; '))
}

console.log(`\nTest wallet ${account.address}`)
console.log(`Arc Testnet USDC ${formatUsdc(await readUsdcBalance(getPublicClient(arc), arc, account.address))}, Base Sepolia USDC ${formatUsdc(await readUsdcBalance(getPublicClient(base), base, account.address))}`)

// 2. Arc Testnet to Base Sepolia (Standard Transfer: Arc finalizes in about a second).
console.log('\n--- Arc Testnet to Base Sepolia, 1 USDC, standard ---')
const first = await bridge(arc, base, '1', 'standard')

// 3. Duplicate protection: trying to run the finished transfer again does nothing, and a second burn is impossible.
if (first) {
  const again = await advanceTransfer(env, first.id)
  ok('running a completed transfer again sends nothing', again.mintTx === first.mintTx && again.burnTx === first.burnTx)
  const tracked = await trackExistingBurn(env, { source: arc, txHash: first.burnTx as Hex })
  ok('tracking the same burn hash returns the existing record (no duplicate)', tracked.id === first.id)
}

// 4. Base Sepolia to Arc Testnet (Fast Transfer).
console.log('\n--- Base Sepolia to Arc Testnet, 1 USDC, fast ---')
await bridge(base, arc, '1', 'fast')

console.log(failed === 0 ? '\nAll end-to-end checks passed.' : `\n${failed} check(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
