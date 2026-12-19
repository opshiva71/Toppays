import { Briefcase, Globe2, HandCoins, MonitorSmartphone, ShoppingBag, Users, type LucideIcon } from 'lucide-react'
import { Reveal, Section, SectionHeading } from './shared'

const CASES: { Icon: LucideIcon; title: string; body: string }[] = [
  { Icon: Users, title: 'Personal USDC Transfers', body: 'Pay a friend or family member with an address or QR code. You see the amount and fee first, and a hash and explorer link when it is done.' },
  { Icon: Briefcase, title: 'Freelancer Payments', body: 'Share your address or QR code to get paid in USDC. Payers sending with TopPay can add a memo, such as an invoice number, that appears in your activity.' },
  { Icon: ShoppingBag, title: 'Online Business Payments', body: 'Accept USDC at one address and check each payment against the chain. Hold a unified balance across networks with Gateway.' },
  { Icon: Globe2, title: 'Cross-Border Payments', body: 'Send digital dollars to anyone with a wallet, anywhere, and bridge native USDC between networks with Circle CCTP.' },
  { Icon: MonitorSmartphone, title: 'Digital Service Payments', body: 'Pay for tools, subscriptions and online services in USDC from the wallet you already use, with every payment recorded onchain.' },
  { Icon: HandCoins, title: 'Peer-to-Peer Payments', body: 'Repay a favor or settle up directly between wallets, with no middleman holding the money.' },
]

export function UseCases() {
  return (
    <div style={{ background: 'var(--bg-2)' }}>
      <Section id="use-cases">
        <Reveal>
          <SectionHeading label="Use cases" title="One way to pay, many ways to use it" body="From a quick transfer to everyday business payments, TopPay keeps the steps simple and the details visible." />
        </Reveal>
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CASES.map(({ Icon, title, body }, index) => (
            <Reveal as="li" key={title} delay={(index % 3) * 80}>
              <article className="card lift h-full p-6">
                <span className="tile-icon !size-11 !rounded-xl">
                  <Icon className="size-5" aria-hidden="true" />
                </span>
                <h3 className="display mt-4 text-lg font-semibold">{title}</h3>
                <p className="mt-2 text-pretty text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {body}
                </p>
              </article>
            </Reveal>
          ))}
        </ul>
      </Section>
    </div>
  )
}
