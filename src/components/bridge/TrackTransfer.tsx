import { useState } from 'react'
import { AlertTriangle, ArrowRight, Loader2, RefreshCw, Search } from 'lucide-react'
import type { CctpBridge } from '@/hooks/useCctpBridge'
import { findNetwork } from '@/services/cctp/cctpConfig'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { nextStep, statusOf, type BridgeTransfer } from '@/services/cctp/cctpTransactionTracker'
import { formatDateTime } from '@/lib/format'
import { HashLine, StageRows, TransferBadge } from './TransferCard'
import { NetworkMark } from './NetworkPicker'

const HOW: Record<'saved' | 'transaction' | 'nonce', string> = {
  saved: 'Found in your saved transfers on this device.',
  transaction: 'Found by reading the source transaction from the chain.',
  nonce: 'Found through Circle’s attestation service (event nonce), then verified against the source transaction.',
}

function TrackResult({ transfer, how, bridge }: { transfer: BridgeTransfer; how: keyof typeof HOW; bridge: CctpBridge }) {
  const source = findNetwork(transfer.environment, transfer.sourceId)
  const destination = findNetwork(transfer.environment, transfer.destinationId)
  const active = bridge.activeId === transfer.id
  const status = statusOf(transfer, active ? nextStep(transfer) : undefined)
  const step = nextStep(transfer)
  const canResume = !active && status !== 'completed'
  const resumeLabel = status === 'recovery-required' ? 'Retry mint' : step === 'mint' ? 'Complete transfer' : step === 'approve' || step === 'burn' ? 'Continue' : 'Resume tracking'
  const received = transfer.received ? `${formatUsdc(BigInt(transfer.received))} USDC` : '—'

  return (
    <section className="inner mt-3 p-4" aria-label="Tracked transfer" data-testid="tracked-transfer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {source && <NetworkMark network={source} size={32} />}
          <ArrowRight className="size-4 shrink-0" style={{ color: 'var(--subtle)' }} aria-hidden="true" />
          {destination && <NetworkMark network={destination} size={32} />}
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">
              {source?.name} → {destination?.name}
            </span>
            <span className="block text-[11px]" style={{ color: 'var(--subtle)' }}>
              {formatDateTime(Math.floor(transfer.createdAt / 1000))} · {transfer.speed === 'fast' ? 'Fast' : 'Standard'}
            </span>
          </span>
        </div>
        <TransferBadge transfer={transfer} active={active} />
      </div>
      <p className="mt-2 text-[11px]" style={{ color: 'var(--subtle)' }}>
        {HOW[how]}
      </p>

      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="label">Sent</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">{formatUsdc(BigInt(transfer.amount))} USDC</dd>
        </div>
        <div>
          <dt className="label">Received</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">{received}</dd>
        </div>
      </dl>

      <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
        <StageRows transfer={transfer} />
        <div className="mt-2 space-y-1">
          <HashLine label="Source tx" hash={transfer.burnTx} network={source} />
          <HashLine label="Destination tx" hash={transfer.mintTx} network={destination} />
          <HashLine label="CCTP message hash" hash={transfer.messageHash ?? transfer.sourceMessageHash} />
        </div>
        {!transfer.mintTx && (
          <p className="mt-2 text-[11px]" style={{ color: 'var(--subtle)' }}>
            {transfer.executedElsewhere ? 'The destination transaction could not be verified here, so no hash is shown.' : 'No destination transaction yet: the mint has not happened.'}
          </p>
        )}
      </div>

      {active && bridge.note && (
        <p className="mt-3 flex items-center gap-2 text-xs" style={{ color: 'var(--muted)' }} aria-live="polite">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> {bridge.note}
        </p>
      )}
      {transfer.note && (
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          {transfer.note}
        </p>
      )}
      {transfer.failure && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {transfer.failure.message}
        </p>
      )}
      {canResume && (
        <button type="button" className="btn btn-secondary mt-3 w-full sm:w-auto" disabled={bridge.busy} onClick={() => void bridge.resume(transfer.id)}>
          <RefreshCw className="size-4" aria-hidden="true" /> {resumeLabel}
        </button>
      )}
    </section>
  )
}

/** "Track an Existing Transfer": looks a transfer up from a hash using real chain and Circle data only. */
export function TrackTransferPanel({ bridge }: { bridge: CctpBridge }) {
  const [networkId, setNetworkId] = useState(bridge.sourceId)
  const [input, setInput] = useState('')
  const network = findNetwork('mainnet', networkId)
  const tracked = bridge.tracked ? bridge.transfers.find((item) => item.id === bridge.tracked?.id) : undefined
  const ready = /^0x[0-9a-fA-F]{64}$/.test(input.trim())

  return (
    <div className="pt-3">
      <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
        Paste a CCTP message hash or the source transaction hash of a transfer from this wallet, and choose the network it was sent from. TopPay reads the transfer from the chain and Circle, checks it, and follows it from there. Message hashes are matched against transfers saved on this device; on another device, use the source transaction hash.
      </p>
      <form
        className="mt-3 grid gap-2 sm:grid-cols-[170px_1fr]"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !bridge.tracking) void bridge.track(networkId, input)
        }}
      >
        <label className="block">
          <span className="label">Source network</span>
          <select className="field mt-1 text-base sm:text-sm" value={networkId} onChange={(event) => { setNetworkId(event.target.value); bridge.clearTrack() }} aria-label="Source network of the transfer">
            {bridge.networks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">CCTP message hash or transaction hash</span>
          <input
            className="field mono mt-1 text-base sm:text-sm"
            aria-label="CCTP message hash or transaction hash"
            placeholder="0x…"
            value={input}
            onChange={(event) => { setInput(event.target.value.trim()); bridge.clearTrack() }}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button type="submit" className="btn btn-secondary sm:col-span-2" disabled={!ready || bridge.tracking}>
          {bridge.tracking ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Search className="size-4" aria-hidden="true" />}
          Track Transfer
        </button>
      </form>
      {input.length > 0 && !ready && (
        <p className="mt-2 text-xs" style={{ color: 'var(--danger)' }} role="alert">
          A hash is 66 characters: 0x followed by 64 hexadecimal characters.
        </p>
      )}
      {bridge.tracking && (
        <p className="mt-3 flex items-center gap-2 text-sm" style={{ color: 'var(--muted)' }} role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Searching your saved transfers, {network?.name ?? 'the network'} and Circle…
        </p>
      )}
      {bridge.trackError && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {bridge.trackError}
        </p>
      )}
      {tracked && bridge.tracked && <TrackResult transfer={tracked} how={bridge.tracked.how} bridge={bridge} />}
    </div>
  )
}
