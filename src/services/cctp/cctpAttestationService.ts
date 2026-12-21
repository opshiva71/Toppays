/**
 * Circle's CCTP attestation API (Iris). The API is public and keyless with open CORS, so the browser calls it
 * directly: there is no secret to protect. Nothing it returns is trusted blindly: the caller checks the message
 * against the burn in the user's own transaction before it is ever executed.
 */

import type { Hex } from 'viem'
import { FINALITY, IRIS_API, type CctpEnvironment } from './cctpConfig'

export class AttestationError extends Error {
  readonly kind: 'invalid-response' | 'timeout' | 'aborted' | 'rejected'
  constructor(kind: AttestationError['kind'], message: string) {
    super(message)
    this.name = 'AttestationError'
    this.kind = kind
  }
}

export interface IrisMessage {
  /** 'PENDING' until Circle has signed; otherwise the concatenated signatures. */
  attestation: Hex | 'PENDING'
  message: Hex
  eventNonce: Hex
  cctpVersion: number
  status: string
  delayReason: string | null
  /** Circle's own report of the destination mint transaction. Only a hint: it is verified against the destination receipt before use. */
  destinationMintTxHash?: Hex
  /** Forwarding Service only: Circle's own state of the forwarded mint ('PENDING', 'COMPLETE', ...) and its mint transaction. Hints, verified against the destination receipt. */
  forwardState?: string
  forwardTxHash?: Hex
}

const HEX = /^0x[0-9a-fA-F]*$/
const NONCE = /^0x[0-9a-fA-F]{64}$/
const TX_HASH = /^0x[0-9a-fA-F]{64}$/
/** An attestation is one or more 65-byte signatures. */
const ATTESTATION = /^0x([0-9a-fA-F]{130})+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Strict parse of one message from the API. Anything unexpected is an error, never silently accepted. */
export function parseIrisMessage(raw: unknown): IrisMessage {
  if (!isRecord(raw)) throw new AttestationError('invalid-response', 'Circle returned an unexpected response.')
  const { attestation, message, eventNonce, cctpVersion, status, delayReason, destinationMintTxHash, forwardState, forwardTxHash } = raw
  if (typeof status !== 'string') throw new AttestationError('invalid-response', 'Circle returned no status.')
  const version = typeof cctpVersion === 'number' ? cctpVersion : Number(cctpVersion)
  if (version !== 2) throw new AttestationError('invalid-response', 'Circle returned a message that is not CCTP V2.')
  if (attestation !== 'PENDING' && (typeof attestation !== 'string' || !ATTESTATION.test(attestation))) {
    throw new AttestationError('invalid-response', 'Circle returned an invalid attestation.')
  }
  if (attestation === 'PENDING') {
    // Nothing to trust yet: the message and nonce fields of a pending entry are placeholders and are ignored.
    return { attestation: 'PENDING', message: '0x', eventNonce: '0x', cctpVersion: version, status, delayReason: typeof delayReason === 'string' ? delayReason : null, forwardState: typeof forwardState === 'string' ? forwardState : undefined }
  }
  // A complete entry must be fully well formed.
  if (typeof message !== 'string' || !HEX.test(message) || message.length < 4) throw new AttestationError('invalid-response', 'Circle returned an invalid message.')
  if (typeof eventNonce !== 'string' || !NONCE.test(eventNonce)) throw new AttestationError('invalid-response', 'Circle returned an invalid nonce.')
  return {
    attestation: attestation as Hex | 'PENDING',
    message: message as Hex,
    eventNonce: eventNonce as Hex,
    cctpVersion: version,
    status,
    delayReason: typeof delayReason === 'string' ? delayReason : null,
    destinationMintTxHash: typeof destinationMintTxHash === 'string' && TX_HASH.test(destinationMintTxHash) ? (destinationMintTxHash as Hex) : undefined,
    forwardState: typeof forwardState === 'string' ? forwardState : undefined,
    forwardTxHash: typeof forwardTxHash === 'string' && TX_HASH.test(forwardTxHash) ? (forwardTxHash as Hex) : undefined,
  }
}

export type LookupResult =
  | { kind: 'not-found' }
  | { kind: 'ok'; messages: IrisMessage[]; sourceTxHash?: Hex }
  | { kind: 'retry'; reason: string; retryAfterMs?: number }

async function irisFetch(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  // One controller that aborts on the caller's signal or after 15 seconds (AbortSignal.any is not available on older browsers).
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) controller.abort()
  try {
    return await fetch(url, { ...init, signal: controller.signal, headers: { accept: 'application/json', ...(init.headers ?? {}) } })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function lookupBy(url: string, signal?: AbortSignal): Promise<LookupResult> {
  let response: Response
  try {
    response = await irisFetch(url, { method: 'GET' }, signal)
  } catch (error) {
    if (signal?.aborted) throw new AttestationError('aborted', 'Stopped.')
    return { kind: 'retry', reason: error instanceof Error ? error.message : 'The attestation service could not be reached.' }
  }
  if (response.status === 404) return { kind: 'not-found' }
  if (response.status === 429) {
    const header = Number(response.headers.get('retry-after'))
    return { kind: 'retry', reason: 'Circle is rate limiting requests.', retryAfterMs: Number.isFinite(header) && header > 0 ? header * 1000 : 5000 }
  }
  if (!response.ok) return { kind: 'retry', reason: `Circle's attestation service answered HTTP ${response.status}.` }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { kind: 'retry', reason: 'Circle returned a response that is not JSON.' }
  }
  const list = isRecord(body) && Array.isArray(body.messages) ? (body.messages as unknown[]) : null
  if (!list) throw new AttestationError('invalid-response', 'Circle returned an unexpected response.')
  if (list.length === 0) return { kind: 'not-found' }
  const sourceTxHash = isRecord(body) && typeof body.sourceTxHash === 'string' && TX_HASH.test(body.sourceTxHash) ? (body.sourceTxHash as Hex) : undefined
  return { kind: 'ok', messages: list.map(parseIrisMessage), sourceTxHash }
}

/** One lookup of the messages produced by a source transaction. */
export async function lookupMessages(environment: CctpEnvironment, sourceDomain: number, txHash: Hex, signal?: AbortSignal): Promise<LookupResult> {
  if (!TX_HASH.test(txHash)) throw new AttestationError('invalid-response', 'The transaction hash is not valid.')
  return lookupBy(`${IRIS_API[environment]}/v2/messages/${sourceDomain}?transactionHash=${txHash}`, signal)
}

/**
 * One lookup by Circle's event nonce. Circle's V2 service can be searched by transaction hash or by this nonce only:
 * it cannot be searched by message hash.
 */
export async function lookupMessagesByNonce(environment: CctpEnvironment, sourceDomain: number, nonce: Hex, signal?: AbortSignal): Promise<LookupResult> {
  if (!NONCE.test(nonce)) throw new AttestationError('invalid-response', 'The nonce is not valid.')
  return lookupBy(`${IRIS_API[environment]}/v2/messages/${sourceDomain}?nonce=${nonce}`, signal)
}

export interface PollOptions {
  environment: CctpEnvironment
  sourceDomain: number
  txHash: Hex
  /** Picks the message that belongs to this transfer out of the response (and validates it). */
  select: (messages: IrisMessage[]) => IrisMessage | null
  signal?: AbortSignal
  timeoutMs: number
  onTick?: (info: { attempt: number; elapsedMs: number; note: string }) => void
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** Poll interval: quick at first (fast transfers), then easing off for slow, finality-bound ones. */
export function pollDelayMs(attempt: number): number {
  if (attempt < 10) return 2_000
  if (attempt < 40) return 5_000
  return 15_000
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Polls until Circle has signed the attestation for this transfer. Handles not-found-yet, rate limits and
 * transient failures with backoff, and stops with a clear error on timeout or abort. Returns only a complete,
 * well-formed attestation: never a pending or invented one.
 */
export async function pollAttestation(options: PollOptions): Promise<IrisMessage> {
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const started = now()
  let attempt = 0
  let softFailures = 0

  for (;;) {
    if (options.signal?.aborted) throw new AttestationError('aborted', 'Stopped.')
    const elapsed = now() - started
    if (elapsed > options.timeoutMs) {
      throw new AttestationError('timeout', 'Circle has not issued the attestation yet. Your USDC is safe (it is already burned and can still be minted). Resume tracking later from Bridge history.')
    }

    const result = await lookupMessages(options.environment, options.sourceDomain, options.txHash, options.signal)
    let wait = pollDelayMs(attempt)
    if (result.kind === 'ok') {
      softFailures = 0
      const picked = options.select(result.messages)
      if (picked && picked.status === 'complete' && picked.attestation !== 'PENDING') {
        options.onTick?.({ attempt, elapsedMs: elapsed, note: 'Attestation received' })
        return picked
      }
      options.onTick?.({ attempt, elapsedMs: elapsed, note: picked?.delayReason ? `Circle reports a delay: ${picked.delayReason}` : 'Waiting for the source chain to reach finality' })
    } else if (result.kind === 'not-found') {
      options.onTick?.({ attempt, elapsedMs: elapsed, note: 'Circle has not seen the transaction yet' })
    } else {
      softFailures += 1
      wait = Math.max(wait, result.retryAfterMs ?? 0, Math.min(30_000, 2_000 * softFailures))
      options.onTick?.({ attempt, elapsedMs: elapsed, note: `${result.reason} Retrying.` })
    }
    attempt += 1
    await sleep(wait)
  }
}

/* ---------------------------------- fees ---------------------------------- */

export interface FeeTier {
  finalityThreshold: number
  /** Basis points of the transferred amount. */
  minimumFee: number
  /** Forwarding Service fee in USDC base units (low, med, high), present only when quoted with `forward=true`. It follows destination gas prices. */
  forwardFee?: { low: bigint; med: bigint; high: bigint }
}

export async function getFeeTiers(environment: CctpEnvironment, sourceDomain: number, destinationDomain: number, signal?: AbortSignal, forward = false): Promise<FeeTier[]> {
  const response = await irisFetch(`${IRIS_API[environment]}/v2/burn/USDC/fees/${sourceDomain}/${destinationDomain}${forward ? '?forward=true' : ''}`, { method: 'GET' }, signal)
  if (!response.ok) throw new AttestationError('invalid-response', `Circle's fee service answered HTTP ${response.status}.`)
  const body: unknown = await response.json()
  if (!Array.isArray(body)) throw new AttestationError('invalid-response', 'Circle returned an unexpected fee response.')
  const tiers: FeeTier[] = []
  for (const item of body as unknown[]) {
    if (!isRecord(item) || typeof item.finalityThreshold !== 'number' || typeof item.minimumFee !== 'number' || item.minimumFee < 0) {
      throw new AttestationError('invalid-response', 'Circle returned an unexpected fee response.')
    }
    let forwardFee: FeeTier['forwardFee']
    if (forward) {
      const quoted = item.forwardFee
      const whole = (value: unknown): bigint | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? BigInt(value) : null)
      const low = isRecord(quoted) ? whole(quoted.low) : null
      const med = isRecord(quoted) ? whole(quoted.med) : null
      const high = isRecord(quoted) ? whole(quoted.high) : null
      if (low === null || med === null || high === null) throw new AttestationError('invalid-response', 'Circle returned an unexpected Forwarding Service fee.')
      forwardFee = { low, med, high }
    }
    tiers.push({ finalityThreshold: item.finalityThreshold, minimumFee: item.minimumFee, forwardFee })
  }
  return tiers
}

/** The fee (basis points) Circle quotes for a finality threshold, or null when it did not quote that tier. */
export function feeBpsFor(tiers: FeeTier[], speed: 'standard' | 'fast'): number | null {
  const threshold = speed === 'fast' ? FINALITY.fast : FINALITY.standard
  return tiers.find((candidate) => candidate.finalityThreshold === threshold)?.minimumFee ?? null
}

/** The protocol fee for an amount at a quoted rate, in USDC base units, rounded up. Basis points may be fractional (for example 0.325). */
export function protocolFeeFor(amount: bigint, bps: number): bigint {
  const micro = BigInt(Math.round(bps * 1_000_000))
  return (amount * micro + 10_000n * 1_000_000n - 1n) / (10_000n * 1_000_000n)
}

/**
 * maxFee for the burn: the quoted protocol fee for the chosen speed with a 20% buffer, rounded up, in USDC base
 * units. A Standard Transfer is 0 while Circle quotes 0 for it. A Fast Transfer with no quote is an error, never a guess.
 */
export function maxFeeFor(amount: bigint, tiers: FeeTier[], speed: 'standard' | 'fast'): bigint {
  const bps = feeBpsFor(tiers, speed)
  if (bps === null) {
    if (speed === 'standard') return 0n
    throw new AttestationError('invalid-response', 'Circle did not quote a Fast Transfer fee for this route.')
  }
  const protocolFee = protocolFeeFor(amount, bps)
  return (protocolFee * 120n + 99n) / 100n
}

/** The Forwarding Service fee Circle quotes for a speed: the `med` level its docs recommend, in USDC base units. Null when Circle did not quote it. */
export function forwardFeeFor(tiers: FeeTier[], speed: 'standard' | 'fast'): bigint | null {
  const threshold = speed === 'fast' ? FINALITY.fast : FINALITY.standard
  return tiers.find((candidate) => candidate.finalityThreshold === threshold)?.forwardFee?.med ?? null
}

/**
 * maxFee for a forwarded burn: the buffered protocol fee for the speed (as in `maxFeeFor`) plus Circle's quoted
 * Forwarding Service fee. It must cover both, or Circle runs the transfer as Standard with forwarding. A missing
 * forwarding quote is an error, never a guess.
 */
export function maxFeeForForwarding(amount: bigint, tiers: FeeTier[], speed: 'standard' | 'fast'): bigint {
  const forward = forwardFeeFor(tiers, speed)
  if (forward === null) throw new AttestationError('invalid-response', 'Circle did not quote a Forwarding Service fee for this route.')
  return maxFeeFor(amount, tiers, speed) + forward
}

export async function getFastAllowance(environment: CctpEnvironment, signal?: AbortSignal): Promise<number> {
  const response = await irisFetch(`${IRIS_API[environment]}/v2/fastBurn/USDC/allowance`, { method: 'GET' }, signal)
  if (!response.ok) throw new AttestationError('invalid-response', `Circle's allowance service answered HTTP ${response.status}.`)
  const body: unknown = await response.json()
  if (!isRecord(body) || typeof body.allowance !== 'number') throw new AttestationError('invalid-response', 'Circle returned an unexpected allowance response.')
  return body.allowance
}

/** Asks Circle to re-sign a message whose attestation expired (POST /v2/reattest/{nonce}). Used only for recovery. */
export async function requestReattestation(environment: CctpEnvironment, eventNonce: Hex, signal?: AbortSignal): Promise<void> {
  if (!NONCE.test(eventNonce)) throw new AttestationError('invalid-response', 'The message nonce is not valid.')
  const response = await irisFetch(`${IRIS_API[environment]}/v2/reattest/${eventNonce}`, { method: 'POST' }, signal)
  if (!response.ok) throw new AttestationError('rejected', `Circle declined the re-attestation request (HTTP ${response.status}).`)
}
