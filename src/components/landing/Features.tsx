import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, History, Landmark, Waypoints, type LucideIcon } from 'lucide-react'
import { MAINNET_NETWORKS } from '@/services/cctp/cctpConfig'
import { gatewayNetworks } from '@/services/gateway/gatewayConfig'
import { SWAP_TOKENS } from '../../../config/uniswap'
import { Reveal, Section, SectionHeading } from './shared'

const BRIDGE_COUNT = MAINNET_NETWORKS.length
const GATEWAY_COUNT = gatewayNetworks('mainnet').length
const SWAP_LIST = SWAP_TOKENS.map((token) => token.symbol).join(', ')

/** Only what the app does today: every card below is a working page in the dashboard. */
const FEATURES: { Icon: LucideIcon; title: string; body: string }[] = [
  { Icon: ArrowUpRight, title: 'Send USDC', body: 'Send USDC to any wallet address on Arc Mainnet. Review the summary and fee, add an optional memo, and confirm in your wallet.' },
  { Icon: ArrowDownLeft, title: 'Receive USDC', body: 'Get paid by sharing your wallet address or a QR code. Incoming payments show up in your activity automatically.' },
  { Icon: ArrowLeftRight, title: 'Token Swap', body: `Swap ${SWAP_LIST} through Uniswap V3 pools on Arc, with a live quote, price impact and a minimum received shown before you sign.` },
  { Icon: Waypoints, title: 'Cross-Chain Bridge', body: `Move native USDC between Arc and ${BRIDGE_COUNT - 1} other networks with Circle CCTP V2. Your wallet approves, burns and mints; nothing is wrapped.` },
  { Icon: Landmark, title: 'Arc Gateway', body: `Deposit USDC into Circle Gateway to hold one unified balance, then transfer it to any of ${GATEWAY_COUNT} supported networks, including Arc.` },
  { Icon: History, title: 'Transaction History', body: 'See your sent and received payments read straight from the chain, plus saved bridge and Gateway histories, each with status and an explorer link.' },
]

export function Features() {
  return (
    <Section id="features">
      <Reveal>
        <SectionHeading label="Core features" title={<>Everything you need to <span className="text-grad">move USDC</span></>} body="One dashboard for payments, swaps and cross-chain transfers. Each feature below is live in the app." />
      </Reveal>
      <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ Icon, title, body }, index) => (
          <Reveal as="li" key={title} delay={(index % 3) * 80}>
            <article className="card lift h-full p-6">
              <span className="tile-icon !size-12 !rounded-2xl">
                <Icon className="size-6" aria-hidden="true" />
              </span>
              <h3 className="display mt-5 text-lg font-semibold">{title}</h3>
              <p className="mt-2 text-pretty text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
                {body}
              </p>
            </article>
          </Reveal>
        ))}
      </ul>
    </Section>
  )
}
