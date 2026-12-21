import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { formatUnits } from 'viem'
import type { CctpBridge } from '@/hooks/useCctpBridge'
import { FINALITY } from '@/services/cctp/cctpConfig'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import { CollapsibleSection } from './Collapsible'

const SESSION_KEY = 'toppay.bridge.details.open'

/** An amount of the chain's gas token (18 decimals) as readable text. */
export function fmtNative(wei: bigint, symbol: string): string {
  const value = Number(formatUnits(wei, 18))
  const text = value === 0 ? '0' : value < 0.000001 ? '<0.000001' : value.toLocaleString('en-US', { maximumFractionDigits: value < 1 ? 6 : 4 })
  return `${text} ${symbol}`
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 text-[13px]">
      <div className="min-w-0">
        <dt style={{ color: 'var(--muted)' }}>{label}</dt>
        {hint && (
          <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--subtle)' }}>
            {hint}
          </p>
        )}
      </div>
      <dd className="shrink-0 text-right font-semibold tabular-nums">{children}</dd>
    </div>
  )
}

const MUTED = { color: 'var(--subtle)' } as const

/**
 * "Transfer Details": everything about the transfer in one collapsed-by-default section, so the main Bridge form
 * stays clean. Every value is read from the live application state or a verified response (the chain, Circle's
 * fee API, the network registry); while something is still loading it says so instead of showing a guess.
 */
export function TransferDetails({ bridge }: { bridge: CctpBridge }) {
  const { source, destination, amount, speed } = bridge

  // The hook only exposes a quote built for exactly this route, amount, speed and recipient.
  const quote = bridge.quote
  const hasAmount = amount !== null && amount > 0n
  const waiting = hasAmount && !quote && !bridge.quoteError

  const fee = (() => {
    if (!hasAmount) return { text: '—' }
    if (!quote) return { text: bridge.quoteError ? 'Unavailable' : 'Checking…' }
    if (!quote.feeVerified || quote.feeBps === null) return { text: 'Unavailable', hint: 'Circle’s fee service could not be read, so no fee is shown.' }
    if (quote.feeBps === 0) return { text: 'Free', hint: 'Verified: Circle’s fee service quotes 0 for this route and speed.' }
    return {
      text: `${formatUsdc(quote.protocolFeeEstimate)} USDC`,
      hint: `Circle quotes ${quote.feeBps} bps for this route. Taken from the amount minted. Up to ${formatUsdc(quote.maxFee)} USDC is allowed on the burn.`,
    }
  })()

  const approval = !hasAmount ? '—' : !quote ? (bridge.quoteError ? 'Unavailable' : 'Checking Allowance') : quote.approvalNeeded ? 'Approval Required' : 'Approved'
  const approvalColor = approval === 'Approved' ? 'var(--success)' : approval === 'Approval Required' ? 'var(--warning)' : undefined

  const wallet = bridge.switching ? 'Switching Network' : bridge.connected ? 'Connected' : 'Not Connected'
  const walletColor = bridge.switching ? 'var(--warning)' : bridge.connected ? 'var(--success)' : 'var(--danger)'

  const threshold = speed === 'fast' ? FINALITY.fast : FINALITY.standard
  const time = speed === 'fast' && source.fastTime ? source.fastTime : source.standardTime

  const sourceFee = !hasAmount ? '—' : bridge.sourceFee ? fmtNative(bridge.sourceFee.nativeWei, bridge.sourceFee.symbol) : bridge.sourceFeeFailed ? 'Unavailable' : 'Estimating…'
  const mintFee = bridge.mintFee ? fmtNative(bridge.mintFee.nativeWei, bridge.mintFee.symbol) : bridge.mintFeeFailed ? 'Unavailable' : 'Estimating…'

  return (
    <CollapsibleSection title="Transfer Details" icon={<Info className="size-4" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />} storageKey={SESSION_KEY}>
        <div>
          <dl className="mt-1 divide-y px-1" style={{ borderColor: 'var(--border)' }} aria-label="Transfer summary">
            <Row label="You Send">{hasAmount ? `${formatUsdc(amount)} USDC` : '—'}</Row>
            <Row label="Circle Protocol Fee" hint={fee.hint}>
              {fee.text === 'Free' ? <span style={{ color: 'var(--success)' }}>Free</span> : fee.text}
            </Row>
            {quote?.forwardFee != null && (
              <Row label="Circle Forwarding Fee" hint={`Circle’s quote (gas-based, so it moves with ${destination.name} gas prices). Circle mints for you, so you need no ${destination.nativeCurrency.symbol} there. Taken from the amount minted.`}>
                {formatUsdc(quote.forwardFee)} USDC
              </Row>
            )}
            <Row label="You Receive (Estimate)" hint="Final amount comes from the destination mint.">
              {quote ? `${formatUsdc(quote.estimatedReceive)} USDC` : waiting ? 'Checking…' : '—'}
            </Row>
            <Row label="Network Fee on Source (Estimate)" hint={`Paid in ${source.nativeCurrency.symbol} on ${source.name}.${bridge.sourceFee?.approximate ? ' Includes a typical gas figure until the approval exists.' : ''}`}>
              {sourceFee}
            </Row>
            <Row
              label="Fee to Receive on Destination (Estimate)"
              hint={bridge.forward ? `Circle submits the mint on ${destination.name} for you and takes the forwarding fee above instead.` : `Paid in ${destination.nativeCurrency.symbol} on ${destination.name}.`}
            >
              {bridge.forward ? <span style={{ color: 'var(--success)' }}>None</span> : mintFee}
            </Row>
            <Row label="Estimated Completion" hint={bridge.forward ? 'Circle’s published attestation time, then Circle submits the mint. Actual time varies.' : 'Circle’s published average. Actual time varies.'}>
              {time}
              {bridge.forward && <span className="block text-[11px] font-normal" style={MUTED}>+ Circle’s mint</span>}
            </Row>
            <Row label="Route" hint={`CCTP V2 · finality threshold ${threshold} (${speed === 'fast' ? 'Fast' : 'Standard'} Transfer)${bridge.forward ? ' · Circle Forwarding Service' : ''}`}>
              {source.name} → {destination.name}
              <span className="block text-[11px] font-normal" style={MUTED}>
                domain {source.domain} → {destination.domain}
              </span>
            </Row>
            <Row label="USDC Approval" hint="Checked when you enter an amount.">
              <span style={approvalColor ? { color: approvalColor } : undefined}>{approval}</span>
            </Row>
            <Row label="Wallet">
              <span style={{ color: walletColor }}>{wallet}</span>
            </Row>
          </dl>
          <div className="mt-2 space-y-2 rounded-2xl px-3 py-3 text-[11.5px] leading-relaxed" style={{ background: 'var(--fill)', color: 'var(--muted)' }}>
            <p>Slippage-free: Native USDC is burned on the source chain and minted 1:1 on the destination chain. There is no price impact from a token swap.</p>
            <p>Your wallet may need to switch networks during the transfer.</p>
          </div>
        </div>
    </CollapsibleSection>
  )
}
