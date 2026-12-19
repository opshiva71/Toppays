import { useState } from 'react'
import { ConnectWallet } from '@/components/ConnectWallet'
import { Sheet } from '@/components/Sheet'
import { Ecosystem } from '@/components/landing/Ecosystem'
import { Faq } from '@/components/landing/Faq'
import { Features } from '@/components/landing/Features'
import { FinalCta } from '@/components/landing/FinalCta'
import { Hero } from '@/components/landing/Hero'
import { HowItWorks } from '@/components/landing/HowItWorks'
import { LandingFooter } from '@/components/landing/LandingFooter'
import { LandingHeader } from '@/components/landing/LandingHeader'
import { UseCases } from '@/components/landing/UseCases'
import { Why } from '@/components/landing/Why'

/**
 * The marketing page, shown until a wallet is connected. It has exactly one wallet button, in the top bar, which opens
 * the existing wallet picker; once a wallet connects the app swaps this page for the dashboard. It is separate from the
 * dashboard code and shows no balances, addresses or transactions.
 */
export function LandingPage({ connecting }: { connecting: boolean }) {
  const [connectOpen, setConnectOpen] = useState(false)
  return (
    <div className="min-h-dvh overflow-x-clip">
      <LandingHeader onConnect={() => setConnectOpen(true)} />
      {connecting && (
        <p className="py-2 text-center text-sm" style={{ color: 'var(--muted)' }} role="status">
          Reconnecting your wallet…
        </p>
      )}
      <main>
        <Hero />
        <Features />
        <HowItWorks />
        <UseCases />
        <Why />
        <Ecosystem />
        <Faq />
        <FinalCta />
      </main>
      <LandingFooter />
      <Sheet open={connectOpen} onClose={() => setConnectOpen(false)} title="Connect your wallet">
        <ConnectWallet plain />
      </Sheet>
    </div>
  )
}
