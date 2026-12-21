import { useId, useState } from 'react'
import { AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, Circle, Copy, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { copyText, formatDateTime, shortAddress } from '@/lib/format'
import { findNetwork, explorerTxUrl, type CctpNetwork } from '@/services/cctp/cctpConfig'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { STATUS_LABEL, nextStep, statusOf, type BridgeTransfer, type TransferStatus } from '@/services/cctp/cctpTransactionTracker'
import { NetworkMark } from './NetworkPicker'

const TONE: Record<TransferStatus, { color: string; bg: string }> = {
  'awaiting-approval': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  'approval-confirmed': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  'source-pending': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  'source-confirmed': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  'awaiting-attestation': { color: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 14%, transparent)' },
  'attestation-complete': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  'destination-pending': { color: 'var(--accent-hover)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  completed: { color: 'var(--success)', bg: 'color-mix(in srgb, var(--success) 14%, transparent)' },
  failed: { color: 'var(--danger)', bg: 'color-mix(in srgb, var(--danger) 14%, transparent)' },
  'recovery-required': { color: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 14%, transparent)' },
}

export function TransferBadge({ transfer, active }: { transfer: BridgeTransfer; active: boolean }) {
  const status = statusOf(transfer, active ? nextStep(transfer) : undefined)
  const tone = TONE[status]
  const label = transfer.forward && status === 'destination-pending' ? 'Circle Minting on Destination' : STATUS_LABEL[status]
  return (
    <span className="badge" style={{ color: tone.color, background: tone.bg }}>
      {active && status !== 'completed' && status !== 'failed' ? <Loader2 className="size-3 animate-spin" aria-hidden="true" /> : null}
      {label}
    </span>
  )
}

type StepState = 'done' | 'active' | 'waiting' | 'skipped' | 'failed'

/** The four stages of a CCTP transfer, derived from the verified facts in the record. */
export function stepsOf(transfer: BridgeTransfer, active: boolean): Array<{ label: string; state: StepState; hash?: string }> {
  const step = nextStep(transfer)
  const failed = Boolean(transfer.failure)
  const mark = (done: boolean, isCurrent: boolean): StepState => (done ? 'done' : isCurrent ? (failed && !active ? 'failed' : 'active') : 'waiting')
  const approveDone = !transfer.approvalNeeded || transfer.approvalConfirmed
  return [
    { label: transfer.approvalNeeded ? 'Approve USDC' : 'Approval not needed', state: transfer.approvalNeeded ? mark(approveDone, step === 'approve') : 'skipped', hash: transfer.approvalTx },
    { label: 'Burn USDC on source', state: mark(transfer.burnConfirmed, step === 'burn' || step === 'await-burn'), hash: transfer.burnTx },
    { label: 'Circle attestation', state: mark(Boolean(transfer.attestation), step === 'attest') },
    { label: transfer.forward && !transfer.forwardFailed ? 'Circle mints on destination' : 'Mint USDC on destination', state: mark(transfer.mintConfirmed || Boolean(transfer.executedElsewhere), step === 'mint' || step === 'forward'), hash: transfer.mintTx },
  ]
}

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done') return <CheckCircle2 className="size-5" style={{ color: 'var(--success)' }} aria-label="Done" />
  if (state === 'active') return <Loader2 className="size-5 animate-spin" style={{ color: 'var(--accent-hover)' }} aria-label="In progress" />
  if (state === 'failed') return <AlertTriangle className="size-5" style={{ color: 'var(--danger)' }} aria-label="Stopped" />
  if (state === 'skipped') return <Check className="size-5" style={{ color: 'var(--subtle)' }} aria-label="Skipped" />
  return <Circle className="size-5" style={{ color: 'var(--subtle)' }} aria-label="Waiting" />
}

export function TransferSteps({ transfer, active }: { transfer: BridgeTransfer; active: boolean }) {
  const source = findNetwork(transfer.environment, transfer.sourceId)
  const destination = findNetwork(transfer.environment, transfer.destinationId)
  const nets = [source, source, source, destination]
  return (
    <ol className="space-y-2.5" aria-label="Transfer progress">
      {stepsOf(transfer, active).map((item, index) => {
        const network = nets[index]
        return (
          <li key={item.label} className="flex items-center gap-3 text-sm">
            <StepIcon state={item.state} />
            <span className={item.state === 'waiting' ? '' : 'font-medium'} style={{ color: item.state === 'waiting' ? 'var(--muted)' : undefined }}>
              {item.label}
            </span>
            {item.hash && network && (
              <a href={explorerTxUrl(network, item.hash)} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex min-h-8 items-center gap-1 text-xs font-semibold" style={{ color: 'var(--accent-hover)' }}>
                {shortAddress(item.hash, 6, 4)} <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            )}
          </li>
        )
      })}
    </ol>
  )
}


type Tone = 'good' | 'wait' | 'bad' | 'neutral'

export interface StageFact {
  label: string
  value: string
  tone: Tone
}

const TONE_COLOR: Record<Tone, string> = { good: 'var(--success)', wait: 'var(--warning)', bad: 'var(--danger)', neutral: 'var(--muted)' }

/**
 * The state of each stage of a transfer, derived only from facts the app has verified and stored (receipts, the
 * attested message, the destination receipt). It never reports a stage as done on the strength of anything else.
 */
export function stageFacts(transfer: BridgeTransfer): { approval: StageFact; burn: StageFact; attestation: StageFact; mint: StageFact } {
  const approval: StageFact = !transfer.approvalNeeded
    ? { label: 'Approval', value: 'Not needed', tone: 'neutral' }
    : transfer.approvalConfirmed
      ? { label: 'Approval', value: 'Confirmed', tone: 'good' }
      : transfer.approvalTx
        ? { label: 'Approval', value: 'Pending', tone: 'wait' }
        : { label: 'Approval', value: 'Not sent yet', tone: 'wait' }
  const burn: StageFact = transfer.burnConfirmed
    ? { label: 'Burn USDC on source', value: 'Confirmed', tone: 'good' }
    : transfer.burnTx
      ? { label: 'Burn USDC on source', value: 'Pending', tone: 'wait' }
      : { label: 'Burn USDC on source', value: 'Not sent yet', tone: 'wait' }
  const attestation: StageFact = transfer.attestation
    ? { label: 'Circle attestation', value: 'Completed', tone: 'good' }
    : transfer.burnConfirmed
      ? { label: 'Circle attestation', value: 'Waiting for Circle', tone: 'wait' }
      : { label: 'Circle attestation', value: 'Not started', tone: 'neutral' }
  const forwarding = transfer.forward === true && !transfer.forwardFailed
  const mintLabel = forwarding ? 'Circle mints on destination' : 'Mint USDC on destination'
  const mint: StageFact = forwarding && transfer.mintConfirmed
    ? { label: mintLabel, value: 'Confirmed (minted by Circle)', tone: 'good' }
    : forwarding && !transfer.executedElsewhere && transfer.attestation
      ? { label: mintLabel, value: 'Circle is minting', tone: 'wait' }
      : forwarding && !transfer.executedElsewhere
        ? { label: mintLabel, value: 'Not minted yet', tone: 'neutral' }
    : transfer.mintConfirmed
    ? { label: 'Mint USDC on destination', value: 'Confirmed', tone: 'good' }
    : transfer.executedElsewhere
      ? { label: 'Mint USDC on destination', value: 'Executed (message already used)', tone: 'good' }
      : transfer.recovery
        ? { label: 'Mint USDC on destination', value: 'Recovery required', tone: 'bad' }
        : transfer.mintTx
          ? { label: 'Mint USDC on destination', value: 'Pending', tone: 'wait' }
          : { label: 'Mint USDC on destination', value: 'Not minted yet', tone: transfer.attestation ? 'wait' : 'neutral' }
  return { approval, burn, attestation, mint }
}

export function StageRows({ transfer }: { transfer: BridgeTransfer }) {
  const { approval, burn, attestation, mint } = stageFacts(transfer)
  return (
    <dl className="divide-y text-[13px]" style={{ borderColor: 'var(--border)' }} aria-label="Transfer stages">
      {[approval, burn, attestation, mint].map((fact) => (
        <div key={fact.label} className="flex items-center justify-between gap-3 py-2">
          <dt style={{ color: 'var(--muted)' }}>{fact.label}</dt>
          <dd className="text-right font-semibold" style={{ color: TONE_COLOR[fact.tone] }}>
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

interface TransferCardProps {
  transfer: BridgeTransfer
  active: boolean
  disabled: boolean
  onResume: (id: string) => void
  defaultExpanded?: boolean
}

export function HashLine({ label, hash, network }: { label: string; hash?: string; network?: CctpNetwork }) {
  const [copied, setCopied] = useState(false)
  if (!hash) return null
  const copy = async () => {
    if (await copyText(hash)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      <span className="flex min-w-0 items-center gap-1">
        <span className="mono truncate" title={hash}>
          {shortAddress(hash, 8, 6)}
        </span>
        <button
          type="button"
          className="btn btn-ghost !min-h-8 !w-8 !rounded-lg !px-0"
          aria-label={copied ? `${label} copied` : `Copy ${label}`}
          onClick={() => void copy()}
        >
          {copied ? <Check className="size-3.5" style={{ color: 'var(--success)' }} /> : <Copy className="size-3.5" />}
        </button>
        {network && (
          <a href={explorerTxUrl(network, hash)} target="_blank" rel="noopener noreferrer" aria-label={`View ${label} on the explorer`} className="btn btn-ghost !min-h-8 !w-8 !rounded-lg !px-0">
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </span>
    </div>
  )
}

/** One entry in Bridge history: compact by default, with its own expandable details. */
export function TransferCard({ transfer, active, disabled, onResume, defaultExpanded = false }: TransferCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const detailsId = useId()
  const source = findNetwork(transfer.environment, transfer.sourceId)
  const destination = findNetwork(transfer.environment, transfer.destinationId)
  const status = statusOf(transfer, active ? nextStep(transfer) : undefined)
  const sent = formatUsdc(BigInt(transfer.amount))
  const received = transfer.received ? formatUsdc(BigInt(transfer.received)) : null
  const step = nextStep(transfer)
  const canResume = !active && status !== 'completed'
  const resumeLabel = status === 'recovery-required' ? 'Retry mint' : step === 'mint' ? 'Complete transfer' : step === 'approve' || step === 'burn' ? 'Continue' : 'Resume tracking'
  const routeName = `${source?.name ?? 'Unknown'} → ${destination?.name ?? 'Unknown'}`

  return (
    <li className="inner p-4" data-testid="bridge-transfer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {source && <NetworkMark network={source} size={32} />}
          <ArrowRight className="size-4 shrink-0" style={{ color: 'var(--subtle)' }} aria-hidden="true" />
          {destination && <NetworkMark network={destination} size={32} />}
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">{routeName}</span>
            <span className="block text-[11px]" style={{ color: 'var(--subtle)' }}>
              {formatDateTime(Math.floor(transfer.createdAt / 1000))} · {transfer.speed === 'fast' ? 'Fast' : 'Standard'}
            </span>
          </span>
        </div>
        <TransferBadge transfer={transfer} active={active} />
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="label">Sent</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">{sent} USDC</dd>
        </div>
        <div>
          <dt className="label">Received</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">{received ? `${received} USDC` : '—'}</dd>
        </div>
      </dl>

      {transfer.recovery && (
        <p role="status" className="mt-3 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)' }}>
          {transfer.recovery.reason}
        </p>
      )}
      {transfer.forwardFailed && !transfer.mintConfirmed && !transfer.executedElsewhere && transfer.note && (
        <p role="status" className="mt-3 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)' }}>
          {transfer.note}
        </p>
      )}
      {transfer.failure && !transfer.recovery && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {transfer.failure.message}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canResume && (
          <button type="button" className="btn btn-secondary !min-h-10" disabled={disabled} onClick={() => onResume(transfer.id)}>
            <RefreshCw className="size-4" aria-hidden="true" /> {resumeLabel}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost !min-h-10 ml-auto gap-1.5 text-xs"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`${expanded ? 'Hide' : 'Show'} details of the ${routeName} transfer`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Hide details' : 'Details'}
          <ChevronDown className="size-4 transition-transform duration-300 motion-reduce:transition-none" style={{ transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)' }} aria-hidden="true" />
        </button>
      </div>

      <div id={detailsId} className="collapse" data-open={expanded} ref={(node) => { if (node) node.inert = !expanded }}>
        <div className="collapse-inner">
          <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
            <StageRows transfer={transfer} />
            <div className="space-y-1">
              <HashLine label="Approval tx" hash={transfer.approvalTx} network={source} />
              <HashLine label="Source tx" hash={transfer.burnTx} network={source} />
              <HashLine label="Destination tx" hash={transfer.mintTx} network={destination} />
              <HashLine label="CCTP message hash" hash={transfer.messageHash ?? transfer.sourceMessageHash} />
            </div>
            {!transfer.messageHash && transfer.sourceMessageHash && (
              <p className="text-[11px]" style={{ color: 'var(--subtle)' }}>
                The message hash shown is from your burn transaction. Circle assigns the final one when it attests the transfer.
              </p>
            )}
            {transfer.note && (
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                {transfer.note}
              </p>
            )}
            {transfer.balanceCheck === 'inconclusive' && (
              <p className="text-xs" style={{ color: 'var(--subtle)' }}>
                The mint is confirmed by the receipt and Circle&apos;s mint event. The balance comparison was inconclusive, usually because other transactions changed the balance at the same time.
              </p>
            )}
          </div>
        </div>
      </div>
    </li>
  )
}
