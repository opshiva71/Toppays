import { Activity, ArrowRight, ArrowLeftRight, Wallet } from 'lucide-react'
import { DashboardPreview } from './DashboardPreview'
import { Reveal, Section, SectionHeading } from './shared'

const POINTS = [
  { title: 'Total USDC balance', body: 'Your real balance, read from Arc Mainnet, front and centre.' },
  { title: 'Send and Receive', body: 'Pay anyone or share your address and QR code in a tap.' },
  { title: 'Swap and Bridge', body: 'Trade supported tokens and move native USDC across networks.' },
  { title: 'Recent activity and status', body: 'Sent and received payments with a clear Confirmed, Pending or Failed badge and an explorer link.' },
] as const

/** A larger look at the dashboard, with what each part does. Connecting opens the real thing. */
export function DashboardSection({ onConnect }: { onConnect: () => void }) {
  return (
    <div style={{ background: 'var(--bg-2)' }}>
      <Section id="dashboard">
        <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
          <div>
            <Reveal>
              <SectionHeading align="left" label="The dashboard" title={<>Your money, <span className="text-grad">at a glance</span></>} body="The TopPay dashboard puts what you need on one screen. This is its layout; your own balance and payments appear after you connect." />
            </Reveal>
            <ul className="mt-8 space-y-5">
              {POINTS.map((point, index) => (
                <Reveal as="li" key={point.title} delay={index * 70}>
                  <div className="flex gap-3.5">
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full" style={{ background: 'rgba(59,130,246,0.14)', color: 'var(--accent-hover)' }}>
                      {index === 0 ? <Wallet className="size-4" aria-hidden="true" /> : index === 2 ? <ArrowLeftRight className="size-4" aria-hidden="true" /> : <Activity className="size-4" aria-hidden="true" />}
                    </span>
                    <div>
                      <h3 className="text-base font-semibold">{point.title}</h3>
                      <p className="text-sm" style={{ color: 'var(--muted)' }}>
                        {point.body}
                      </p>
                    </div>
                  </div>
                </Reveal>
              ))}
            </ul>
            <Reveal delay={300}>
              <button type="button" onClick={onConnect} className="btn btn-primary mt-8 !min-h-12 px-6">
                Open the dashboard <ArrowRight className="size-5" aria-hidden="true" />
              </button>
            </Reveal>
          </div>
          <Reveal delay={150} className="mx-auto w-full max-w-md lg:max-w-none">
            <DashboardPreview />
          </Reveal>
        </div>
      </Section>
    </div>
  )
}
