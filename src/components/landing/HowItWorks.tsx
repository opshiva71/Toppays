import { CheckCircle2, MousePointerClick, Wallet, type LucideIcon } from 'lucide-react'
import { Reveal, Section, SectionHeading } from './shared'

const STEPS: { Icon: LucideIcon; title: string; body: string }[] = [
  { Icon: Wallet, title: 'Connect Your Wallet', body: 'Connect MetaMask or another browser wallet. TopPay never asks for your seed phrase or private key.' },
  { Icon: MousePointerClick, title: 'Choose Your Payment', body: 'Send, receive, swap, or bridge USDC from one dashboard. Review the amounts and fees first.' },
  { Icon: CheckCircle2, title: 'Complete Your Transaction', body: 'Confirm in your wallet and track the transaction onchain. A payment is only shown as done once it is confirmed.' },
]

export function HowItWorks() {
  return (
    <div style={{ background: 'var(--bg-2)' }}>
      <Section id="how-it-works">
        <Reveal>
          <SectionHeading label="How TopPay works" title="Three steps from wallet to confirmed" body="No account, no sign-up. Your wallet is your login." />
        </Reveal>
        <ol className="relative mt-14 grid gap-5 md:grid-cols-3">
          <span className="pointer-events-none absolute left-[16.6%] right-[16.6%] top-[3.1rem] hidden h-px md:block" style={{ background: 'linear-gradient(90deg, transparent, var(--border-strong), transparent)' }} aria-hidden="true" />
          {STEPS.map(({ Icon, title, body }, index) => (
            <Reveal as="li" key={title} delay={index * 100}>
              <div className="card lift relative h-full p-6 text-center md:text-left">
                <div className="flex items-center justify-center gap-3 md:justify-start">
                  <span className="tile-icon !size-14 !rounded-2xl">
                    <Icon className="size-7" aria-hidden="true" />
                  </span>
                  <span className="display text-5xl font-bold tabular-nums opacity-20" aria-hidden="true">
                    {index + 1}
                  </span>
                </div>
                <h3 className="display mt-5 text-xl font-semibold">
                  <span className="sr-only">Step {index + 1}: </span>
                  {title}
                </h3>
                <p className="mt-2 text-pretty text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {body}
                </p>
              </div>
            </Reveal>
          ))}
        </ol>
      </Section>
    </div>
  )
}
