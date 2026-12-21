import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowDownUp, CheckCircle2, ChevronDown, Clock, Fuel, History, Loader2, Search, ShieldCheck, UserCheck, Workflow, Zap } from 'lucide-react'
import { TokenUSDC } from '@web3icons/react'
import { NetworkMark, NetworkPicker } from '@/components/bridge/NetworkPicker'
import { CollapsibleSection } from '@/components/bridge/Collapsible'
import { TrackTransferPanel } from '@/components/bridge/TrackTransfer'
import { TransferCard, TransferSteps } from '@/components/bridge/TransferCard'
import { TransferDetails } from '@/components/bridge/TransferDetails'
import { shortAddress } from '@/lib/format'
import type { CctpBridge } from '@/hooks/useCctpBridge'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { STATUS_LABEL, statusOf } from '@/services/cctp/cctpTransactionTracker'

/** Native USDC bridge on Circle CCTP V2. Every number comes from the chain or Circle's API; estimates are labeled. */
export function BridgePage({ bridge }: { bridge: CctpBridge }) {
  const [picker, setPicker] = useState<'from' | 'to' | null>(null)
  const {
    source, destination, amountText, amount, speed, quote, balance, sourceGas, destinationGas, sourceFee, transfers, activeId, busy, error,
  } = bridge

  const reserve = useMemo(() => {
    if (!source.gasIsUsdc) return 0n
    const fee = sourceFee ? (sourceFee.nativeWei + 10n ** 12n - 1n) / 10n ** 12n : 0n
    return fee + 20_000n // plus 0.02 USDC of headroom for Arc's USDC-denominated gas
  }, [source, sourceFee])
  const maxAmount = balance !== undefined ? (balance > reserve ? balance - reserve : 0n) : undefined

  const overBalance = amount !== null && balance !== undefined && amount > balance
  const leavesNoGas = amount !== null && balance !== undefined && source.gasIsUsdc === true && amount <= balance && amount + reserve > balance
  const noSourceGas = sourceGas !== undefined && sourceGas === 0n && !source.gasIsUsdc
  const reasons = [...(quote?.verdict.reasons ?? [])]
  if (leavesNoGas) reasons.push('Leave a little USDC in your wallet to pay the network fee on Arc.')
  if (noSourceGas) reasons.push(`You need some ${source.nativeCurrency.symbol} on ${source.name} to pay the network fee.`)
  if (!bridge.recipientCheck.ok) reasons.push(bridge.recipientCheck.message)

  const active = activeId ? transfers.find((item) => item.id === activeId) : undefined
  const pending = transfers.filter((item) => statusOf(item) !== 'completed' && statusOf(item) !== 'failed')

  const label = (() => {
    if (busy) return 'Transfer in progress…'
    if (bridge.validating) return 'Checking networks…'
    if (amount === null || amount === 0n) return 'Enter an amount'
    if (overBalance) return 'Insufficient USDC balance'
    if (!quote) return bridge.quoting ? 'Getting quote…' : 'Quote unavailable'
    if (reasons.length > 0) return 'Route unavailable'
    return quote.approvalNeeded ? 'Approve and bridge' : 'Bridge USDC'
  })()
  const canBridge = !busy && Boolean(quote) && quote?.verdict.ok === true && reasons.length === 0 && !bridge.validating

  // The estimate comes only from a verified quote for this exact route and speed: never a guess from the typed amount.
  const estimatedReceive = quote ? formatUsdc(quote.estimatedReceive) : '…'

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 sm:space-y-5">
      <section className="card p-4 sm:p-6" aria-label="Bridge USDC">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="display text-xl font-semibold">Native USDC bridge</h2>
          <span className="chip px-2.5 py-1 text-[11px] font-semibold" style={{ color: 'var(--accent-hover)' }}>
            <ShieldCheck className="size-3.5" aria-hidden="true" /> Circle CCTP V2
          </span>
        </div>
        <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>
          Burns USDC on one network and mints native USDC on another. No wrapped tokens, no liquidity pool.
        </p>

        {/* From */}
        <div className="inner mt-4 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="label">From</span>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              {balance !== undefined ? `Balance ${formatUsdc(balance)} USDC` : bridge.balanceError ? 'Balance unavailable' : 'Reading balance…'}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <button type="button" onClick={() => setPicker('from')} className="chip flex min-h-11 shrink-0 items-center gap-2 py-1 pl-1.5 pr-3 text-sm font-semibold" aria-label={`From network: ${source.name}. Change`}>
              <NetworkMark network={source} size={30} /> {source.name} <ChevronDown className="size-4" aria-hidden="true" />
            </button>
            <input
              inputMode="decimal"
              aria-label="USDC amount to bridge"
              className="display min-w-0 flex-1 bg-transparent text-right text-3xl font-bold tabular-nums outline-none placeholder:text-slate-600"
              placeholder="0.00"
              value={amountText}
              onChange={(event) => bridge.setAmountText(event.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5" style={{ color: 'var(--subtle)' }}>
              <TokenUSDC variant="branded" size={16} /> USDC
            </span>
            <button type="button" className="font-semibold disabled:opacity-40" style={{ color: 'var(--accent-hover)' }} disabled={!maxAmount || maxAmount === 0n} onClick={() => maxAmount && bridge.setAmountText(formatUsdc(maxAmount))}>
              MAX
            </button>
          </div>
        </div>

        <div className="relative z-10 -my-3 flex justify-center">
          <button type="button" onClick={bridge.swapNetworks} disabled={busy} aria-label="Swap source and destination networks" className="btn btn-secondary !size-11 !min-h-11 !rounded-full !px-0 disabled:opacity-50" style={{ background: 'var(--card)' }}>
            <ArrowDownUp className="size-[18px]" />
          </button>
        </div>

        {/* To */}
        <div className="inner p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="label">To</span>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              Estimate
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <button type="button" onClick={() => setPicker('to')} className="chip flex min-h-11 shrink-0 items-center gap-2 py-1 pl-1.5 pr-3 text-sm font-semibold" aria-label={`To network: ${destination.name}. Change`}>
              <NetworkMark network={destination} size={30} /> {destination.name} <ChevronDown className="size-4" aria-hidden="true" />
            </button>
            <p className="display min-w-0 flex-1 truncate text-right text-3xl font-bold tabular-nums" style={{ color: amount ? undefined : 'var(--subtle)' }} aria-label="Estimated USDC received">
              {amount ? estimatedReceive : '0.00'}
            </p>
          </div>
          <div className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
            {bridge.customRecipient === null ? (
              <span>
                Arrives in your wallet <span className="mono">{bridge.account ? shortAddress(bridge.account) : ''}</span>.{' '}
                <button type="button" className="font-semibold" style={{ color: 'var(--accent-hover)' }} onClick={() => bridge.setCustomRecipient('')}>
                  Send to another address
                </button>
              </span>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="bridge-recipient" className="label block">
                  Recipient on {destination.name}
                </label>
                <input id="bridge-recipient" className="field mono text-base sm:text-sm" placeholder="0x…" value={bridge.customRecipient} onChange={(event) => bridge.setCustomRecipient(event.target.value.trim())} autoComplete="off" spellCheck={false} />
                <button type="button" className="font-semibold" style={{ color: 'var(--accent-hover)' }} onClick={() => bridge.setCustomRecipient(null)}>
                  Use my wallet instead
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Speed */}
        <div className="mt-4" role="radiogroup" aria-label="Transfer speed">
          <span className="label">Speed</span>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {(['standard', 'fast'] as const).map((option) => {
              const disabled = option === 'fast' && !source.fastTransferSource
              const selected = speed === option
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled || busy}
                  onClick={() => bridge.setSpeed(option)}
                  className="inner min-h-[64px] p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                  style={selected ? { outline: '2px solid var(--accent)' } : undefined}
                >
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    {option === 'fast' ? <Zap className="size-4" style={{ color: 'var(--warning)' }} aria-hidden="true" /> : <Clock className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />}
                    {option === 'fast' ? 'Fast' : 'Standard'}
                  </span>
                  <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--muted)' }}>
                    {option === 'fast' ? (disabled ? `Not offered from ${source.name}` : `${source.fastTime ?? 'seconds'} · small fee`) : `${source.standardTime} · no fee`}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Who completes the transfer on the destination */}
        <div className="mt-4" role="radiogroup" aria-label="Who completes the transfer">
          <span className="label">Completion</span>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {([false, true] as const).map((option) => {
              const disabled = option && !destination.forwardingDestination
              const selected = bridge.forward === option
              return (
                <button
                  key={String(option)}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled || busy}
                  onClick={() => bridge.setForward(option)}
                  className="inner min-h-[64px] p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                  style={selected ? { outline: '2px solid var(--accent)' } : undefined}
                >
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    {option ? <Workflow className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" /> : <UserCheck className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />}
                    {option ? 'Circle mints it' : 'I mint it'}
                  </span>
                  <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--muted)' }}>
                    {option
                      ? disabled
                        ? `Not offered to ${destination.name}`
                        : `No ${destination.nativeCurrency.symbol} needed on ${destination.name}${selected && quote?.forwardFee != null ? ` · ${formatUsdc(quote.forwardFee)} USDC fee` : ' · small forwarding fee'}`
                      : `You sign the mint on ${destination.name} · no extra fee`}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <TransferDetails bridge={bridge} />

        {!bridge.forward && destinationGas !== undefined && destinationGas === 0n && (
          <p className="mt-3 flex items-start gap-2 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)' }}>
            <Fuel className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            You have no {destination.nativeCurrency.symbol} on {destination.name} to pay for the final mint
            {destination.gasIsUsdc ? ' (Arc pays gas in USDC)' : ''}. Your USDC stays safe if you wait, and you can add some and complete the transfer from Bridge history.
          </p>
        )}

        {reasons.length > 0 && amount !== null && amount > 0n && (
          <ul role="alert" className="mt-3 space-y-1.5 rounded-xl p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
            {reasons.map((reason) => (
              <li key={reason} className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {reason}
              </li>
            ))}
          </ul>
        )}
        {bridge.quoteError && (
          <p role="alert" className="mt-3 text-xs" style={{ color: 'var(--danger)' }}>
            Could not read the transfer details: {bridge.quoteError}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 flex items-start justify-between gap-3 rounded-xl p-3 text-sm" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
            <span>{error}</span>
            <button type="button" className="shrink-0 text-xs font-semibold underline" onClick={() => bridge.setError(null)}>
              Dismiss
            </button>
          </p>
        )}

        <button type="button" className="btn btn-primary mt-4 w-full" disabled={!canBridge} onClick={() => void bridge.start()}>
          {busy || bridge.quoting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null} {label}
        </button>
        <p className="mt-2 text-center text-[11px]" style={{ color: 'var(--subtle)' }}>
          Real USDC on real networks. Transfers cannot be reversed. Start with a small amount.
        </p>
      </section>

      {active && (
        <section className="card p-4 sm:p-6" aria-label="Transfer in progress" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <h2 className="display text-lg font-semibold">Transfer in progress</h2>
            <span className="badge" style={{ color: 'var(--accent-hover)', background: 'color-mix(in srgb, var(--accent) 14%, transparent)' }}>
              {STATUS_LABEL[statusOf(active, undefined)]}
            </span>
          </div>
          <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>
            {bridge.note || 'Working…'}
          </p>
          <div className="mt-4">
            <TransferSteps transfer={active} active />
          </div>
          <p className="mt-4 flex items-start gap-2 text-xs" style={{ color: 'var(--muted)' }}>
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" style={{ color: 'var(--success)' }} aria-hidden="true" />
            You can leave this page. Once the burn is confirmed your USDC is safe, and Bridge history lets you finish the transfer at any time.
          </p>
        </section>
      )}

      <section className="card p-4 sm:p-6" aria-label="Bridge history and tracking">
        <CollapsibleSection
          className="mt-0"
          title="Bridge History"
          icon={<History className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />}
          summary={transfers.length === 0 ? 'No transfers' : `${transfers.length} transfer${transfers.length === 1 ? '' : 's'}${pending.length > 0 ? ` · ${pending.length} unfinished` : ''}`}
          storageKey="toppay.bridge.history.open"
        >
          {transfers.length === 0 ? (
            <p className="px-1 pt-3 text-sm" style={{ color: 'var(--muted)' }}>
              Your bridge transfers will appear here, saved on this device so you can refresh or come back and finish them. Nothing is shown unless you made a real transfer.
            </p>
          ) : (
            <ul className="space-y-3 pt-3" aria-label="Your bridge transfers">
              {transfers.map((item) => (
                <TransferCard key={item.id} transfer={item} active={item.id === activeId} disabled={busy} onResume={(id) => void bridge.resume(id)} />
              ))}
            </ul>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          className="mt-3"
          title="Track an Existing Transfer"
          icon={<Search className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />}
          storageKey="toppay.bridge.track.open"
        >
          <TrackTransferPanel bridge={bridge} />
        </CollapsibleSection>
      </section>

      <NetworkPicker
        open={picker !== null}
        title={picker === 'from' ? 'Bridge from' : 'Bridge to'}
        networks={bridge.networks}
        selectedId={picker === 'from' ? bridge.sourceId : bridge.destinationId}
        onSelect={(id) => (picker === 'from' ? bridge.selectSource(id) : bridge.selectDestination(id))}
        onClose={() => setPicker(null)}
      />
    </div>
  )
}
