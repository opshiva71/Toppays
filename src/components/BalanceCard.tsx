import { RefreshCw } from 'lucide-react'
import { TokenUSDC } from '@web3icons/react'
import { formatUsdcRaw, splitDecimal } from '@/lib/format'
import { NetworkPill } from './shell/NetworkPill'

interface BalanceCardProps {
  balance: bigint | undefined
  loading: boolean
  failed: boolean
  onRetry: () => void
}

/** The hero: your real USDC balance on a blue-to-violet gradient. The wallet address lives in the top bar and Settings. */
export function BalanceCard({ balance, loading, failed, onRetry }: BalanceCardProps) {
  const { whole, fraction } = splitDecimal(formatUsdcRaw(balance ?? 0n))
  // Two decimals stay prominent; any extra precision is shown smaller.
  const main = fraction.slice(0, 3)
  const extra = fraction.slice(3)

  return (
    <section className="hero p-6 pb-7 sm:p-8 sm:pb-9" aria-label="Balance">
      <span className="glow-pulse pointer-events-none absolute -right-10 -top-16 size-56 rounded-full bg-white/20 blur-3xl" aria-hidden="true" />
      <span className="glow-pulse pointer-events-none absolute -bottom-20 left-10 size-48 rounded-full bg-violet-400/30 blur-3xl" aria-hidden="true" />

      <div className="flex items-center justify-between gap-3">
        <span className="label">Total balance</span>
        <span className="hidden sm:inline-flex">
          <NetworkPill tone="light" />
        </span>
        <span className="chip px-2.5 py-1 text-xs font-semibold sm:hidden">
          <TokenUSDC variant="branded" size={16} />
          Arc Mainnet
        </span>
      </div>

      <div className="mt-7 min-h-[4.5rem] sm:mt-9" data-testid="balance-amount">
        {loading ? (
          <div className="skeleton h-14 w-56" aria-label="Loading balance" />
        ) : failed ? (
          <button type="button" onClick={onRetry} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold" style={{ color: '#fecaca' }}>
            <RefreshCw className="size-4" /> Balance unavailable. Retry
          </button>
        ) : (
          <p className="flex min-w-0 flex-wrap items-baseline">
            <span className="display text-5xl font-bold tabular-nums sm:text-6xl">{whole}</span>
            <span className="display text-3xl font-semibold tabular-nums text-white/85 sm:text-4xl">{main}</span>
            {extra && <span className="display text-xl font-medium tabular-nums text-white/55">{extra}</span>}
            <span className="ml-2.5 inline-flex items-center gap-1.5 text-base font-semibold text-white/80">
              <TokenUSDC variant="branded" size={20} /> USDC
            </span>
          </p>
        )}
      </div>
    </section>
  )
}
