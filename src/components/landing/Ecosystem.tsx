import { Landmark, Waypoints, Wallet } from 'lucide-react'
import { NetworkArbitrumOne, NetworkArc, NetworkAvalanche, NetworkBase, NetworkEthereum, NetworkOptimism, NetworkPolygon, NetworkSonic, NetworkUnichain, TokenUNI, TokenUSDC, WalletMetamask } from '@web3icons/react'
import type { ComponentType } from 'react'
import { NetworkMark } from '@/components/bridge/NetworkPicker'
import { MAINNET_NETWORKS } from '@/services/cctp/cctpConfig'
import { gatewayNetworks } from '@/services/gateway/gatewayConfig'
import { Reveal, Section, SectionHeading } from './shared'

type IconComponent = ComponentType<{ variant?: 'branded' | 'mono' | 'background'; size?: number | string }>
/** Official network marks where the icon set has one; every other network gets a neutral monogram. */
const NETWORK_ICONS: Record<string, IconComponent> = {
  arc: NetworkArc,
  ethereum: NetworkEthereum,
  base: NetworkBase,
  arbitrum: NetworkArbitrumOne,
  optimism: NetworkOptimism,
  polygon: NetworkPolygon,
  avalanche: NetworkAvalanche,
  sonic: NetworkSonic,
  unichain: NetworkUnichain,
}

const PARTNERS: { name: string; body: string; mark: JSX.Element }[] = [
  { name: 'Arc Mainnet', body: 'The network TopPay runs on: chain ID 5042, with USDC as the native gas token.', mark: <NetworkArc variant="branded" size={28} /> },
  { name: 'Circle USDC', body: 'The dollar stablecoin TopPay is built around, shown with 6 decimals.', mark: <TokenUSDC variant="branded" size={28} /> },
  { name: 'Circle CCTP V2', body: 'Native cross-chain USDC transfers: burn on one network, mint on another.', mark: <Waypoints className="size-6" aria-hidden="true" /> },
  { name: 'Circle Gateway', body: 'One unified USDC balance you can deposit to and transfer from across networks.', mark: <Landmark className="size-6" aria-hidden="true" /> },
  { name: 'Uniswap V3', body: 'Token swaps use Uniswap V3 pools on Arc, quoted and simulated before you sign.', mark: <TokenUNI variant="branded" size={28} /> },
  { name: 'EVM browser wallets', body: 'MetaMask and other EIP-6963 browser wallets sign every transaction.', mark: <WalletMetamask variant="branded" size={28} /> },
]

function NetworkChip({ id, name, chainId }: { id: string; name: string; chainId: number }) {
  const Icon = NETWORK_ICONS[id]
  return (
    <li className="inline-flex items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3.5 text-sm font-medium" style={{ borderColor: 'var(--border)', background: 'var(--fill)' }}>
      {Icon ? <Icon variant="branded" size={24} /> : <NetworkMark network={{ name, chainId }} size={24} />}
      {name}
    </li>
  )
}

export function Ecosystem() {
  const bridge = MAINNET_NETWORKS
  const gateway = gatewayNetworks('mainnet')
  return (
    <Section id="ecosystem">
      <Reveal>
        <SectionHeading label="Ecosystem" title="Powered by proven infrastructure" body="TopPay connects Circle’s USDC products and Uniswap to your own wallet on Arc Mainnet." />
      </Reveal>
      <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {PARTNERS.map((partner, index) => (
          <Reveal as="li" key={partner.name} delay={(index % 3) * 70}>
            <article className="card lift flex h-full gap-4 p-5">
              <span className="grid size-12 shrink-0 place-items-center rounded-2xl border" style={{ borderColor: 'var(--border)', background: 'var(--fill)' }}>
                {partner.mark}
              </span>
              <div>
                <h3 className="display text-base font-semibold">{partner.name}</h3>
                <p className="mt-1 text-pretty text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {partner.body}
                </p>
              </div>
            </article>
          </Reveal>
        ))}
      </ul>

      <Reveal className="mt-14">
        <h3 className="display text-center text-xl font-semibold">Supported networks</h3>
        <p className="mx-auto mt-2 max-w-xl text-center text-sm" style={{ color: 'var(--muted)' }}>
          Payments and swaps happen on Arc Mainnet. Bridging and Gateway reach these networks, each checked onchain by TopPay before it is enabled.
        </p>
        <div className="mt-8 grid gap-8 lg:grid-cols-2">
          <div>
            <h4 className="label mb-3 flex items-center gap-2">
              <Wallet className="size-3.5" aria-hidden="true" /> Bridge with Circle CCTP V2 ({bridge.length})
            </h4>
            <ul className="flex flex-wrap gap-2">
              {bridge.map((network) => (
                <NetworkChip key={network.id} id={network.id} name={network.name} chainId={network.chainId} />
              ))}
            </ul>
          </div>
          <div>
            <h4 className="label mb-3 flex items-center gap-2">
              <Landmark className="size-3.5" aria-hidden="true" /> Unified balance with Circle Gateway ({gateway.length})
            </h4>
            <ul className="flex flex-wrap gap-2">
              {gateway.map((network) => (
                <NetworkChip key={network.id} id={network.id} name={network.name} chainId={network.chainId} />
              ))}
            </ul>
          </div>
        </div>
      </Reveal>
    </Section>
  )
}
