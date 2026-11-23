/**
 * Saved Gateway deposits and transfers, so a refresh never loses track of money in flight. Records hold public
 * data only (hashes, amounts, the signed intent's salt and Circle's attestation, which is public by design).
 * Statuses are never trusted from storage: the service re-checks receipts and Circle before it reports a result.
 */

import type { Address, Hex } from 'viem'
import type { StorageLike } from '../cctp/cctpTransactionTracker'
import type { GatewayEnvironment } from './gatewayConfig'

export type DepositStatus = 'awaiting-approval' | 'approval-confirmed' | 'deposit-pending' | 'deposit-confirmed' | 'credited' | 'failed'

export interface GatewayDeposit {
  kind: 'deposit'
  id: string
  environment: GatewayEnvironment
  account: string
  networkId: string
  amount: string
  createdAt: number
  updatedAt: number
  approvalNeeded: boolean
  approvalTx?: Hex
  approvalConfirmed?: boolean
  depositTx?: Hex
  depositConfirmed?: boolean
  blockNumber?: string
  /** Circle's credited balance on this chain just before the deposit, to recognise when it is credited. */
  baseline?: string
  creditedAt?: number
  failure?: { stage: string; message: string }
}

export type TransferStatus = 'awaiting-signature' | 'submitting' | 'attestation-ready' | 'mint-pending' | 'forwarding' | 'completed' | 'failed' | 'expired'

export interface SavedIntent {
  domain: number
  networkId: string
  value: string
  maxFee: string
  salt: Hex
  transferSpecHash: Hex
}

export interface GatewayTransfer {
  kind: 'transfer'
  id: string
  environment: GatewayEnvironment
  account: string
  destinationId: string
  recipient: Address
  /** Total minted to the recipient, base units. */
  amount: string
  forwarder: boolean
  intents: SavedIntent[]
  createdAt: number
  updatedAt: number
  status: TransferStatus
  apiTransferId?: string
  attestation?: Hex
  attestationSignature?: Hex
  expirationBlock?: string
  /** Fees Circle reports having charged, base units. */
  feeCharged?: string
  mintTx?: Hex
  received?: string
  balanceCheck?: 'verified' | 'inconclusive'
  note?: string
  failure?: { stage: string; message: string }
}

export type GatewayRecord = GatewayDeposit | GatewayTransfer

const KEY = 'toppay.gateway.v1'
const MAX_RECORDS = 100

function isRecord(value: unknown): value is GatewayRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (record.kind === 'deposit' || record.kind === 'transfer') && typeof record.id === 'string' && typeof record.account === 'string' && (record.environment === 'mainnet' || record.environment === 'testnet') && typeof record.createdAt === 'number'
}

export class GatewayStore {
  private records: GatewayRecord[]
  private snapshot: readonly GatewayRecord[]
  private readonly listeners = new Set<() => void>()

  constructor(private readonly storage: StorageLike | null) {
    this.records = this.load()
    this.snapshot = this.records
  }

  private load(): GatewayRecord[] {
    if (!this.storage) return []
    try {
      const raw = this.storage.getItem(KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed.filter(isRecord) : []
    } catch {
      return []
    }
  }

  private persist() {
    this.records = [...this.records].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RECORDS)
    this.snapshot = this.records
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.records))
    } catch {
      /* storage full or unavailable: this session still works from memory */
    }
    this.listeners.forEach((listener) => listener())
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getSnapshot = (): readonly GatewayRecord[] => this.snapshot

  get(id: string): GatewayRecord | undefined {
    return this.records.find((record) => record.id === id)
  }

  forAccount(account: string, environment: GatewayEnvironment): GatewayRecord[] {
    return this.records.filter((record) => record.account.toLowerCase() === account.toLowerCase() && record.environment === environment)
  }

  upsert<T extends GatewayRecord>(next: T): T {
    const merged = { ...next, updatedAt: Date.now() }
    const index = this.records.findIndex((record) => record.id === next.id)
    if (index >= 0) this.records[index] = merged
    else this.records.push(merged)
    this.persist()
    return merged
  }

  patch<T extends GatewayRecord>(id: string, changes: Partial<T>): T {
    const current = this.get(id) as T | undefined
    if (!current) throw new Error('That Gateway record no longer exists.')
    return this.upsert({ ...current, ...changes })
  }
}

export const newGatewayId = (): string => `gw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

export const DEPOSIT_LABEL: Record<DepositStatus, string> = {
  'awaiting-approval': 'Awaiting approval',
  'approval-confirmed': 'Approval confirmed',
  'deposit-pending': 'Deposit pending',
  'deposit-confirmed': 'Deposit confirmed, waiting for credit',
  credited: 'Credited to unified balance',
  failed: 'Failed',
}

export const TRANSFER_LABEL: Record<TransferStatus, string> = {
  'awaiting-signature': 'Awaiting signature',
  submitting: 'Submitting to Circle',
  'attestation-ready': 'Attestation ready to mint',
  'mint-pending': 'Mint pending',
  forwarding: 'Circle is minting',
  completed: 'Completed',
  failed: 'Failed',
  expired: 'Expired, balance restored',
}

/** The deposit's status from the facts we hold. */
export function depositStatus(deposit: GatewayDeposit): DepositStatus {
  if (deposit.creditedAt) return 'credited'
  if (deposit.failure) return 'failed'
  if (deposit.depositConfirmed) return 'deposit-confirmed'
  if (deposit.depositTx) return 'deposit-pending'
  if (!deposit.approvalNeeded || deposit.approvalConfirmed) return 'approval-confirmed'
  return 'awaiting-approval'
}
