import { Lock, ShieldCheck } from 'lucide-react'
import { TokenUSDC } from '@web3icons/react'
import { Reveal } from './shared'

/** The first screen: a label, the headline and one supporting paragraph. The only wallet button lives in the top bar. */
export function Hero() {
  return (
    <div className="relative isolate overflow-hidden" id="top">
      <div className="grid-bg pointer-events-none absolute inset-0 -z-10" aria-hidden="true" />
      <span className="glow-pulse pointer-events-none absolute -left-24 top-10 -z-10 size-80 rounded-full bg-blue-500/25 blur-3xl sm:size-[26rem]" aria-hidden="true" />
      <span className="glow-pulse pointer-events-none absolute -right-24 top-32 -z-10 size-80 rounded-full bg-violet-500/25 blur-3xl sm:size-[28rem]" aria-hidden="true" />
      <span className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-40 bg-gradient-to-t from-[var(--bg)] to-transparent" aria-hidden="true" />

      <section className="mx-auto flex w-full max-w-4xl flex-col items-center px-4 pb-6 pt-14 text-center sm:px-6 sm:pb-10 sm:pt-20 lg:pb-12 lg:pt-28" aria-label="TopPay">
        <Reveal>
          <p className="inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ borderColor: 'var(--border)', background: 'var(--fill)', color: 'var(--accent-hover)' }}>
            <TokenUSDC variant="branded" size={16} />
            Premium USDC payments on Arc
          </p>
        </Reveal>
        <Reveal delay={80}>
          <h1 className="display mt-6 text-balance text-[2.75rem] font-bold leading-[1.04] tracking-[-0.035em] sm:text-6xl lg:text-[5.25rem]">
            USDC Payments.
            <br />
            <span className="text-grad">Simplified.</span>
          </h1>
        </Reveal>
        <Reveal delay={160}>
          <p className="mx-auto mt-6 max-w-2xl text-pretty text-base leading-relaxed sm:text-xl" style={{ color: 'var(--muted)' }}>
            Send and receive USDC, swap tokens, and move funds across supported networks with one simple payment platform built on Arc Mainnet.
          </p>
        </Reveal>
        <Reveal delay={240}>
          <ul className="mt-10 flex flex-wrap justify-center gap-x-7 gap-y-3 text-sm" style={{ color: 'var(--muted)' }}>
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
      </section>
    </div>
  )
}
