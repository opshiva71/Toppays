import { CheckCircle2, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { NetworkMark } from '@/components/bridge/NetworkPicker'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import type { GatewayState } from '@/hooks/useGateway'

const money = (value: bigint | undefined) => (value === undefined ? '…' : formatUsdc(value))

/** The unified balance: Circle's credited ledger, with the chains' own contracts and your wallets read independently. */
export function BalanceOverview({ gateway }: { gateway: GatewayState }) {
  const { overview, overviewLoading, overviewError, refreshing, arcValidation, arcValidating } = gateway
  const total = overview?.total
  const [whole, fraction = '00'] = (total === undefined ? '0.00' : formatUsdc(total).replace(/,/g, '')).split('.')
  const updated = overview ? new Date(overview.readAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null

  return (
    <section className="card p-5 sm:p-6" aria-label="Unified USDC balance">
      <div className="hero relative overflow-hidden rounded-3xl p-5 sm:p-6">
        <span className="glow-pulse pointer-events-none absolute -right-10 -top-12 size-44 rounded-full bg-white/20 blur-3xl" aria-hidden="true" />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <p className="label !text-white/75">Unified USDC balance</p>
            <p className="mt-0.5 text-xs text-white/70">Powered by Circle Gateway</p>
          </div>
          <button type="button" onClick={gateway.refresh} className="btn !min-h-10 !w-10 !rounded-full border border-white/25 bg-white/10 !px-0 text-white hover:bg-white/20" aria-label="Refresh balances">
            {refreshing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          </button>
        </div>
        <div className="relative mt-4 flex flex-wrap items-baseline gap-x-2" data-testid="gateway-total">
          {overviewLoading ? (
            <span className="skeleton h-12 w-48 rounded-xl" aria-label="Loading balance" />
          ) : overviewError || !overview ? (
            <span className="text-lg font-semibold text-white">Balance unavailable</span>
          ) : (
            <>
              <span className="display text-5xl font-bold tabular-nums text-white sm:text-6xl">{whole}</span>
              <span className="display text-2xl font-semibold tabular-nums text-white/80">.{fraction}</span>
              <span className="ml-1 text-lg font-semibold text-white/90">USDC</span>
            </>
          )}
        </div>
        <p className="relative mt-3 text-xs text-white/75">
          {overview?.circleReachable === false
            ? "Circle Gateway could not be reached, so the credited balance is unknown. The figures below come from the chains only."
            : overview
              ? `Credited by Circle across ${overview.domains.length} networks · updated ${updated}`
              : 'Reading Circle’s ledger…'}
        </p>
        {overview && overview.pendingTotal > 0n && (
          <p className="relative mt-2 inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-medium text-white">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> {formatUsdc(overview.pendingTotal)} USDC pending: deposits waiting for finality, not spendable yet
          </p>
        )}
      </div>

      <p className="mt-4 flex flex-wrap items-center gap-2 text-xs" data-testid="arc-support">
        {arcValidating ? (
          <span style={{ color: 'var(--muted)' }}>
            <Loader2 className="mr-1 inline size-3.5 animate-spin" aria-hidden="true" />
            Checking Arc Mainnet support…
          </span>
        ) : arcValidation?.ok ? (
          <span className="badge badge-success !h-auto !whitespace-normal !py-1 text-left">
            <CheckCircle2 className="size-3" aria-hidden="true" /> Arc Mainnet supported · domain 26 · contracts verified onchain
          </span>
        ) : (
          <span className="badge badge-danger !h-auto !whitespace-normal !py-1 text-left" title={arcValidation?.reason}>
            <TriangleAlert className="size-3" aria-hidden="true" /> Arc is not enabled: {arcValidation?.reason ?? 'could not be checked'}
          </span>
        )}
      </p>

      <h2 className="display mb-2 mt-5 text-base font-semibold">Balance by network</h2>
      <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
        {gateway.networks.map((network) => {
          const view = overview?.domains.find((entry) => entry.network.id === network.id)
          const waiting = view?.onchainAvailable !== undefined && view.credited !== undefined && view.onchainAvailable > view.credited
          return (
            <li key={network.id} className="flex items-center justify-between gap-3 py-3" style={{ borderColor: 'var(--border)' }}>
              <span className="flex min-w-0 items-center gap-2.5">
                <NetworkMark network={network} size={32} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{network.name}</span>
                  <span className="block truncate text-xs" style={{ color: 'var(--muted)' }}>
                    {view?.error ? 'Could not read this network' : `In your wallet: ${money(view?.wallet)} USDC`}
                  </span>
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-semibold tabular-nums">{money(view?.credited)} USDC</span>
                <span className="block text-xs" style={{ color: 'var(--muted)' }}>
                  {view && view.pending > 0n ? `+${formatUsdc(view.pending)} pending` : waiting ? 'waiting for credit' : 'credited'}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      <p className="mt-2 text-xs" style={{ color: 'var(--subtle)' }}>
        One balance, but each burn comes from a specific network. Credited is what Circle will let you spend; “in your wallet” is USDC you have not deposited.
      </p>
    </section>
  )
}
