import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Waypoints } from 'lucide-react'
import { TokenUSDC } from '@web3icons/react'
import { StatusBadge } from '@/components/StatusBadge'
import { NetworkPill } from '@/components/shell/NetworkPill'

const ACTIONS = [
  { label: 'Send', Icon: ArrowUpRight },
  { label: 'Receive', Icon: ArrowDownLeft },
  { label: 'Swap', Icon: ArrowLeftRight },
  { label: 'Bridge', Icon: Waypoints },
] as const

/**
 * A picture of the TopPay dashboard layout. It shows no balance, address or transaction, because none exists before a
 * wallet is connected: the number and the activity rows are placeholders, and the network pill is the real, live Arc
 * Mainnet status read from the RPC.
 */
export function DashboardPreview({ compact = false }: { compact?: boolean }) {
  return (
    <div className="card relative overflow-hidden p-3 sm:p-4" role="img" aria-label="Preview of the TopPay dashboard: balance card, Send, Receive, Swap and Bridge actions, and recent activity with transaction status. Your own balance and payments appear here after you connect a wallet.">
      <div className="mb-3 flex items-center justify-between gap-2 px-1">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="size-2.5 rounded-full" style={{ background: 'var(--border-strong)' }} />
          <span className="size-2.5 rounded-full" style={{ background: 'var(--border-strong)' }} />
          <span className="size-2.5 rounded-full" style={{ background: 'var(--border-strong)' }} />
        </span>
        <span className="badge badge-neutral">Dashboard preview</span>
      </div>

      <div className="hero p-5 sm:p-6" aria-hidden="true">
        <span className="glow-pulse pointer-events-none absolute -right-10 -top-12 size-44 rounded-full bg-white/20 blur-3xl" />
        <div className="relative flex items-center justify-between gap-3">
          <span className="label">Total balance</span>
          <span className="shrink-0 whitespace-nowrap">
            <NetworkPill tone="light" />
          </span>
        </div>
        <div className="relative mt-5 flex items-center gap-3">
          <span className="skeleton h-10 w-40 rounded-xl sm:h-12 sm:w-48" />
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-white/85">
            <TokenUSDC variant="branded" size={20} /> USDC
          </span>
        </div>
        <p className="relative mt-3 text-xs text-white/75">Your balance appears here once you connect</p>
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2" aria-hidden="true">
        {ACTIONS.map(({ label, Icon }) => (
          <div key={label} className="tile !min-h-0 flex-col !gap-1.5 !px-1 !py-3 text-center">
            <span className="tile-icon !size-9 !rounded-xl">
              <Icon className="size-[18px]" />
            </span>
            <span className="text-[11px] font-semibold sm:text-xs">{label}</span>
          </div>
        ))}
      </div>

      {!compact && (
        <div className="mt-3" aria-hidden="true">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-sm font-semibold">Recent activity</span>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              Read from Arc Mainnet
            </span>
          </div>
          <ul className="space-y-2">
            {[0, 1, 2].map((row) => (
              <li key={row} className="inner flex items-center gap-3 p-3">
                <span className="skeleton size-9 shrink-0 rounded-full" />
                <span className="min-w-0 flex-1 space-y-1.5">
                  <span className="skeleton block h-3 w-1/2 rounded" />
                  <span className="skeleton block h-2.5 w-3/4 rounded" />
                </span>
                <span className="skeleton h-3.5 w-14 shrink-0 rounded" />
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2 px-1 text-xs" style={{ color: 'var(--muted)' }}>
            Every transaction carries its real status:
            <StatusBadge status="confirmed" />
            <StatusBadge status="pending" />
            <StatusBadge status="failed" />
          </div>
        </div>
      )}
    </div>
  )
}
