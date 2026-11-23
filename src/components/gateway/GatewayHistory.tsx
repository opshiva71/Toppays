import { Loader2 } from 'lucide-react'
import { CollapsibleSection } from '@/components/bridge/Collapsible'
import { HashLine } from '@/components/bridge/TransferCard'
import { StatusBadge, type BadgeStatus } from '@/components/StatusBadge'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { gatewayNetworks } from '@/services/gateway/gatewayConfig'
import { DEPOSIT_LABEL, TRANSFER_LABEL, depositStatus, type GatewayDeposit, type GatewayRecord, type GatewayTransfer } from '@/services/gateway/gatewayTracker'
import { isTransferRunnable } from '@/services/gateway/gatewayService'
import type { GatewayState } from '@/hooks/useGateway'

const nameOf = (id: string) => gatewayNetworks('mainnet').find((network) => network.id === id)?.name ?? id
const networkOf = (id: string) => gatewayNetworks('mainnet').find((network) => network.id === id)

function depositBadge(deposit: GatewayDeposit): { status: BadgeStatus; label: string } {
  const status = depositStatus(deposit)
  return { status: status === 'credited' ? 'confirmed' : status === 'failed' ? 'failed' : 'pending', label: DEPOSIT_LABEL[status] }
}
function transferBadge(transfer: GatewayTransfer): { status: BadgeStatus; label: string } {
  const label = TRANSFER_LABEL[transfer.status]
  if (transfer.status === 'completed') return { status: 'confirmed', label }
  if (transfer.status === 'failed') return { status: 'failed', label }
  if (transfer.status === 'expired') return { status: 'cancelled', label }
  return { status: 'pending', label }
}

function Card({ record, gateway }: { record: GatewayRecord; gateway: GatewayState }) {
  const active = gateway.activeId === record.id
  const when = new Date(record.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  if (record.kind === 'deposit') {
    const network = networkOf(record.networkId)
    const badge = depositBadge(record)
    const canResume = depositStatus(record) !== 'credited' && (Boolean(record.depositTx) || Boolean(record.failure)) && !gateway.busy
    return (
      <li className="inner p-4" data-testid="gateway-record" data-kind="deposit">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Deposit on {nameOf(record.networkId)}</p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>{when}</p>
          </div>
          <StatusBadge status={badge.status} label={active ? 'Working…' : badge.label} />
        </div>
        <p className="mt-2 text-lg font-semibold tabular-nums">{formatUsdc(BigInt(record.amount))} USDC</p>
        <div className="mt-2 space-y-0.5">
          {record.approvalNeeded ? <HashLine label="Approval tx" hash={record.approvalTx} network={network} /> : <p className="text-xs" style={{ color: 'var(--muted)' }}>Approval: not needed</p>}
          <HashLine label="Deposit tx" hash={record.depositTx} network={network} />
        </div>
        {record.failure && <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>{record.failure.message}</p>}
        {canResume && (
          <button type="button" className="btn btn-secondary mt-3 !min-h-10" onClick={() => void gateway.resume(record.id)}>
            {active && <Loader2 className="size-4 animate-spin" />} Continue
          </button>
        )}
      </li>
    )
  }
  const destination = networkOf(record.destinationId)
  const badge = transferBadge(record)
  const canResume = isTransferRunnable(record) && !gateway.busy && !(record.forwarder && record.status === 'forwarding' && false)
  return (
    <li className="inner p-4" data-testid="gateway-record" data-kind="transfer">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Transfer to {nameOf(record.destinationId)}</p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            {when} · {record.forwarder ? 'Circle mints' : 'You mint'}
          </p>
        </div>
        <StatusBadge status={badge.status} label={active ? 'Working…' : badge.label} />
      </div>
      <p className="mt-2 text-lg font-semibold tabular-nums">{formatUsdc(BigInt(record.amount))} USDC</p>
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        Burned from {record.intents.map((intent) => `${formatUsdc(BigInt(intent.value))} on ${nameOf(intent.networkId)}`).join(' + ')} · fee cap {formatUsdc(record.intents.reduce((sum, intent) => sum + BigInt(intent.maxFee), 0n))} USDC
        {record.feeCharged ? ` · Circle charged ${formatUsdc(BigInt(record.feeCharged))}` : ''}
      </p>
      <div className="mt-2 space-y-0.5">
        <HashLine label="Mint tx" hash={record.mintTx} network={destination} />
        {record.received && <p className="text-xs" style={{ color: 'var(--muted)' }}>Received {formatUsdc(BigInt(record.received))} USDC · balance check {record.balanceCheck}</p>}
        {record.intents.length === 1 && <HashLine label="Transfer id (spec hash)" hash={record.intents[0].transferSpecHash} />}
      </div>
      {record.note && <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>{record.note}</p>}
      {record.failure && record.status !== 'completed' && <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>{record.failure.message}</p>}
      {canResume && (
        <button type="button" className="btn btn-secondary mt-3 !min-h-10" onClick={() => void gateway.resume(record.id)}>
          {active && <Loader2 className="size-4 animate-spin" />} {record.status === 'forwarding' ? 'Check status' : 'Continue (mint)'}
        </button>
      )}
    </li>
  )
}

export function GatewayHistory({ gateway }: { gateway: GatewayState }) {
  const records = gateway.records
  const summary = records.length === 0 ? 'No activity' : `${records.length} ${records.length === 1 ? 'item' : 'items'}${gateway.unfinished > 0 ? ` · ${gateway.unfinished} unfinished` : ''}`
  return (
    <section className="card p-4 sm:p-6" aria-label="Gateway history">
      <CollapsibleSection title="Gateway History" summary={summary} storageKey="toppay.gateway.history.open" className="">
        {records.length === 0 ? (
          <p className="inner mt-3 p-4 text-sm" style={{ color: 'var(--muted)' }}>
            Your Gateway deposits and transfers made with this wallet appear here. Nothing is shown unless you made it, and every status is checked against the chain or Circle.
          </p>
        ) : (
          <ul className="mt-3 space-y-3" aria-label="Your Gateway deposits and transfers">
            {records.map((record) => (
              <Card key={record.id} record={record} gateway={gateway} />
            ))}
          </ul>
        )}
      </CollapsibleSection>
    </section>
  )
}
