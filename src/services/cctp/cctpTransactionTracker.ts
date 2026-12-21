/**
 * Bridge transfer records, persisted so a page refresh never loses a transfer. A record holds only public data
 * (hashes, amounts, the public CCTP message and Circle's public attestation): no keys and no secrets.
 *
 * The record keeps FACTS (which transactions exist, whether they were confirmed). The user-facing status is
 * derived from those facts, and `reconcileTransfer` re-checks them against the chain on resume, so a stale or
 * tampered local record can never mark a transfer completed on its own.
 */

import type { Address, Hash, Hex } from 'viem'
import type { CctpEnvironment } from './cctpConfig'

export type TransferStatus =
  | 'awaiting-approval'
  | 'approval-confirmed'
  | 'source-pending'
  | 'source-confirmed'
  | 'awaiting-attestation'
  | 'attestation-complete'
  | 'destination-pending'
  | 'completed'
  | 'failed'
  | 'recovery-required'

export const STATUS_LABEL: Record<TransferStatus, string> = {
  'awaiting-approval': 'Awaiting Approval',
  'approval-confirmed': 'Approval Confirmed',
  'source-pending': 'Source Transaction Pending',
  'source-confirmed': 'Source Transaction Confirmed',
  'awaiting-attestation': 'Waiting for Circle Attestation',
  'attestation-complete': 'Attestation Completed',
  'destination-pending': 'Destination Transaction Pending',
  completed: 'Completed',
  failed: 'Failed',
  'recovery-required': 'Recovery Required',
}

export type Step = 'approve' | 'burn' | 'await-burn' | 'attest' | 'forward' | 'mint' | 'done'

export interface BridgeTransfer {
  v: 1
  id: string
  environment: CctpEnvironment
  /** The wallet that owns this transfer (lowercase). */
  account: Address
  recipient: Address
  sourceId: string
  destinationId: string
  sourceDomain: number
  destinationDomain: number
  /** USDC base units (6 decimals) as a decimal string. */
  amount: string
  speed: 'standard' | 'fast'
  maxFee: string
  minFinalityThreshold: number
  createdAt: number
  updatedAt: number

  approvalNeeded: boolean
  approvalTx?: Hash
  approvalConfirmed: boolean

  burnTx?: Hash
  burnConfirmed: boolean
  /** The message exactly as emitted by the source transaction, and its hash. */
  message?: Hex
  sourceMessageHash?: Hex

  /** Circle's attested copy (nonce and fee filled in), its hash, nonce and signatures. */
  attestedMessage?: Hex
  messageHash?: Hex
  eventNonce?: Hex
  attestation?: Hex

  mintTx?: Hash
  mintConfirmed: boolean
  /** USDC base units actually minted to the recipient, from the destination receipt. */
  received?: string
  feeCollected?: string
  /** 'verified' only when the recipient's USDC balance rose by what the mint event says. */
  balanceCheck?: 'verified' | 'inconclusive'
  /** Set when the message was executed by someone else (nonce already used); no mint receipt is available then. */
  executedElsewhere?: boolean
  /** Circle's report of the destination mint tx: a hint that is verified against the destination receipt before it is used. */
  mintTxHint?: Hex

  failure?: { stage: Step; message: string; at: number }
  /** Set only when verified onchain: the USDC is burned, the message is unused, and the mint must be retried (or re-attested). */
  recovery?: { reason: string; at: number }
  /** A plain-language note about something worth knowing (for example the mint was executed by another address). */
  note?: string

  /** Circle Forwarding Service: Circle mints on the destination, so the user needs no gas there. */
  forward?: boolean
  /** Circle's quoted Forwarding Service fee at the time of the quote (USDC base units). Part of maxFee. */
  forwardFee?: string
  /** When the app first began waiting for Circle's forwarded mint (saved, so a refresh does not restart the wait). */
  forwardWaitStart?: number
  /** Set when the Forwarding Service reported a failure or did not mint in time: the attestation is still valid, so the user can mint by hand. */
  forwardFailed?: boolean
  /** True once a forwarded mint was verified against its destination receipt. */
  forwarded?: boolean
}

/** The next step still to do, from the facts alone. */
export function nextStep(transfer: BridgeTransfer): Step {
  if (transfer.mintConfirmed || transfer.executedElsewhere) return 'done'
  if (transfer.attestation && transfer.attestedMessage) return transfer.forward && !transfer.forwardFailed ? 'forward' : 'mint'
  if (transfer.burnConfirmed && transfer.message) return 'attest'
  if (transfer.burnTx) return 'await-burn'
  if (!transfer.approvalNeeded || transfer.approvalConfirmed) return 'burn'
  return 'approve'
}

/** The user-facing status, derived from the facts. */
export function statusOf(transfer: BridgeTransfer, activeStep?: Step): TransferStatus {
  if (transfer.mintConfirmed || transfer.executedElsewhere) return 'completed'
  if (transfer.recovery) return 'recovery-required'
  if (transfer.failure) return 'failed'
  const step = nextStep(transfer)
  switch (step) {
    case 'approve':
      return 'awaiting-approval'
    case 'burn':
      return 'approval-confirmed'
    case 'await-burn':
      return 'source-pending'
    case 'attest':
      return activeStep === 'attest' ? 'awaiting-attestation' : 'source-confirmed'
    case 'forward':
      return 'destination-pending'
    case 'mint':
      return transfer.mintTx ? 'destination-pending' : 'attestation-complete'
    default:
      return 'completed'
  }
}

/* --------------------------------- storage --------------------------------- */

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORAGE_KEY = 'toppay.cctp.transfers.v1'
const MAX_RECORDS = 100

function isTransfer(value: unknown): value is BridgeTransfer {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return record.v === 1 && typeof record.id === 'string' && typeof record.account === 'string' && typeof record.amount === 'string' && /^\d+$/.test(record.amount)
}

export class TransferTracker {
  private readonly storage: StorageLike | null
  private readonly listeners = new Set<() => void>()
  private records: BridgeTransfer[]
  private snapshot: readonly BridgeTransfer[]

  constructor(storage: StorageLike | null) {
    this.storage = storage
    this.records = this.load()
    this.snapshot = this.records
  }

  private load(): BridgeTransfer[] {
    if (!this.storage) return []
    try {
      const raw = this.storage.getItem(STORAGE_KEY)
      if (!raw) return []
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter(isTransfer) : []
    } catch {
      return []
    }
  }

  private persist() {
    this.records = [...this.records].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RECORDS)
    this.snapshot = this.records
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.records))
    } catch {
      // Storage full or unavailable: the in-memory records still work for this session.
    }
    this.listeners.forEach((listener) => listener())
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): readonly BridgeTransfer[] => this.snapshot

  get(id: string): BridgeTransfer | undefined {
    return this.records.find((record) => record.id === id)
  }

  forAccount(account: Address, environment: CctpEnvironment): BridgeTransfer[] {
    const key = account.toLowerCase()
    return this.records.filter((record) => record.account.toLowerCase() === key && record.environment === environment)
  }

  /** Adds a record, or merges changes into the one with the same id. Returns the stored record. */
  upsert(next: BridgeTransfer): BridgeTransfer {
    const stored = { ...next, updatedAt: Date.now() }
    const index = this.records.findIndex((record) => record.id === next.id)
    if (index >= 0) this.records = this.records.map((record, position) => (position === index ? stored : record))
    else this.records = [stored, ...this.records]
    this.persist()
    return stored
  }

  patch(id: string, changes: Partial<BridgeTransfer>): BridgeTransfer {
    const current = this.get(id)
    if (!current) throw new Error('Unknown bridge transfer.')
    return this.upsert({ ...current, ...changes })
  }

  /** An existing record for the same burn transaction (so tracking the same hash twice never duplicates). */
  findByBurnTx(account: Address, burnTx: Hash): BridgeTransfer | undefined {
    return this.records.find((record) => record.account.toLowerCase() === account.toLowerCase() && record.burnTx?.toLowerCase() === burnTx.toLowerCase())
  }
}

export function newTransferId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return `t_${Date.now().toString(36)}_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
