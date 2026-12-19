import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { MAINNET_NETWORKS } from '@/services/cctp/cctpConfig'
import { gatewayNetworks } from '@/services/gateway/gatewayConfig'
import { SWAP_TOKENS } from '../../../config/uniswap'
import { Reveal, Section, SectionHeading } from './shared'

const SWAP_LIST = SWAP_TOKENS.map((token) => token.symbol).join(', ')

/** Written against what the app does today. WalletConnect is not part of this build, so it is not mentioned as available. */
const ITEMS: { q: string; a: string }[] = [
  { q: 'What is TopPay?', a: 'TopPay is a non-custodial payment dashboard for USDC on Arc Mainnet. You connect your own browser wallet to send and receive USDC, swap tokens, bridge USDC to other networks, and manage a unified balance with Circle Gateway.' },
  { q: 'How does TopPay work?', a: 'Connect your wallet, choose what you want to do, review the amounts and fees, and confirm in your wallet. TopPay then follows the transaction onchain and only shows it as done once it is confirmed.' },
  { q: 'Which network does TopPay support?', a: `TopPay runs on Arc Mainnet (chain ID 5042), where USDC is the native gas token. Bridging reaches ${MAINNET_NETWORKS.length - 1} other networks with Circle CCTP, and Gateway covers ${gatewayNetworks('mainnet').length} networks including Arc. Each is checked onchain before it is enabled.` },
  { q: 'Which wallets can I connect?', a: 'MetaMask and other browser wallets that support EIP-6963 or an injected provider. WalletConnect is not available in this version.' },
  { q: 'Can I send and receive USDC?', a: 'Yes. Send USDC to any wallet address on Arc Mainnet, with an optional public memo, after reviewing the summary and fee. Receive by sharing your address or QR code. Blockchain payments cannot be reversed, so check the address before you confirm.' },
  { q: 'Can I swap tokens?', a: `Yes. You can swap ${SWAP_LIST} through Uniswap V3 pools on Arc. TopPay shows the live quote, price impact and minimum received, and simulates the swap before your wallet is asked. Available liquidity varies by pair.` },
  { q: 'How does cross-chain bridging work?', a: 'TopPay uses Circle CCTP V2. Your USDC is burned on the source network, Circle attests the burn, and native USDC is minted on the destination network. You approve each step in your wallet and need gas on both networks. Standard transfers are free but can take several minutes from some networks; Fast Transfer, where offered, carries a small fee.' },
  { q: 'What is Gateway?', a: 'Circle Gateway lets you deposit USDC from one network and hold one unified balance that Circle credits. You can then transfer it to another supported network, either minting it yourself or letting Circle’s forwarding service do it. Deposits sit in Circle’s Gateway contracts, not with TopPay.' },
  { q: 'Does TopPay hold my funds?', a: 'No. TopPay is non-custodial: it has no accounts or passwords and never sees your keys. Your wallet signs every transaction. Payments sent through TopPay’s optional payments contract are forwarded to the recipient in the same transaction.' },
]

export function Faq() {
  const [open, setOpen] = useState<number | null>(null)
  const base = useId()
  return (
    <Section id="faq" width="max-w-3xl">
      <Reveal>
        <SectionHeading label="FAQ" title="Questions, answered" />
      </Reveal>
      <ul className="mt-10 space-y-3">
        {ITEMS.map((item, index) => {
          const isOpen = open === index
          const panel = `${base}-panel-${index}`
          return (
            <Reveal as="li" key={item.q} delay={Math.min(index, 4) * 40}>
              <div className="card overflow-hidden">
                <h3>
                  <button type="button" aria-expanded={isOpen} aria-controls={panel} onClick={() => setOpen(isOpen ? null : index)} className="flex min-h-14 w-full items-center justify-between gap-4 px-5 py-4 text-left text-base font-semibold">
                    {item.q}
                    <ChevronDown className="size-5 shrink-0 transition-transform duration-300" style={{ transform: isOpen ? 'rotate(180deg)' : 'none', color: 'var(--muted)' }} aria-hidden="true" />
                  </button>
                </h3>
                <div id={panel} role="region" aria-label={item.q} className="faq-panel" data-open={isOpen}>
                  <div>
                    <p className="px-5 pb-5 text-pretty text-sm leading-relaxed sm:text-base" style={{ color: 'var(--muted)' }}>
                      {item.a}
                    </p>
                  </div>
                </div>
              </div>
            </Reveal>
          )
        })}
      </ul>
    </Section>
  )
}
