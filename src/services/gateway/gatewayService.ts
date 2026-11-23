/**
 * The Gateway workflows: deposit USDC into the unified balance, then transfer (withdraw) it to any supported chain.
 * Each step is simulated before the wallet is asked, persisted as soon as a transaction hash exists, and verified
 * against the real receipt. A deposit is never "credited" and a transfer is never "completed" on the strength of a
 * transaction being sent: only Circle's ledger and the chain's own events decide.
 */

import { erc20Abi, getAddress, isAddress, zeroAddress, type Address, type Hash, type Hex, type PublicClient, type WalletClient } from 'viem'
import { getFees } from '../send'
import { viemChainFor } from '../cctp/cctpContractService'
import * as defaultApi from './gatewayApi'
import { GatewayApiError } from './gatewayApi'
import { GATEWAY_CONTRACTS, LARGE_AMOUNT_USDC, MAX_BURN_INTENTS, gatewayNetworks, type GatewayEnvironment, type GatewayNetwork } from './gatewayConfig'
import { clientFor, readAllowanceToWallet, readDenylisted, readSpecUsed, readWalletUsdc, validateGatewayNetwork } from './gatewayChain'
import { allocate, isFunded, type PlannedIntent } from './gatewayPlanner'
import {
  GATEWAY_MINTER_ABI,
  GATEWAY_WALLET_ABI,
  assertAttestationMatches,
  burnIntentTypedData,
  buildSpec,
  extractDeposit,
  extractMints,
  randomSalt,
  transferSpecHash,
  type BurnIntent,
} from './gatewayProtocol'
import { newGatewayId, type GatewayDeposit, type GatewayStore, type GatewayTransfer, type SavedIntent } from './gatewayTracker'

export interface GatewaySigner {
  address: Address
  /** A wallet client on the network (the wallet is switched there), for transactions. */
  walletFor(network: GatewayNetwork): Promise<WalletClient>
  /** Signs the burn intent typed data. The domain has no chain id, so the wallet may stay on any network. */
  signTypedData(typed: ReturnType<typeof burnIntentTypedData>): Promise<Hex>
}

export type GatewayApi = Pick<typeof defaultApi, 'getBalances' | 'getPendingDeposits' | 'estimateTransfer' | 'createTransfer' | 'getTransfer'>

export interface GatewayEnv {
  environment: GatewayEnvironment
  signer: GatewaySigner
  store: GatewayStore
  onProgress?: (note: string) => void
  api?: GatewayApi
  /** Tests inject fake chain clients. */
  clients?: (network: GatewayNetwork) => PublicClient
  /** Tests replace the live onchain network check. */
  validate?: (network: GatewayNetwork) => Promise<{ ok: boolean; reason?: string }>
  now?: () => number
  pollMs?: number
}

export class GatewayError extends Error {
  constructor(
    readonly stage: string,
    message: string,
    readonly retryable = true,
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

const apiOf = (env: GatewayEnv): GatewayApi => env.api ?? defaultApi
const clientOf = (env: GatewayEnv, network: GatewayNetwork): PublicClient => env.clients?.(network) ?? clientFor(network)
const nowOf = (env: GatewayEnv) => (env.now ?? Date.now)()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const networkById = (env: GatewayEnv, id: string): GatewayNetwork => {
  const network = gatewayNetworks(env.environment).find((candidate) => candidate.id === id)
  if (!network) throw new GatewayError('network', `${id} is not a Gateway network in TopPay.`, false)
  return network
}

function userMessage(error: unknown, stage: string): GatewayError {
  if (error instanceof GatewayError) return error
  if (error instanceof GatewayApiError) return new GatewayError(stage, error.message, error.retryable)
  const text = error instanceof Error ? `${error.message} ${(error as { shortMessage?: string }).shortMessage ?? ''}` : String(error)
  const lower = text.toLowerCase()
  const code = (error as { code?: number } | null)?.code
  if (code === 4001 || /user rejected|user denied|rejected the request|denied (message |transaction )?signature/.test(lower)) {
    return new GatewayError(stage, 'You rejected the request in your wallet. Nothing was sent.')
  }
  if (/insufficient funds|exceeds the balance/.test(lower)) return new GatewayError(stage, 'Your wallet cannot cover the network fee on this chain. Add some of its gas token and try again.')
  if (/transfer amount exceeds balance|exceeds balance|insufficient balance/.test(lower)) return new GatewayError(stage, 'Your USDC balance on this chain is lower than the amount.')
  if (/did not switch|chain mismatch|wallet_switchethereumchain/.test(lower)) return new GatewayError(stage, error instanceof Error ? error.message : 'Switch your wallet to the right network and try again.')
  if (/rate limit|timeout|timed out|http request failed|failed to fetch/.test(lower)) return new GatewayError(stage, 'A network request failed. Nothing was lost; try again in a moment.')
  return new GatewayError(stage, `Something went wrong (${text.replace(/\s+/g, ' ').slice(0, 140)}). Nothing is reported as done unless it is confirmed onchain.`)
}

async function feeOverrides(network: GatewayNetwork): Promise<{ maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }> {
  if (network.environment === 'mainnet' && network.id === 'arc') return getFees()
  return {}
}

function withoutAccount<T extends { account: unknown }>(params: T): Omit<T, 'account'> {
  const rest: Partial<T> = { ...params }
  delete rest.account
  return rest as Omit<T, 'account'>
}

/* ============================== unified balance ============================== */

export interface DomainView {
  network: GatewayNetwork
  /** Circle's credited, spendable balance for this chain, or undefined if Circle could not be read. */
  credited?: bigint
  /** What the Gateway Wallet contract itself holds for you here (read from the chain). */
  onchainAvailable?: bigint
  onchainWithdrawing?: bigint
  /** Deposits the chain has seen that Circle has not credited yet. */
  pending: bigint
  pendingCount: number
  /** Your own USDC on this chain, not yet deposited. */
  wallet?: bigint
  error?: string
}

export interface UnifiedBalance {
  total: bigint
  pendingTotal: bigint
  domains: DomainView[]
  circleReachable: boolean
  readAt: number
}

/** The real, current balances: Circle's ledger, the Gateway Wallet contracts, and the user's own wallets. */
export async function loadUnifiedBalance(env: GatewayEnv, owner: Address): Promise<UnifiedBalance> {
  const networks = gatewayNetworks(env.environment)
  const domains = networks.map((network) => network.domain)
  const api = apiOf(env)
  const [balances, pending] = await Promise.all([api.getBalances(env.environment, owner, domains).then((value) => ({ value }), (error: unknown) => ({ error })), api.getPendingDeposits(env.environment, owner, domains).then((value) => ({ value }), (error: unknown) => ({ error }))])
  const views = await Promise.all(
    networks.map(async (network): Promise<DomainView> => {
      const credited = 'value' in balances ? balances.value.find((entry) => entry.domain === network.domain)?.balance : undefined
      const waiting = 'value' in pending ? pending.value.filter((entry) => entry.domain === network.domain) : []
      const view: DomainView = { network, credited, pending: waiting.reduce((sum, entry) => sum + entry.amount, 0n), pendingCount: waiting.length }
      try {
        const client = clientOf(env, network)
        const [available, withdrawing, wallet] = await Promise.all([
          client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'availableBalance', args: [network.usdc, owner] }),
          client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'withdrawingBalance', args: [network.usdc, owner] }),
          client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
        ])
        view.onchainAvailable = available
        view.onchainWithdrawing = withdrawing
        view.wallet = wallet
      } catch (error) {
        view.error = error instanceof Error ? error.message.slice(0, 100) : 'Could not read this chain'
      }
      return view
    }),
  )
  const total = views.reduce((sum, view) => sum + (view.credited ?? 0n), 0n)
  return { total, pendingTotal: views.reduce((sum, view) => sum + view.pending, 0n), domains: views, circleReachable: 'value' in balances, readAt: nowOf(env) }
}

/* ================================== deposit ================================== */

export interface DepositRequest {
  network: GatewayNetwork
  /** USDC base units. */
  amount: bigint
}

/** Checks everything that can be checked before any wallet prompt, then saves the deposit record. */
export async function createDeposit(env: GatewayEnv, request: DepositRequest): Promise<GatewayDeposit> {
  const { network, amount } = request
  const owner = env.signer.address
  if (amount <= 0n) throw new GatewayError('deposit', 'Enter an amount greater than zero.', false)
  const validation = await (env.validate ?? validateGatewayNetwork)(network)
  if (!validation.ok) throw new GatewayError('deposit', `Gateway is not available on ${network.name} right now (${validation.reason}). Nothing was sent.`, false)
  const [balance, allowance, denylisted] = await Promise.all([readWalletUsdc(network, owner, clientOf(env, network)), readAllowanceToWallet(network, owner, clientOf(env, network)), readDenylisted(network, owner, clientOf(env, network)).catch(() => false)])
  if (denylisted) throw new GatewayError('deposit', 'Gateway has blocked this address, so it cannot deposit.', false)
  if (balance < amount) throw new GatewayError('deposit', `You have ${(Number(balance) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 })} USDC on ${network.name}, which is less than the amount.`, false)
  let baseline: bigint | undefined
  try {
    baseline = (await apiOf(env).getBalances(env.environment, owner, [network.domain])).find((entry) => entry.domain === network.domain)?.balance
  } catch {
    baseline = undefined // without a baseline the credit check falls back to the pending list and the chain
  }
  const deposit: GatewayDeposit = {
    kind: 'deposit',
    id: newGatewayId(),
    environment: env.environment,
    account: owner.toLowerCase(),
    networkId: network.id,
    amount: amount.toString(),
    createdAt: nowOf(env),
    updatedAt: nowOf(env),
    approvalNeeded: allowance < amount,
    approvalConfirmed: allowance >= amount ? true : undefined,
    baseline: baseline?.toString(),
  }
  return env.store.upsert(deposit)
}

async function sendTx(env: GatewayEnv, network: GatewayNetwork, params: Parameters<PublicClient['simulateContract']>[0], stage: string): Promise<Hash> {
  const client = clientOf(env, network)
  await client.simulateContract(params)
  const gas = ((await client.estimateContractGas(params as never)) * 125n) / 100n
  const wallet = await env.signer.walletFor(network)
  env.onProgress?.(`Confirm in your wallet on ${network.name}`)
  try {
    return await wallet.writeContract({ ...withoutAccount(params as { account: unknown }), account: wallet.account ?? env.signer.address, chain: viemChainFor(network), gas, ...(await feeOverrides(network)) } as never)
  } catch (error) {
    throw userMessage(error, stage)
  }
}

/** Runs a deposit from wherever it stands. Safe to call again after a refresh: it never repeats a sent transaction. */
export async function runDeposit(env: GatewayEnv, id: string): Promise<GatewayDeposit> {
  const get = () => env.store.get(id) as GatewayDeposit | undefined
  let deposit = get()
  if (!deposit) throw new GatewayError('deposit', 'That deposit no longer exists.', false)
  if (deposit.creditedAt) return deposit
  const network = networkById(env, deposit.networkId)
  const owner = env.signer.address
  if (owner.toLowerCase() !== deposit.account) throw new GatewayError('deposit', 'This deposit belongs to a different wallet. Switch accounts to continue it.', false)
  const amount = BigInt(deposit.amount)
  const client = clientOf(env, network)
  const patch = (changes: Partial<GatewayDeposit>) => (deposit = env.store.patch<GatewayDeposit>(id, changes))

  try {
    // 1. Approval: exactly the deposit amount, only when the allowance is not enough already.
    if (!deposit.depositTx && !deposit.approvalConfirmed) {
      if ((await readAllowanceToWallet(network, owner, clientOf(env, network))) >= amount) patch({ approvalConfirmed: true })
      else if (!deposit.approvalTx) {
        const hash = await sendTx(env, network, { account: owner, address: network.usdc, abi: erc20Abi, functionName: 'approve', args: [network.wallet, amount] }, 'approve')
        patch({ approvalTx: hash, failure: undefined })
      }
      if (!deposit.approvalConfirmed && deposit.approvalTx) {
        const receipt = await client.waitForTransactionReceipt({ hash: deposit.approvalTx, timeout: 10 * 60_000, pollingInterval: 1_500 })
        if (receipt.status !== 'success') {
          patch({ approvalTx: undefined, failure: { stage: 'approve', message: 'The approval transaction reverted. Nothing was approved.' } })
          throw new GatewayError('approve', 'The approval transaction reverted. Nothing was approved.')
        }
        // A node can lag a block behind its own receipt: look until the allowance is visible.
        for (let attempt = 0; attempt < 8 && (await readAllowanceToWallet(network, owner, clientOf(env, network))) < amount; attempt += 1) await sleep(env.pollMs ?? 1_000)
        patch({ approvalConfirmed: true })
      }
    }

    // 2. The deposit itself: only ever sent once per record.
    if (!deposit.depositTx) {
      const [balance, allowance] = await Promise.all([readWalletUsdc(network, owner, clientOf(env, network)), readAllowanceToWallet(network, owner, clientOf(env, network))])
      if (balance < amount) throw new GatewayError('deposit', 'Your USDC balance on this chain dropped below the amount. Nothing was deposited.', false)
      if (allowance < amount) throw new GatewayError('deposit', 'The approval is no longer enough for this deposit. Start the deposit again.', false)
      const hash = await sendTx(env, network, { account: owner, address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'deposit', args: [network.usdc, amount] }, 'deposit')
      patch({ depositTx: hash, failure: undefined })
    }

    // 3. The deposit must be a real Deposited event from the Gateway Wallet for exactly this depositor and amount.
    if (!deposit.depositConfirmed && deposit.depositTx) {
      env.onProgress?.('Waiting for the deposit to confirm onchain')
      const receipt = await client.waitForTransactionReceipt({ hash: deposit.depositTx, timeout: 15 * 60_000, pollingInterval: 1_500 })
      if (receipt.status !== 'success') {
        patch({ failure: { stage: 'deposit', message: 'The deposit transaction reverted. No USDC was deposited.' } })
        throw new GatewayError('deposit', 'The deposit transaction reverted. No USDC was deposited.', false)
      }
      try {
        extractDeposit(receipt, network, { depositor: owner, value: amount })
      } catch (error) {
        patch({ failure: { stage: 'deposit', message: error instanceof Error ? error.message : 'The deposit could not be verified.' } })
        throw new GatewayError('deposit', error instanceof Error ? error.message : 'The deposit could not be verified.', false)
      }
      patch({ depositConfirmed: true, blockNumber: receipt.blockNumber.toString() })
    }
    return await awaitCredit(env, id)
  } catch (error) {
    const wrapped = userMessage(error, 'deposit')
    const current = get()
    if (current && !current.failure && !current.creditedAt) env.store.patch<GatewayDeposit>(id, { failure: { stage: wrapped.stage, message: wrapped.message } })
    throw wrapped
  }
}

/**
 * Waits until Circle's own ledger shows the deposit. Credited means Circle's balance for this chain rose by the
 * deposit amount; a transaction being confirmed onchain is not enough, because Gateway waits for finality first.
 */
export async function awaitCredit(env: GatewayEnv, id: string, options: { timeoutMs?: number } = {}): Promise<GatewayDeposit> {
  const deposit = env.store.get(id) as GatewayDeposit | undefined
  if (!deposit) throw new GatewayError('credit', 'That deposit no longer exists.', false)
  if (deposit.creditedAt || !deposit.depositConfirmed) return deposit
  const network = networkById(env, deposit.networkId)
  const owner = env.signer.address
  const amount = BigInt(deposit.amount)
  const deadline = nowOf(env) + (options.timeoutMs ?? 30 * 60_000)
  for (let attempt = 0; ; attempt += 1) {
    try {
      const balances = await apiOf(env).getBalances(env.environment, owner, [network.domain])
      const credited = balances.find((entry) => entry.domain === network.domain)?.balance
      const baseline = deposit.baseline === undefined ? undefined : BigInt(deposit.baseline)
      if (credited !== undefined && baseline !== undefined && credited >= baseline + amount) {
        return env.store.patch<GatewayDeposit>(id, { creditedAt: nowOf(env), failure: undefined })
      }
      if (credited !== undefined && baseline === undefined) {
        // No baseline (Circle was unreachable at the start): fall back to "not pending any more and the ledger has the funds".
        const pending = await apiOf(env).getPendingDeposits(env.environment, owner, [network.domain])
        if (!pending.some((entry) => entry.txHash.toLowerCase() === deposit.depositTx?.toLowerCase()) && credited >= amount) {
          return env.store.patch<GatewayDeposit>(id, { creditedAt: nowOf(env), failure: undefined })
        }
      }
      env.onProgress?.(`Waiting for Circle to credit the deposit (${network.depositTime})`)
    } catch {
      /* Circle unreachable for a moment: keep waiting, nothing is assumed */
    }
    if (nowOf(env) >= deadline) return deposit
    await sleep(env.pollMs ?? (attempt < 10 ? 3_000 : 10_000))
  }
}

/* ================================== transfer ================================== */

export interface TransferRequestInput {
  destination: GatewayNetwork
  recipient: string
  /** USDC base units to mint to the recipient. */
  amount: bigint
  /** Let Circle submit the destination mint (the recipient pays a forwarding fee, nobody needs destination gas). */
  forwarder: boolean
}

export interface QuotedIntent {
  network: GatewayNetwork
  intent: BurnIntent
  hash: Hex
}

export interface GatewayQuote {
  environment: GatewayEnvironment
  destination: GatewayNetwork
  recipient: Address
  amount: bigint
  forwarder: boolean
  intents: QuotedIntent[]
  /** The most Circle can charge in total across every burn (what you could pay at most). */
  maxFeeTotal: bigint
  forwardingFee?: bigint
  balances: Map<number, bigint>
  quotedAt: number
}

export function validateRecipient(value: string, environment: GatewayEnvironment): { ok: true; address: Address } | { ok: false; message: string } {
  const text = value.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(text) || !isAddress(text)) return { ok: false, message: 'Enter a valid 0x wallet address.' }
  const address = getAddress(text)
  if (address === zeroAddress) return { ok: false, message: 'That is the zero address. Funds sent there are lost.' }
  const { wallet, minter } = GATEWAY_CONTRACTS[environment]
  if (address === wallet || address === minter) return { ok: false, message: 'That is a Gateway contract, not a wallet.' }
  if (gatewayNetworks(environment).some((network) => network.usdc === address)) return { ok: false, message: 'That is the USDC token contract, not a wallet.' }
  return { ok: true, address }
}

/** Builds a quote from Circle's fee estimates and the real credited balances. Never signs or sends anything. */
export async function quoteTransfer(env: GatewayEnv, input: TransferRequestInput, balances: Map<number, bigint>): Promise<GatewayQuote> {
  const owner = env.signer.address
  const recipientCheck = validateRecipient(input.recipient, env.environment)
  if (!recipientCheck.ok) throw new GatewayError('quote', recipientCheck.message, false)
  if (input.amount <= 0n) throw new GatewayError('quote', 'Enter an amount greater than zero.', false)
  const validation = await (env.validate ?? validateGatewayNetwork)(input.destination)
  if (!validation.ok) throw new GatewayError('quote', `Gateway is not available on ${input.destination.name} right now (${validation.reason}).`, false)
  const sources = gatewayNetworks(env.environment)
  const arcDomain = sources.find((network) => network.id === 'arc' || network.id === 'arc-testnet')?.domain ?? 26
  const api = apiOf(env)

  const specFor = (source: GatewayNetwork, value: bigint, salt: Hex) => buildSpec({ source, destination: input.destination, depositor: owner, recipient: recipientCheck.address, value, salt })
  const toJson = (source: GatewayNetwork, value: bigint, salt: Hex) => {
    const message = burnIntentTypedDataSpec(specFor(source, value, salt))
    return { spec: message }
  }

  // 1. Provisional fee caps: ask Circle what burning from each funded chain would cost.
  const candidates = sources.filter((network) => (balances.get(network.domain) ?? 0n) > 0n)
  if (candidates.length === 0) throw new GatewayError('quote', 'Your Gateway balance is empty. Deposit USDC first.', false)
  const caps = new Map<number, bigint>()
  for (const network of candidates) {
    const probe = (balances.get(network.domain) ?? 0n) < input.amount ? balances.get(network.domain) ?? 0n : input.amount
    const estimate = await api.estimateTransfer(env.environment, [toJson(network, probe, randomSalt())], input.forwarder)
    caps.set(network.domain, estimate.intents[0]?.maxFee ?? 0n)
  }

  // 2. Allocate across the funded chains, then confirm with Circle's estimate for the exact intents (up to three passes).
  let plan = allocate({ amount: input.amount, balances, destinationDomain: input.destination.domain, arcDomain, feeCap: (domain) => caps.get(domain) ?? 0n })
  if (!plan.ok) throw new GatewayError('quote', plan.reason, false)
  for (let pass = 0; pass < 3; pass += 1) {
    if (!plan.ok) throw new GatewayError('quote', plan.reason, false)
    const chosen: PlannedIntent[] = plan.intents
    if (chosen.length > MAX_BURN_INTENTS) throw new GatewayError('quote', 'This transfer would need too many source chains. Try a smaller amount.', false)
    const salts = chosen.map(() => randomSalt())
    const networks = chosen.map((intent) => networkOfDomain(env, intent.domain))
    const estimate = await api.estimateTransfer(
      env.environment,
      chosen.map((intent, index) => toJson(networks[index], intent.value, salts[index])),
      input.forwarder,
    )
    const final: PlannedIntent[] = chosen.map((intent, index) => ({ ...intent, maxFee: estimate.intents[index].maxFee }))
    if (isFunded(final, balances)) {
      const quoted = chosen.map((planned, index): QuotedIntent => {
        const spec = specFor(networks[index], planned.value, salts[index])
        return { network: networks[index], intent: { maxBlockHeight: estimate.intents[index].maxBlockHeight, maxFee: final[index].maxFee, spec }, hash: transferSpecHash(spec) }
      })
      // The estimate must describe the transfer we asked about; anything else is refused.
      quoted.forEach((entry, index) => {
        const echoed = estimate.intents[index]
        if (echoed.value !== entry.intent.spec.value || echoed.domain !== entry.intent.spec.sourceDomain || echoed.recipient !== recipientCheck.address.toLowerCase()) {
          throw new GatewayError('quote', "Circle's fee estimate did not match the transfer. Nothing was signed.", false)
        }
      })
      return {
        environment: env.environment,
        destination: input.destination,
        recipient: recipientCheck.address,
        amount: input.amount,
        forwarder: input.forwarder,
        intents: quoted,
        maxFeeTotal: final.reduce((sum, intent) => sum + intent.maxFee, 0n),
        forwardingFee: estimate.fees.forwardingFee,
        balances: new Map(balances),
        quotedAt: nowOf(env),
      }
    }
    for (const intent of final) caps.set(intent.domain, intent.maxFee)
    plan = allocate({ amount: input.amount, balances, destinationDomain: input.destination.domain, arcDomain, feeCap: (domain) => caps.get(domain) ?? 0n })
  }
  throw new GatewayError('quote', 'Your Gateway balance cannot cover this amount plus the transfer fees. Try a smaller amount.', false)
}

function networkOfDomain(env: GatewayEnv, domain: number): GatewayNetwork {
  const network = gatewayNetworks(env.environment).find((candidate) => candidate.domain === domain)
  if (!network) throw new GatewayError('quote', `Domain ${domain} is not a Gateway network in TopPay.`, false)
  return network
}

/** The API wants the spec as JSON strings (value as decimal, addresses as 32-byte hex). */
function burnIntentTypedDataSpec(spec: ReturnType<typeof buildSpec>) {
  const message = burnIntentTypedData({ maxBlockHeight: 0n, maxFee: 0n, spec }).message.spec
  return { ...message, value: message.value.toString() }
}

/** The quote is only good for a short time: fee caps and expiry blocks move with the chains. */
export const QUOTE_MAX_AGE_MS = 90_000

/**
 * Signs and submits a quote. Persists the transfer BEFORE the wallet is asked to sign, so a closed tab can always be
 * followed up, and never repeats a submission. Returns the saved record; the mint (if any) continues in runTransfer.
 */
export async function submitTransfer(env: GatewayEnv, quote: GatewayQuote): Promise<GatewayTransfer> {
  const owner = env.signer.address
  if (nowOf(env) - quote.quotedAt > QUOTE_MAX_AGE_MS) throw new GatewayError('sign', 'The quote is out of date. Review the new fees and try again.', true)
  if (!isFunded(quote.intents.map((entry) => ({ domain: entry.intent.spec.sourceDomain, value: entry.intent.spec.value, maxFee: entry.intent.maxFee })), quote.balances)) {
    throw new GatewayError('sign', 'Your balance no longer covers this transfer plus fees. Nothing was signed.', true)
  }
  const saved: SavedIntent[] = quote.intents.map((entry) => ({ domain: entry.intent.spec.sourceDomain, networkId: entry.network.id, value: entry.intent.spec.value.toString(), maxFee: entry.intent.maxFee.toString(), salt: entry.intent.spec.salt, transferSpecHash: entry.hash }))
  const record: GatewayTransfer = {
    kind: 'transfer',
    id: newGatewayId(),
    environment: env.environment,
    account: owner.toLowerCase(),
    destinationId: quote.destination.id,
    recipient: quote.recipient,
    amount: quote.amount.toString(),
    forwarder: quote.forwarder,
    intents: saved,
    createdAt: nowOf(env),
    updatedAt: nowOf(env),
    status: 'awaiting-signature',
  }
  env.store.upsert(record)

  try {
    const signed: { intent: BurnIntent; signature: Hex }[] = []
    for (const entry of quote.intents) {
      env.onProgress?.(`Sign the transfer from ${entry.network.name} in your wallet (no gas)`)
      signed.push({ intent: entry.intent, signature: await env.signer.signTypedData(burnIntentTypedData(entry.intent)) })
    }
    env.store.patch<GatewayTransfer>(record.id, { status: 'submitting' })
    env.onProgress?.('Asking Circle for the attestation')
    const result = await apiOf(env).createTransfer(env.environment, signed, quote.forwarder)
    if (quote.forwarder) {
      return env.store.patch<GatewayTransfer>(record.id, { status: 'forwarding', apiTransferId: result.transferId, feeCharged: result.totalFee?.toString() })
    }
    if (!result.attestation || !result.signature) throw new GatewayError('submit', 'Circle did not return an attestation.', false)
    assertAttestationMatches(result.attestation, quote.intents.map((entry) => entry.intent.spec), quote.destination)
    return env.store.patch<GatewayTransfer>(record.id, { status: 'attestation-ready', apiTransferId: result.transferId, attestation: result.attestation, attestationSignature: result.signature, expirationBlock: result.expirationBlock, feeCharged: result.totalFee?.toString() })
  } catch (error) {
    const wrapped = userMessage(error, 'transfer')
    const rejected = /rejected the request/.test(wrapped.message)
    const message =
      wrapped.stage === 'transfer' && !rejected && error instanceof GatewayApiError && error.kind === 'network'
        ? `${wrapped.message} If Circle received it, your balance already shows the debit; check it before trying again.`
        : wrapped.message
    env.store.patch<GatewayTransfer>(record.id, { status: 'failed', failure: { stage: wrapped.stage, message } })
    throw new GatewayError(wrapped.stage, message, wrapped.retryable)
  }
}

/** Continues a transfer: mints with the attestation, or follows the Forwarding Service, and verifies the result. */
export async function runTransfer(env: GatewayEnv, id: string): Promise<GatewayTransfer> {
  const get = () => env.store.get(id) as GatewayTransfer | undefined
  let transfer = get()
  if (!transfer) throw new GatewayError('mint', 'That transfer no longer exists.', false)
  if (transfer.status === 'completed' || transfer.status === 'failed' || transfer.status === 'expired') return transfer
  const destination = networkById(env, transfer.destinationId)
  const patch = (changes: Partial<GatewayTransfer>) => (transfer = env.store.patch<GatewayTransfer>(id, changes))
  const specs = transfer.intents.map((saved) => {
    const source = networkById(env, saved.networkId)
    return buildSpec({ source, destination, depositor: getAddress(transfer?.account ?? ''), recipient: transfer?.recipient ?? zeroAddress, value: BigInt(saved.value), salt: saved.salt })
  })
  // The saved hashes must be what the saved facts hash to, or the record has been altered.
  if (specs.some((spec, index) => transferSpecHash(spec) !== transfer?.intents[index].transferSpecHash)) {
    patch({ status: 'failed', failure: { stage: 'verify', message: 'The saved transfer does not match its own record, so it was not continued.' } })
    throw new GatewayError('verify', 'The saved transfer does not match its own record, so it was not continued.', false)
  }
  const client = clientOf(env, destination)

  try {
    if (transfer.forwarder) return await followForwarded(env, id, destination, specs, patch, () => transfer as GatewayTransfer)

    // Self-mint: the attestation must still be inside its window, and no spec may already have been used.
    if (!transfer.attestation || !transfer.attestationSignature) throw new GatewayError('mint', 'There is no attestation to mint yet.', false)
    assertAttestationMatches(transfer.attestation, specs, destination)
    const used = await Promise.all(specs.map((spec) => readSpecUsed(destination, transferSpecHash(spec), clientOf(env, destination)).catch(() => false)))
    if (transfer.mintTx) {
      env.onProgress?.('Waiting for the mint to confirm')
    } else if (used.every(Boolean)) {
      return patch({ status: 'completed', note: 'This transfer was already minted by another transaction, so it was not minted again.' })
    } else if (used.some(Boolean)) {
      throw new GatewayError('mint', 'Part of this transfer was already minted. Check the explorer; it was not minted again.', false)
    } else {
      if (transfer.expirationBlock && (await client.getBlockNumber()) >= BigInt(transfer.expirationBlock)) {
        return patch({ status: 'expired', note: 'The attestation expired before it was minted. Circle returns the balance to your unified balance automatically.' })
      }
      const params = { account: env.signer.address, address: destination.minter, abi: GATEWAY_MINTER_ABI, functionName: 'gatewayMint', args: [transfer.attestation, transfer.attestationSignature] } as const
      await client.simulateContract(params)
      const gas = ((await client.estimateContractGas(params)) * 125n) / 100n
      const wallet = await env.signer.walletFor(destination)
      env.onProgress?.(`Confirm the mint on ${destination.name} in your wallet`)
      let hash: Hash
      try {
        hash = await wallet.writeContract({ ...withoutAccount(params), account: wallet.account ?? env.signer.address, chain: viemChainFor(destination), gas, ...(await feeOverrides(destination)) })
      } catch (error) {
        throw userMessage(error, 'mint')
      }
      patch({ mintTx: hash, status: 'mint-pending', failure: undefined })
    }
    const mintTx = transfer.mintTx
    if (!mintTx) throw new GatewayError('mint', 'The mint was not sent.', false)
    return await verifyMint(env, id, destination, specs, mintTx, patch)
  } catch (error) {
    const wrapped = userMessage(error, 'mint')
    const current = get()
    if (current && current.status !== 'completed') env.store.patch<GatewayTransfer>(id, { failure: { stage: wrapped.stage, message: wrapped.message } })
    throw wrapped
  }
}

async function verifyMint(env: GatewayEnv, id: string, destination: GatewayNetwork, specs: ReturnType<typeof buildSpec>[], mintTx: Hash, patch: (changes: Partial<GatewayTransfer>) => GatewayTransfer): Promise<GatewayTransfer> {
  const client = clientOf(env, destination)
  const transfer = env.store.get(id) as GatewayTransfer
  const recipient = transfer.recipient
  const receipt = await client.waitForTransactionReceipt({ hash: mintTx, timeout: 10 * 60_000, pollingInterval: 1_500 })
  if (receipt.status !== 'success') {
    const used = await Promise.all(specs.map((spec) => readSpecUsed(destination, transferSpecHash(spec), clientOf(env, destination)).catch(() => true)))
    // Reverted and unused: the attestation is still good until it expires, so the mint can be retried.
    patch({ mintTx: undefined, status: 'attestation-ready', failure: { stage: 'mint', message: 'The mint transaction reverted. Your balance is safe; retry the mint before the attestation expires.' } })
    if (used.every(Boolean)) return patch({ status: 'completed', failure: undefined, note: 'The transfer was minted by another transaction.' })
    throw new GatewayError('mint', 'The mint transaction reverted. Your balance is safe; retry the mint before the attestation expires.')
  }
  const mint = extractMints(receipt, destination, specs) // throws unless every signed transfer was minted to the right recipient
  let expected = mint.total
  if (destination.gasIsUsdc && receipt.from.toLowerCase() === recipient.toLowerCase()) expected -= (receipt.gasUsed * receipt.effectiveGasPrice) / 10n ** 12n
  let balanceCheck: GatewayTransfer['balanceCheck'] = 'inconclusive'
  try {
    const before = await client.readContract({ address: destination.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [recipient], blockNumber: receipt.blockNumber - 1n })
    const after = await client.readContract({ address: destination.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [recipient], blockNumber: receipt.blockNumber })
    const delta = after - before
    if ((delta > expected ? delta - expected : expected - delta) <= 2n) balanceCheck = 'verified'
  } catch {
    /* an RPC without historical state: the mint events above are still authoritative */
  }
  return patch({ status: 'completed', received: mint.total.toString(), balanceCheck, failure: undefined })
}

async function followForwarded(env: GatewayEnv, id: string, destination: GatewayNetwork, specs: ReturnType<typeof buildSpec>[], patch: (changes: Partial<GatewayTransfer>) => GatewayTransfer, current: () => GatewayTransfer): Promise<GatewayTransfer> {
  const transfer = current()
  if (!transfer.apiTransferId) throw new GatewayError('forward', 'There is no Circle transfer id to follow.', false)
  const deadline = nowOf(env) + 20 * 60_000
  for (let attempt = 0; ; attempt += 1) {
    try {
      const details = await apiOf(env).getTransfer(env.environment, transfer.apiTransferId)
      env.onProgress?.('Circle is minting on the destination chain')
      if (details.status === 'failed') {
        patch({ status: 'failed', failure: { stage: 'forward', message: details.failureReason ?? 'Circle reported that the forwarded mint failed. Your balance is not charged for a mint that did not happen.' } })
        throw new GatewayError('forward', details.failureReason ?? 'Circle reported that the forwarded mint failed.', false)
      }
      if (details.status === 'expired') return patch({ status: 'expired', note: 'The transfer expired before it was minted. Your unified balance is restored.' })
      if ((details.status === 'confirmed' || details.status === 'finalized') && details.transactionHash) {
        patch({ mintTx: details.transactionHash, status: 'mint-pending' })
        return await verifyMint(env, id, destination, specs, details.transactionHash, patch)
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error
      /* Circle momentarily unreachable: keep following */
    }
    if (nowOf(env) >= deadline) return current()
    await sleep(env.pollMs ?? (attempt < 15 ? 2_000 : 8_000))
  }
}

export function isTransferRunnable(transfer: GatewayTransfer): boolean {
  return transfer.status === 'attestation-ready' || transfer.status === 'mint-pending' || transfer.status === 'forwarding'
}

export { LARGE_AMOUNT_USDC }
