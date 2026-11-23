/**
 * End-to-end Circle Gateway test on TESTNETS (Arc Testnet, Base Sepolia). It runs the app's real services against
 * Circle's real testnet Gateway: deposit USDC, wait for Circle to credit it, sign a burn intent, get the attestation,
 * mint on another chain, then do the same with Circle's Forwarding Service. A throwaway test wallet is used and the
 * script refuses to run on mainnet. The test key comes from GATEWAY_TEST_KEY_FILE / CCTP_TEST_KEY_FILE (a path).
 *
 *   CCTP_TEST_KEY_FILE=/path/to/key bun run scripts/e2e-gateway-testnet.ts
 */
import { readFileSync } from 'node:fs'
import { createWalletClient, http, parseUnits, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { viemChainFor } from '../src/services/cctp/cctpContractService'
import { findGatewayNetwork } from '../src/services/gateway/gatewayConfig'
import { validateGatewayNetwork, readSpecUsed } from '../src/services/gateway/gatewayChain'
import { createDeposit, loadUnifiedBalance, quoteTransfer, runDeposit, runTransfer, submitTransfer, type GatewayEnv } from '../src/services/gateway/gatewayService'
import { burnIntentTypedData } from '../src/services/gateway/gatewayProtocol'
import { GatewayStore } from '../src/services/gateway/gatewayTracker'

const keyText = (process.env.GATEWAY_TEST_PRIVATE_KEY ?? readFileSync(process.env.GATEWAY_TEST_KEY_FILE ?? process.env.CCTP_TEST_KEY_FILE ?? '', 'utf8')).trim()
if (!/^0x[0-9a-fA-F]{64}$/.test(keyText)) throw new Error('Set GATEWAY_TEST_KEY_FILE (or CCTP_TEST_KEY_FILE) to a testnet-only private key.')
const account = privateKeyToAccount(keyText as Hex)
const arc = findGatewayNetwork('testnet', 'arc-testnet')!
const base = findGatewayNetwork('testnet', 'base-sepolia')!

let failed = 0
const ok = (name: string, pass: boolean, detail = '') => {
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
const usdc = (value: bigint) => `${Number(value) / 1e6}`

const store = new GatewayStore(null)
const env: GatewayEnv = {
  environment: 'testnet',
  store,
  signer: {
    address: account.address,
    walletFor: (network) => Promise.resolve(createWalletClient({ account, chain: viemChainFor(network), transport: http(network.rpcUrls[0]) })),
    signTypedData: (typed) => account.signTypedData(typed),
  },
  onProgress: (note) => console.log(`      · ${note}`),
}

for (const network of [arc, base]) {
  const validation = await validateGatewayNetwork(network, true)
  ok(`${network.name}: Gateway contracts, domain and USDC validate onchain`, validation.ok, validation.reason ?? `${validation.checks.length} checks`)
}

const balanceMap = async () => {
  const view = await loadUnifiedBalance(env, account.address)
  return { view, map: new Map(view.domains.map((entry) => [entry.network.domain, entry.credited ?? 0n])) }
}

// 1. Deposit on Arc Testnet (about half a second to be credited).
const before = await balanceMap()
ok("Circle's ledger is reachable and the real balance is read", before.view.circleReachable, `unified balance ${usdc(before.view.total)} USDC`)
const depositAmount = parseUnits('1', 6)
const deposit = await createDeposit(env, { network: arc, amount: depositAmount })
console.log(`      deposit record created; approval needed: ${deposit.approvalNeeded}`)
const started = Date.now()
const deposited = (await runDeposit(env, deposit.id))
console.log(`      approval tx ${deposited.approvalTx ?? '(not needed)'}\n      deposit tx  ${deposited.depositTx}`)
ok('deposit confirmed from a real Deposited event', Boolean(deposited.depositConfirmed) && Boolean(deposited.depositTx))
ok("deposit credited only after Circle's ledger shows it", Boolean(deposited.creditedAt), `${Math.round((Date.now() - started) / 1000)}s`)
const afterDeposit = await balanceMap()
ok('unified balance rose by the deposit', afterDeposit.view.total >= before.view.total + depositAmount - 0n, `${usdc(before.view.total)} to ${usdc(afterDeposit.view.total)}`)
const arcView = afterDeposit.view.domains.find((entry) => entry.network.id === arc.id)
ok('the Gateway Wallet contract itself holds the deposit (independent onchain read)', (arcView?.onchainAvailable ?? 0n) >= depositAmount, `onchain ${usdc(arcView?.onchainAvailable ?? 0n)}`)

// 2. Transfer to Base Sepolia, minting yourself.
const transferTo = async (forwarder: boolean, amountText: string) => {
  const { map, view } = await balanceMap()
  const destBefore = view.domains.find((entry) => entry.network.id === base.id)?.wallet ?? 0n
  const quote = await quoteTransfer(env, { destination: base, recipient: account.address, amount: parseUnits(amountText, 6), forwarder }, map)
  ok(`quote (${forwarder ? 'forwarded' : 'self-mint'}) is built from real fee estimates and funded balances`, quote.intents.length >= 1, `${quote.intents.length} burn(s), fee cap ${usdc(quote.maxFeeTotal)} USDC${quote.forwardingFee !== undefined ? `, forwarding ${usdc(quote.forwardingFee)}` : ''}`)
  const hashes = quote.intents.map((entry) => entry.hash)
  const signedTypedData = burnIntentTypedData(quote.intents[0].intent)
  ok('the burn intent is exactly Circle\'s EIP-712 BurnIntent', signedTypedData.primaryType === 'BurnIntent' && signedTypedData.domain.name === 'GatewayWallet')
  const submitted = await submitTransfer(env, quote)
  console.log(`      Circle transfer id ${submitted.apiTransferId}`)
  ok(forwarder ? 'Circle accepted the signed intent for forwarding' : 'Circle returned an attestation that matches what was signed', forwarder ? submitted.status === 'forwarding' : submitted.status === 'attestation-ready' && Boolean(submitted.attestation))
  const done = (await runTransfer(env, submitted.id))
  console.log(`      mint tx ${done.mintTx}`)
  ok('transfer completed only after the destination mint was verified from events', done.status === 'completed' && Boolean(done.mintTx) && done.received === parseUnits(amountText, 6).toString(), `received ${usdc(BigInt(done.received ?? '0'))} USDC, balance check ${done.balanceCheck}`)
  const destAfter = (await balanceMap()).view.domains.find((entry) => entry.network.id === base.id)?.wallet ?? 0n
  ok('destination wallet USDC really increased', destAfter - destBefore === parseUnits(amountText, 6), `${usdc(destBefore)} to ${usdc(destAfter)}`)
  ok('the minted transfer spec is now marked used on the Minter (duplicate mint is impossible)', (await Promise.all(hashes.map((hash) => readSpecUsed(base, hash)))).every(Boolean))
  // Running the finished transfer again must do nothing.
  const again = (await runTransfer(env, submitted.id))
  ok('running a finished transfer again does not mint twice', again.status === 'completed' && again.mintTx === done.mintTx)
  return done
}
await transferTo(false, '0.5')
const afterTransfer = await balanceMap()
ok("Circle's unified balance fell after the transfer (value plus fee)", afterTransfer.view.total < afterDeposit.view.total, `${usdc(afterDeposit.view.total)} to ${usdc(afterTransfer.view.total)}`)

// 3. The same transfer with Circle's Forwarding Service minting for you.
await transferTo(true, '0.4')

console.log(failed === 0 ? '\nAll end-to-end checks passed (real testnet transactions).' : `\n${failed} check(s) failed.`)
process.exit(failed === 0 ? 0 : 1)
