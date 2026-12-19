import { Reveal } from './shared'

/** A closing statement. It has no button of its own: Connect Wallet stays in the top bar, which is always in view. */
export function FinalCta() {
  return (
    <section className="mx-auto w-full max-w-6xl px-4 pb-20 sm:px-6 sm:pb-28 lg:px-8" aria-label="Closing statement">
      <Reveal>
        <div className="hero px-6 py-14 text-center sm:px-12 sm:py-20">
          <span className="glow-pulse pointer-events-none absolute -left-16 -top-16 size-64 rounded-full bg-white/20 blur-3xl" aria-hidden="true" />
          <span className="glow-pulse pointer-events-none absolute -bottom-20 right-0 size-72 rounded-full bg-violet-300/30 blur-3xl" aria-hidden="true" />
          <h2 className="display relative mx-auto max-w-3xl text-balance text-3xl font-bold leading-tight tracking-tight text-white sm:text-5xl">Your USDC. Your Wallet. Your Payments.</h2>
          <p className="relative mx-auto mt-4 max-w-xl text-pretty text-base text-white/85 sm:text-lg">Experience a simpler way to move digital dollars with TopPay.</p>
        </div>
      </Reveal>
    </section>
  )
}
