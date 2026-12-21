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
import { createWalletClient, erc20Abi, http, parseUnits, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { findNetwork, type CctpNetwork } from '../src/services/cctp/cctpConfig'
import { getFeeTiers, maxFeeForForwarding } from '../src/services/cctp/cctpAttestationService'
import { FORWARDING_HOOK_DATA, TOKEN_MESSENGER_V2_ABI, addressToBytes32, getPublicClient, readNonceUsed, readUsdcBalance, viemChainFor } from '../src/services/cctp/cctpContractService'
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

const walletRequests: string[] = []
const tracker = new TransferTracker(null)
const env: BridgeEnv = {
  environment: 'testnet',
  tracker,
  signer: {
    address: account.address,
    walletFor: (network) => {
      walletRequests.push(network.id)
      return Promise.resolve(createWalletClient({ account, chain: viemChainFor(network), transport: http(network.rpcUrls[0]) }))
    },
  },
  onProgress: (note) => console.log(`      · ${note}`),
}

async function bridge(source: CctpNetwork, destination: CctpNetwork, amountText: string, speed: 'standard' | 'fast', forward = false) {
  walletRequests.length = 0
  const amount = parseUnits(amountText, 6)
  const destBefore = await readUsdcBalance(getPublicClient(destination), destination, account.address)
  const quote = await quoteTransfer(env, { source, destination, amount, recipient: account.address, speed, forward })
  ok(`quote ${source.name} to ${destination.name} (${speed}${forward ? ', Circle forwards' : ''}) is allowed`, quote.verdict.ok, quote.verdict.reasons.join('; ') || `balance ${formatUsdc(quote.balance)}, approval needed ${quote.approvalNeeded}, maxFee ${quote.maxFee}`)
  if (!quote.verdict.ok) return null
  const record = createTransferRecord(env, quote)
  const started = Date.now()
  const done = await advanceTransfer(env, record.id)
  const seconds = Math.round((Date.now() - started) / 1000)
  ok('transfer completed only after a verified destination mint', statusOf(done) === 'completed' && done.mintConfirmed && Boolean(done.mintTx), `${seconds}s`)
  if (!done.mintConfirmed) console.log(`      debug: executedElsewhere=${done.executedElsewhere} mintTxHint=${done.mintTxHint} forwardFailed=${done.forwardFailed} note=${done.note}`)
  if (forward) {
    if (!done.mintTx) return done
    const destinationReceipt = await getPublicClient(destination).getTransactionReceipt({ hash: done.mintTx })
    ok('Forwarding Service: Circle minted (marked forwarded, minted by another address, no wallet request on the destination)', done.forwarded === true && destinationReceipt.from.toLowerCase() !== account.address.toLowerCase() && !walletRequests.includes(destination.id), `minter ${destinationReceipt.from}, wallet requests: ${walletRequests.join(',')}`)
    console.log(`      quoted forwarding fee ${formatUsdc(quote.forwardFee ?? 0n)}, maxFee ${formatUsdc(BigInt(done.maxFee))}, fee collected ${formatUsdc(BigInt(done.feeCollected ?? '0'))}, received ${formatUsdc(BigInt(done.received ?? '0'))}`)
    ok('the fee Circle collected is within the maxFee the user allowed, and covers the forwarding fee', BigInt(done.feeCollected ?? '0') <= BigInt(done.maxFee) && BigInt(done.feeCollected ?? '0') >= (quote.forwardFee ?? 0n))
  }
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

const only = process.env.E2E_ONLY
const onlyForward = only === 'forward' || only === 'fallback'

// 2. Arc Testnet to Base Sepolia (Standard Transfer: Arc finalizes in about a second).
console.log('\n--- Arc Testnet to Base Sepolia, 1 USDC, standard ---')
const first = onlyForward ? null : await bridge(arc, base, '1', 'standard')

// 3. Duplicate protection: trying to run the finished transfer again does nothing, and a second burn is impossible.
if (first) {
  const again = await advanceTransfer(env, first.id)
  ok('running a completed transfer again sends nothing', again.mintTx === first.mintTx && again.burnTx === first.burnTx)
  const tracked = await trackExistingBurn(env, { source: arc, txHash: first.burnTx as Hex })
  ok('tracking the same burn hash returns the existing record (no duplicate)', tracked.id === first.id)
}

// 4. Base Sepolia to Arc Testnet (Fast Transfer).
if (!onlyForward) {
  console.log('\n--- Base Sepolia to Arc Testnet, 1 USDC, fast ---')
  await bridge(base, arc, '1', 'fast')
}

// 6. Manual-mint fallback, on the real chains and with nothing stubbed: a burn that carries Circle's forwarding hook but
//    can only be executed by this wallet (destinationCaller = the wallet), so Circle's forwarder cannot mint it. Circle
//    reports nothing for it (no forward state), the app waits, hands the mint to the user without opening the wallet, and
//    the user's own mint is then verified onchain.
async function fallback() {
  console.log('\n--- Arc Testnet to Base Sepolia, forwarded burn that Circle cannot execute: the user mints by hand ---')
  walletRequests.length = 0
  const amount = parseUnits('1', 6)
  const arcClient = getPublicClient(arc)
  const arcWallet = createWalletClient({ account, chain: viemChainFor(arc), transport: http(arc.rpcUrls[0]) })
  const tiers = await getFeeTiers('testnet', arc.domain, base.domain, undefined, true)
  const maxFee = maxFeeForForwarding(amount, tiers, 'standard')
  const allowance = await arcClient.readContract({ address: arc.usdc, abi: erc20Abi, functionName: 'allowance', args: [account.address, arc.tokenMessenger] })
  if (allowance < amount) await arcClient.waitForTransactionReceipt({ hash: await arcWallet.writeContract({ address: arc.usdc, abi: erc20Abi, functionName: 'approve', args: [arc.tokenMessenger, amount] }) })
  const burnHash = await arcWallet.writeContract({
    address: arc.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'depositForBurnWithHook',
    args: [amount, base.domain, addressToBytes32(account.address), arc.usdc, addressToBytes32(account.address), maxFee, 2000, FORWARDING_HOOK_DATA],
  })
  await arcClient.waitForTransactionReceipt({ hash: burnHash })
  console.log(`      burn tx ${burnHash}`)
  const tracked = await trackExistingBurn(env, { source: arc, txHash: burnHash })
  ok('the app recognises the forwarding hook on a burn it did not create', tracked.forward === true)
  const waiting = await advanceTransfer({ ...env, forwardTimeoutMs: 30_000, pollMs: 3_000 }, tracked.id)
  console.log(`      forwardFailed=${waiting.forwardFailed} note=${waiting.note ?? ''}`)
  ok('Circle did not mint it: the transfer was handed to the user and the wallet was NOT asked to mint on its own', waiting.forwardFailed === true && !waiting.mintConfirmed && !walletRequests.includes(base.id), `wallet requests: ${walletRequests.join(',') || 'none'}`)
  const done = await advanceTransfer(env, tracked.id)
  ok('after the user continues, their wallet signs the destination mint and it is verified onchain', done.mintConfirmed === true && done.forwarded !== true && walletRequests.includes(base.id) && Boolean(done.mintTx), `wallet requests: ${walletRequests.join(',')}`)
  if (!done.mintTx) return
  const receipt = await getPublicClient(base).getTransactionReceipt({ hash: done.mintTx })
  ok('the mint transaction was sent by the user’s own wallet', receipt.from.toLowerCase() === account.address.toLowerCase())
  ok('received amount plus fee equals the burn', BigInt(done.received ?? '0') + BigInt(done.feeCollected ?? '0') === amount, `received ${formatUsdc(BigInt(done.received ?? '0'))}, fee ${formatUsdc(BigInt(done.feeCollected ?? '0'))}`)
  ok('message nonce is now used (a second mint is impossible)', await readNonceUsed(getPublicClient(base), base, done.eventNonce as Hex))
  const before = walletRequests.length
  const again = await advanceTransfer(env, tracked.id)
  ok('running the finished transfer again sends nothing', again.mintTx === done.mintTx && walletRequests.length === before)
}
if (only === 'fallback') {
  await fallback()
  console.log(failed === 0 ? '\nAll end-to-end checks passed.' : `\n${failed} check(s) failed.`)
  process.exit(failed === 0 ? 0 : 1)
}

// 5. Circle Forwarding Service: Circle mints on the destination, so no destination transaction is signed by the wallet.
console.log('\n--- Arc Testnet to Base Sepolia, 1 USDC, standard, Circle forwards the mint ---')
await bridge(arc, base, '1', 'standard', true)
console.log('\n--- Base Sepolia to Arc Testnet, 1 USDC, fast, Circle forwards the mint ---')
await bridge(base, arc, '1', 'fast', true)

if (!onlyForward) await fallback()

console.log(failed === 0 ? '\nAll end-to-end checks passed.' : `\n${failed} check(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
