import { Blocks, Coins, Eye, KeyRound, ShieldCheck, Sparkles, type LucideIcon } from 'lucide-react'
import { Reveal, Section, SectionHeading } from './shared'

const BENEFITS: { Icon: LucideIcon; title: string; body: string }[] = [
  { Icon: ShieldCheck, title: 'Non-custodial wallet experience', body: 'Your wallet signs everything. TopPay never sees your keys and has no way to move your funds.' },
  { Icon: KeyRound, title: 'User-controlled funds', body: 'You review every amount, fee and recipient before approving. Token approvals are for the exact amount, never unlimited.' },
  { Icon: Coins, title: 'USDC-powered payments', body: 'Pay and get paid in a dollar stablecoin. On Arc, USDC is also the token you pay network fees with.' },
  { Icon: Blocks, title: 'Built on Arc Mainnet', body: 'TopPay runs on Arc Mainnet (chain ID 5042), Circle’s network where USDC is the native gas token.' },
  { Icon: Eye, title: 'Transparent onchain transactions', body: 'Every payment has a transaction hash and an explorer link, and history is read from the chain, not from TopPay.' },
  { Icon: Sparkles, title: 'Simple and intuitive interface', body: 'One dashboard for sending, receiving, swapping and bridging, with clear previews and plain-language errors.' },
]

export function Why() {
  return (
    <div style={{ background: 'var(--bg-2)' }}>
    <Section id="why">
      <Reveal>
        <SectionHeading label="Why TopPay" title={<>Built for people who want <span className="text-grad">control and clarity</span></>} />
      </Reveal>
      <ul className="mt-12 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
        {BENEFITS.map(({ Icon, title, body }, index) => (
          <Reveal as="li" key={title} delay={(index % 3) * 70}>
            <div className="flex gap-4">
              <span className="tile-icon !size-11 !rounded-xl shrink-0">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <div>
                <h3 className="display text-base font-semibold">{title}</h3>
                <p className="mt-1.5 text-pretty text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {body}
                </p>
              </div>
            </div>
          </Reveal>
        ))}
      </ul>
    </Section>
    </div>
  )
}
