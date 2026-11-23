import { useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'
import { ActiveProgress } from '@/components/gateway/ActiveProgress'
import { BalanceOverview } from '@/components/gateway/BalanceOverview'
import { DepositPanel } from '@/components/gateway/DepositPanel'
import { GatewayHistory } from '@/components/gateway/GatewayHistory'
import { TransferPanel } from '@/components/gateway/TransferPanel'
import type { GatewayState } from '@/hooks/useGateway'

/** Circle Gateway: one unified USDC balance, deposited from and minted to any supported network. */
export function GatewayPage({ gateway }: { gateway: GatewayState }) {
  const [tab, setTab] = useState<'deposit' | 'transfer'>('deposit')
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <BalanceOverview gateway={gateway} />

      <section className="card p-4 sm:p-6" aria-label="Deposit or transfer">
        <div className="segmented" role="tablist" aria-label="Gateway action">
          {([
            ['deposit', 'Deposit', ArrowDownToLine],
            ['transfer', 'Transfer', ArrowUpFromLine],
          ] as const).map(([value, label, Icon]) => (
            <button key={value} type="button" role="tab" aria-selected={tab === value} data-active={tab === value} onClick={() => setTab(value)} className="flex items-center justify-center gap-2">
              <Icon className="size-4" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          {tab === 'deposit' ? 'Put USDC from one network into your unified balance.' : 'Move USDC out of your unified balance to any supported network, instantly and with no slippage.'}
        </p>
        <div className="mt-4">{tab === 'deposit' ? <DepositPanel gateway={gateway} /> : <TransferPanel gateway={gateway} />}</div>
      </section>

      <ActiveProgress gateway={gateway} />
      <GatewayHistory gateway={gateway} />

      <section className="card p-4 text-xs sm:p-5" style={{ color: 'var(--muted)' }} aria-label="About Circle Gateway">
        <h2 className="display mb-2 text-base font-semibold" style={{ color: 'var(--ink)' }}>How Gateway works</h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Deposits go into Circle&apos;s Gateway Wallet contract on a chain. After the chain finalizes them, Circle credits your unified balance.</li>
          <li>A transfer is authorised only by your own signature. Circle then burns on the source chain and the USDC is minted on the destination.</li>
          <li>No API key or account is involved. If Circle is unavailable for a long time, the contract lets you withdraw after a 7-day delay (not offered in this screen).</li>
          <li>Enabled networks are the ones Circle lists for Gateway that TopPay has verified onchain: Arc, Ethereum, Base, Arbitrum, OP Mainnet, Polygon PoS, Avalanche, Unichain, Sonic and World Chain. Solana, Sei and HyperEVM are not enabled.</li>
        </ul>
      </section>
    </div>
  )
}
