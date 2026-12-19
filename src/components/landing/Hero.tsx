import { ArrowRight, Lock, ShieldCheck, Wallet } from 'lucide-react'
import { DashboardPreview } from './DashboardPreview'
import { Reveal, SectionLink } from './shared'

/** The first screen: label, headline, supporting text, the two calls to action and the dashboard picture. */
export function Hero({ onConnect }: { onConnect: () => void }) {
  return (
    <div className="relative isolate overflow-hidden" id="top">
      <div className="grid-bg pointer-events-none absolute inset-0 -z-10" aria-hidden="true" />
      <span className="glow-pulse pointer-events-none absolute -left-24 top-10 -z-10 size-80 rounded-full bg-blue-500/25 blur-3xl" aria-hidden="true" />
      <span className="glow-pulse pointer-events-none absolute -right-20 top-40 -z-10 size-96 rounded-full bg-violet-500/25 blur-3xl" aria-hidden="true" />

      <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-4 pb-16 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14 lg:px-8 lg:pb-24 lg:pt-20" aria-label="TopPay">
        <div>
          <Reveal>
            <p className="inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ borderColor: 'var(--border)', background: 'var(--fill)', color: 'var(--accent-hover)' }}>
              <span className="size-1.5 rounded-full" style={{ background: 'var(--accent)' }} aria-hidden="true" />
              Premium USDC payments on Arc
            </p>
          </Reveal>
          <Reveal delay={80}>
            <h1 className="display mt-5 text-balance text-[2.6rem] font-bold leading-[1.04] tracking-[-0.03em] sm:text-6xl lg:text-7xl">
              Send. Receive. <span className="text-grad">Move Money.</span>
            </h1>
          </Reveal>
          <Reveal delay={160}>
            <p className="mt-5 max-w-xl text-pretty text-base leading-relaxed sm:text-lg" style={{ color: 'var(--muted)' }}>
              A powerful and simple payment platform built on Arc Mainnet. Send USDC, receive payments, swap tokens, and move money across networks — all from one dashboard.
            </p>
          </Reveal>
          <Reveal delay={240}>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <button type="button" onClick={onConnect} className="btn btn-primary !min-h-12 px-6 text-base">
                <Wallet className="size-5" aria-hidden="true" /> Connect Wallet
              </button>
              <SectionLink id="features" className="btn btn-secondary !min-h-12 px-6 text-base">
                Explore Features <ArrowRight className="size-5" aria-hidden="true" />
              </SectionLink>
            </div>
          </Reveal>
          <Reveal delay={320}>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm" style={{ color: 'var(--muted)' }}>
              <li className="inline-flex items-center gap-2">
                <ShieldCheck className="size-4" style={{ color: 'var(--success)' }} aria-hidden="true" /> Non-custodial
              </li>
              <li className="inline-flex items-center gap-2">
                <Lock className="size-4" style={{ color: 'var(--success)' }} aria-hidden="true" /> You sign every transaction
              </li>
              <li className="inline-flex items-center gap-2">
                <ShieldCheck className="size-4" style={{ color: 'var(--success)' }} aria-hidden="true" /> Arc Mainnet · USDC
              </li>
            </ul>
          </Reveal>
        </div>
        <Reveal delay={200} className="relative mx-auto w-full max-w-md lg:max-w-none">
          <span className="pointer-events-none absolute -inset-4 -z-10 rounded-[2rem] bg-gradient-to-br from-blue-500/20 to-violet-500/20 blur-2xl" aria-hidden="true" />
          <div className="float-slow">
            <DashboardPreview />
          </div>
        </Reveal>
      </section>
    </div>
  )
}
