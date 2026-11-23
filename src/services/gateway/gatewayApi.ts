/**
 * Client for Circle's public Gateway REST API. No API key exists or is needed: balances are public ledger reads
 * and every transfer is authorised by the user's own EIP-712 signature. Every response is validated before it is
 * used, and nothing is ever invented when a call fails.
 */

import { getAddress, isHex, type Address, type Hex } from 'viem'
import { GATEWAY_API, type GatewayEnvironment } from './gatewayConfig'
import { parseDecimalUsdc, signedIntentJson, type BurnIntent } from './gatewayProtocol'

export class GatewayApiError extends Error {
  constructor(
    message: string,
    readonly kind: 'network' | 'rate-limit' | 'server' | 'rejected' | 'invalid-response' | 'not-found',
    readonly status?: number,
  ) {
    super(message)
    this.name = 'GatewayApiError'
  }
  /** Reads are safe to repeat. A transfer submission is never repeated automatically. */
  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'rate-limit' || this.kind === 'server'
  }
}

const TIMEOUT_MS = 20_000

async function call(environment: GatewayEnvironment, path: string, init?: { method?: 'GET' | 'POST'; body?: unknown; retries?: number }): Promise<unknown> {
  const method = init?.method ?? 'GET'
  const retries = init?.retries ?? (method === 'GET' ? 2 : 1)
  let lastError: GatewayApiError | undefined
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(`${GATEWAY_API[environment]}${path}`, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      })
      const text = await response.text()
      let json: unknown = undefined
      try {
        json = text ? JSON.parse(text) : undefined
      } catch {
        /* not JSON */
      }
      if (response.ok) return json
      const message = typeof (json as { message?: unknown })?.message === 'string' ? (json as { message: string }).message : text.slice(0, 200) || `HTTP ${response.status}`
      if (response.status === 404) throw new GatewayApiError(message, 'not-found', 404)
      if (response.status === 429) throw new GatewayApiError('Circle Gateway is rate limiting requests. Try again in a moment.', 'rate-limit', 429)
      if (response.status >= 500) throw new GatewayApiError(`Circle Gateway had a server problem (${message}).`, 'server', response.status)
      throw new GatewayApiError(message, 'rejected', response.status)
    } catch (error) {
      lastError =
        error instanceof GatewayApiError ? error : new GatewayApiError(`Could not reach Circle Gateway (${error instanceof Error ? error.message : 'network error'}).`, 'network')
      if (!lastError.retryable || attempt === retries) break
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)))
    }
  }
  throw lastError ?? new GatewayApiError('Circle Gateway did not answer.', 'network')
}

const invalid = (what: string): never => {
  throw new GatewayApiError(`Circle Gateway returned an unexpected ${what}.`, 'invalid-response')
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/* --------------------------------- /v1/info --------------------------------- */

export interface GatewayDomainInfo {
  domain: number
  chain: string
  network: string
  wallet: Address
  minter: Address
  usdcSupported: boolean
}

export async function getInfo(environment: GatewayEnvironment): Promise<GatewayDomainInfo[]> {
  const json = await call(environment, '/info')
  if (!isRecord(json) || !Array.isArray(json.domains)) return invalid('info response')
  return json.domains.map((item): GatewayDomainInfo => {
    if (!isRecord(item) || typeof item.domain !== 'number' || !isRecord(item.walletContract) || !isRecord(item.minterContract)) return invalid('info entry')
    const wallet = (item.walletContract as { address?: unknown }).address
    const minter = (item.minterContract as { address?: unknown }).address
    const tokens = (item.walletContract as { supportedTokens?: unknown }).supportedTokens
    const asAddress = (value: unknown): Address => {
      try {
        return getAddress(String(value).toLowerCase())
      } catch {
        // Non-EVM domains (Solana) use base58 addresses; they are never enabled, so any value is fine.
        return '0x0000000000000000000000000000000000000000'
      }
    }
    return {
      domain: item.domain,
      chain: String(item.chain),
      network: String(item.network),
      wallet: asAddress(wallet),
      minter: asAddress(minter),
      usdcSupported: Array.isArray(tokens) && tokens.includes('USDC'),
    }
  })
}

/* -------------------------------- /v1/balances -------------------------------- */

export interface DomainBalance {
  domain: number
  /** Spendable, credited unified balance on this domain, in USDC base units (6 decimals). */
  balance: bigint
}

export async function getBalances(environment: GatewayEnvironment, depositor: Address, domains: readonly number[]): Promise<DomainBalance[]> {
  const json = await call(environment, '/balances', { method: 'POST', body: { token: 'USDC', sources: domains.map((domain) => ({ domain, depositor })) } })
  if (!isRecord(json) || !Array.isArray(json.balances)) return invalid('balances response')
  return json.balances.map((entry): DomainBalance => {
    if (!isRecord(entry) || typeof entry.domain !== 'number' || typeof entry.balance !== 'string') return invalid('balance entry')
    return { domain: entry.domain, balance: parseDecimalUsdc(entry.balance) }
  })
}

/* -------------------------------- /v1/deposits -------------------------------- */

export interface PendingDeposit {
  domain: number
  txHash: Hex
  amount: bigint
  blockHeight: string
  timestamp: string
}

/** Deposits the chain has seen but Circle has not credited yet (waiting for finality). */
export async function getPendingDeposits(environment: GatewayEnvironment, depositor: Address, domains: readonly number[]): Promise<PendingDeposit[]> {
  const json = await call(environment, '/deposits', { method: 'POST', body: { token: 'USDC', sources: domains.map((domain) => ({ domain, depositor })) } })
  if (!isRecord(json) || !Array.isArray(json.deposits)) return invalid('deposits response')
  return json.deposits.map((entry): PendingDeposit => {
    if (!isRecord(entry) || typeof entry.domain !== 'number' || typeof entry.transactionHash !== 'string' || !isHex(entry.transactionHash) || typeof entry.amount !== 'string' || !/^\d+$/.test(entry.amount)) return invalid('deposit entry')
    return { domain: entry.domain, txHash: entry.transactionHash, amount: BigInt(entry.amount), blockHeight: typeof entry.blockHeight === 'string' ? entry.blockHeight : '', timestamp: typeof entry.blockTimestamp === 'string' ? entry.blockTimestamp : '' }
  })
}

/* -------------------------------- /v1/estimate -------------------------------- */

export interface IntentEstimate {
  maxBlockHeight: bigint
  maxFee: bigint
  domain: number
  value: bigint
  salt: Hex
  recipient: string
}

export interface FeeSummary {
  /** Total fees, USDC base units, when Circle reports them (forwarding estimates do). */
  total?: bigint
  forwardingFee?: bigint
  perIntent: { transferSpecHash?: Hex; baseFee?: bigint; transferFee?: bigint }[]
}

export interface Estimate {
  intents: IntentEstimate[]
  fees: FeeSummary
}

const usdcDecimalToBase = (value: unknown): bigint | undefined => (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? parseDecimalUsdc(value) : undefined)

/**
 * Asks Circle for the fee cap and expiry block of each intent. Circle may raise `maxFee` (for example to cover the
 * forwarding fee); the caller signs the values returned here, never its own guesses.
 */
export async function estimateTransfer(environment: GatewayEnvironment, specs: readonly { spec: Record<string, unknown> }[], forwarder: boolean): Promise<Estimate> {
  const json = await call(environment, `/estimate?enableForwarder=${forwarder}`, { method: 'POST', body: specs })
  const body = Array.isArray(json) ? json : isRecord(json) ? json.body : undefined
  if (!Array.isArray(body) || body.length !== specs.length) return invalid('estimate response')
  const intents = body.map((entry): IntentEstimate => {
    const intent = isRecord(entry) ? entry.burnIntent : undefined
    if (!isRecord(intent) || !isRecord(intent.spec) || typeof intent.maxBlockHeight !== 'string' || typeof intent.maxFee !== 'string' || !/^\d+$/.test(intent.maxBlockHeight) || !/^\d+$/.test(intent.maxFee)) return invalid('estimate entry')
    const spec = intent.spec
    return {
      maxBlockHeight: BigInt(intent.maxBlockHeight),
      maxFee: BigInt(intent.maxFee),
      domain: Number(spec.sourceDomain),
      value: BigInt(String(spec.value)),
      salt: String(spec.salt) as Hex,
      recipient: String(spec.destinationRecipient).toLowerCase(),
    }
  })
  const feesJson = isRecord(json) && isRecord(json.fees) ? json.fees : undefined
  const perIntent = feesJson && Array.isArray(feesJson.perIntent) ? feesJson.perIntent : []
  return {
    intents,
    fees: {
      total: usdcDecimalToBase(feesJson?.total),
      forwardingFee: usdcDecimalToBase(feesJson?.forwardingFee),
      perIntent: perIntent.map((item) => ({
        transferSpecHash: isRecord(item) && typeof item.transferSpecHash === 'string' ? (item.transferSpecHash as Hex) : undefined,
        baseFee: isRecord(item) ? usdcDecimalToBase(item.baseFee) : undefined,
        transferFee: isRecord(item) ? usdcDecimalToBase(item.transferFee) : undefined,
      })),
    },
  }
}

/* --------------------------------- /v1/transfer --------------------------------- */

export interface TransferResult {
  transferId: string
  /** Absent when the Forwarding Service mints for the user. */
  attestation?: Hex
  signature?: Hex
  expirationBlock?: string
  totalFee?: bigint
}

/**
 * Submits signed burn intents. This is deliberately not retried: repeating a request after an unclear failure could
 * create a second attestation. The caller reports the failure and lets the user decide.
 */
export async function createTransfer(environment: GatewayEnvironment, signed: readonly { intent: BurnIntent; signature: Hex }[], forwarder: boolean): Promise<TransferResult> {
  const json = await call(environment, `/transfer?enableForwarder=${forwarder}`, { method: 'POST', body: signed.map((item) => signedIntentJson(item.intent, item.signature)), retries: 0 })
  if (!isRecord(json) || typeof json.transferId !== 'string') return invalid('transfer response')
  const attestation = typeof json.attestation === 'string' && isHex(json.attestation) ? json.attestation : undefined
  const signature = typeof json.signature === 'string' && isHex(json.signature) ? json.signature : undefined
  if (!forwarder && (!attestation || !signature)) return invalid('transfer response (no attestation)')
  const fees = isRecord(json.fees) ? usdcDecimalToBase(json.fees.total) : undefined
  return { transferId: json.transferId, attestation, signature, expirationBlock: typeof json.expirationBlock === 'string' ? json.expirationBlock : undefined, totalFee: fees }
}

export type ApiTransferStatus = 'pending' | 'confirmed' | 'finalized' | 'failed' | 'expired'

export interface TransferDetails {
  status: ApiTransferStatus
  transactionHash?: Hex
  failureReason?: string
  attestation?: { payload: Hex; signature: Hex; expirationBlock?: string }
  forwarded: boolean
}

export async function getTransfer(environment: GatewayEnvironment, id: string): Promise<TransferDetails> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new GatewayApiError('That is not a Circle Gateway transfer id.', 'rejected')
  const json = await call(environment, `/transfer/${id}`)
  if (!isRecord(json) || typeof json.status !== 'string' || !['pending', 'confirmed', 'finalized', 'failed', 'expired'].includes(json.status)) return invalid('transfer record')
  const forwarding = isRecord(json.forwardingDetails) ? json.forwardingDetails : undefined
  const attestation = isRecord(json.attestation) && typeof json.attestation.payload === 'string' && typeof json.attestation.signature === 'string' ? { payload: json.attestation.payload as Hex, signature: json.attestation.signature as Hex, expirationBlock: typeof json.attestation.expirationBlock === 'string' ? json.attestation.expirationBlock : undefined } : undefined
  return {
    status: json.status as ApiTransferStatus,
    transactionHash: typeof json.transactionHash === 'string' && isHex(json.transactionHash) ? json.transactionHash : undefined,
    failureReason: typeof forwarding?.failureReason === 'string' ? forwarding.failureReason : undefined,
    attestation,
    forwarded: forwarding?.forwardingEnabled === true,
  }
}
