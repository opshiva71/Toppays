import { useState } from 'react'
import { ChevronDown, Fingerprint, Info, Loader2, ShieldAlert, Zap } from 'lucide-react'
import { NetworkMark, NetworkPicker } from '@/components/bridge/NetworkPicker'
import { Sheet } from '@/components/Sheet'
import { fmtNative } from '@/components/bridge/TransferDetails'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { LARGE_AMOUNT_USDC } from '@/services/gateway/gatewayConfig'
import type { GatewayState } from '@/hooks/useGateway'

export function TransferPanel({ gateway }: { gateway: GatewayState }) {
  const [picking, setPicking] = useState(false)
  const [review, setReview] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const { destination, quote, transferAmount: amount, overview, recipientCheck, forwarder, destinationValidation, destinationValidating, destinationGas } = gateway
  const total = overview?.total
  const insufficient = amount !== null && total !== undefined && amount > total
  const validationFailed = destinationValidation !== undefined && !destinationValidation.ok
  const noGas = !forwarder && destinationGas !== undefined && destinationGas === 0n
  const large = amount !== null && amount >= LARGE_AMOUNT_USDC

  const label = (() => {
    if (gateway.busy) return 'Working…'
    if (!overview?.circleReachable) return overview ? 'Circle Gateway unreachable' : 'Reading your balance…'
    if (destinationValidating) return 'Checking network…'
    if (validationFailed) return 'Network unavailable'
    if (amount === null || amount === 0n) return 'Enter an amount'
    if (!recipientCheck.ok) return 'Check the recipient'
    if (insufficient) return 'Exceeds your unified balance'
    if (gateway.quoting && !quote) return 'Getting a quote…'
    if (gateway.quoteError && !quote) return 'Quote unavailable'
    if (!quote) return gateway.quoteStale ? 'Quote expired: refreshing…' : 'Getting a quote…'
    return 'Review transfer'
  })()
  const canReview = !gateway.busy && Boolean(quote) && recipientCheck.ok && !validationFailed && !insufficient

  const fees = quote ? (quote.maxFeeTotal === 0n ? 'No Circle fee' : `up to ${formatUsdc(quote.maxFeeTotal)} USDC`) : '—'
  const recipientShort = recipientCheck.ok ? recipientCheck.address : ''

  return (
    <div className="space-y-3" role="tabpanel" aria-label="Transfer">
      <div className="inner p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="label">Send to</span>
          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full border px-2.5 py-1 text-sm font-semibold" style={{ borderColor: 'var(--border)', background: 'var(--fill)' }} onClick={() => setPicking(true)} aria-label={`Destination network: ${destination.name}. Change`} disabled={gateway.busy}>
            <NetworkMark network={destination} size={24} />
            {destination.name}
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          Available to transfer: <span className="tabular-nums" data-testid="transfer-available">{total === undefined ? '…' : `${formatUsdc(total)} USDC`}</span>
        </p>
        <label className="mt-2 flex items-baseline gap-2">
          <span className="sr-only">Amount to transfer</span>
          <input className="display w-full min-w-0 bg-transparent text-4xl font-bold tabular-nums outline-none placeholder:text-slate-500 focus-visible:!outline-none" inputMode="decimal" autoComplete="off" placeholder="0.00" value={gateway.transferText} onChange={(event) => gateway.setTransferText(event.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount to transfer" />
          <span className="text-lg font-semibold" style={{ color: 'var(--muted)' }}>
            USDC
          </span>
        </label>
        {gateway.transferText !== '' && amount === null && (
          <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>
            Enter a USDC amount with at most 6 decimals.
          </p>
        )}
        <div className="mt-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
          {gateway.customRecipient === null ? (
            <p>
              Arrives in your wallet <span className="mono">{gateway.account?.slice(0, 6)}…{gateway.account?.slice(-4)}</span> on {destination.name}.{' '}
              <button type="button" className="font-semibold underline" style={{ color: 'var(--accent-hover)' }} onClick={() => gateway.setCustomRecipient('')}>
                Send to another address
              </button>
            </p>
          ) : (
            <div>
              <label className="label" htmlFor="gw-recipient">
                Recipient address
              </label>
              <input id="gw-recipient" className="field mono mt-1 w-full text-base sm:text-sm" value={gateway.customRecipient} onChange={(event) => gateway.setCustomRecipient(event.target.value)} placeholder="0x…" autoComplete="off" spellCheck={false} />
              {!recipientCheck.ok && gateway.customRecipient !== '' && (
                <p role="alert" className="mt-1" style={{ color: 'var(--danger)' }}>
                  {recipientCheck.message}
                </p>
              )}
              <button type="button" className="mt-1 font-semibold underline" style={{ color: 'var(--accent-hover)' }} onClick={() => gateway.setCustomRecipient(null)}>
                Use my own wallet
              </button>
            </div>
          )}
        </div>
      </div>

      <fieldset className="inner p-3" disabled={gateway.busy}>
        <legend className="label px-1">Who mints on {destination.name}?</legend>
        <div className="mt-1 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Minting mode">
          {[
            { value: false, title: 'I mint it', body: `Sign here, then confirm the mint in your wallet. You need ${destination.nativeCurrency.symbol} for gas on ${destination.name}.`, Icon: Fingerprint },
            { value: true, title: 'Circle mints it', body: 'Circle submits the mint for you. A forwarding fee is taken from your unified balance; no gas needed.', Icon: Zap },
          ].map(({ value, title, body, Icon }) => (
            <label key={title} className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm" style={{ borderColor: forwarder === value ? 'var(--accent)' : 'var(--border)', background: forwarder === value ? 'rgba(59,130,246,0.1)' : 'transparent' }}>
              <input type="radio" name="gw-mode" className="mt-1" checked={forwarder === value} onChange={() => gateway.setForwarder(value)} />
              <span>
                <span className="flex items-center gap-1.5 font-semibold">
                  <Icon className="size-4" aria-hidden="true" /> {title}
                </span>
                <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
                  {body}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <dl className="inner divide-y p-1 text-sm" style={{ borderColor: 'var(--border)' }} aria-label="Transfer summary" data-testid="transfer-summary">
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>You receive</dt>
          <dd className="tabular-nums">{quote ? `${formatUsdc(quote.amount)} USDC` : amount ? `${formatUsdc(amount)} USDC` : '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>Burned from</dt>
          <dd className="text-right">{quote ? quote.intents.map((entry) => `${formatUsdc(entry.intent.spec.value)} on ${entry.network.name}`).join(' + ') : '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>Circle fees {forwarder ? '(incl. forwarding)' : ''}</dt>
          <dd className="tabular-nums" data-testid="transfer-fee">{fees}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>Taken from your unified balance</dt>
          <dd className="tabular-nums">{quote ? `at most ${formatUsdc(quote.amount + quote.maxFeeTotal)} USDC` : '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>Gas on {destination.name}</dt>
          <dd>{forwarder ? 'Paid by Circle (in the fee)' : destinationGas === undefined ? '…' : `${fmtNative(destinationGas, destination.nativeCurrency.symbol)} in your wallet`}</dd>
        </div>
      </dl>
      <p className="text-xs" style={{ color: 'var(--subtle)' }}>
        Circle charges the real fee, never more than the cap shown. Gateway has no slippage: the recipient gets exactly the amount. Transfers where Arc is the source or destination have no transfer fee.
      </p>

      {noGas && (
        <p role="alert" className="flex items-start gap-2 rounded-xl p-3 text-sm" style={{ background: 'rgba(251,191,36,0.1)', color: 'var(--warning)' }}>
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          You have no {destination.nativeCurrency.symbol} on {destination.name} to pay for the mint{destination.gasIsUsdc ? ' (Arc pays gas in USDC)' : ''}. Choose “Circle mints it”, or add some first.
        </p>
      )}
      {validationFailed && (
        <p role="alert" className="flex items-start gap-2 rounded-xl p-3 text-sm" style={{ background: 'rgba(248,113,113,0.1)', color: 'var(--danger)' }}>
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Gateway is not available on {destination.name} right now: {destinationValidation?.reason}. Nothing will be signed.
        </p>
      )}
      {gateway.quoteError && !quote && (
        <p role="alert" className="text-sm" style={{ color: 'var(--danger)' }}>
          {gateway.quoteError}
        </p>
      )}
      {gateway.error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--danger)' }}>
          {gateway.error}
        </p>
      )}
      <button type="button" className="btn btn-primary w-full" disabled={!canReview} onClick={() => { setConfirmed(false); setReview(true) }}>
        {(gateway.busy || (gateway.quoting && !quote)) && <Loader2 className="size-4 animate-spin" />} {label}
      </button>

      <NetworkPicker open={picking} title="Send to" networks={gateway.networks} selectedId={gateway.destinationId} describe={(item) => `Chain ${item.chainId} · domain ${item.domain}`} onSelect={gateway.selectDestination} onClose={() => setPicking(false)} />

      <Sheet open={review && Boolean(quote)} onClose={() => setReview(false)} title="Review your transfer">
        {quote && (
          <div className="space-y-3 text-sm" data-testid="transfer-review">
            <dl className="inner divide-y p-1" style={{ borderColor: 'var(--border)' }}>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>Amount</dt><dd className="tabular-nums">{formatUsdc(quote.amount)} USDC</dd></div>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>To network</dt><dd>{quote.destination.name}</dd></div>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>Recipient</dt><dd className="mono break-all text-right text-xs">{recipientShort}</dd></div>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>Burned from</dt><dd className="text-right">{quote.intents.map((entry) => `${formatUsdc(entry.intent.spec.value)} on ${entry.network.name}`).join(' + ')}</dd></div>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>Fees (at most)</dt><dd className="tabular-nums">{formatUsdc(quote.maxFeeTotal)} USDC</dd></div>
              <div className="flex justify-between gap-3 px-3 py-2.5"><dt style={{ color: 'var(--muted)' }}>Minted by</dt><dd>{quote.forwarder ? 'Circle (forwarding)' : 'You, in your wallet'}</dd></div>
            </dl>
            <p className="rounded-xl p-3 text-xs" style={{ background: 'rgba(251,191,36,0.1)', color: 'var(--warning)' }}>
              This moves real USDC on mainnet and cannot be reversed. You will {quote.intents.length > 1 ? `sign ${quote.intents.length} burn intents` : 'sign one burn intent'} (a free message, not a transaction){quote.forwarder ? '.' : ', then confirm the mint transaction within about 10 minutes.'}
            </p>
            {large && (
              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                I have checked the network, the recipient address and the amount.
              </label>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)] gap-2.5">
              <button type="button" className="btn btn-secondary" onClick={() => setReview(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={large && !confirmed} onClick={() => { setReview(false); void gateway.transfer() }}>
                <Fingerprint className="size-4 shrink-0" aria-hidden="true" /> <span className="whitespace-nowrap">Confirm and sign</span>
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  )
}
