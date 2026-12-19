import { useState } from 'react'
import { ConnectWallet } from '@/components/ConnectWallet'
import { Sheet } from '@/components/Sheet'
import { DashboardSection } from '@/components/landing/DashboardSection'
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
 * The marketing page, shown until a wallet is connected. Every "Connect Wallet" opens the existing wallet picker; once
 * a wallet connects the app swaps this page for the dashboard. It is separate from the dashboard code.
 */
export function LandingPage({ connecting }: { connecting: boolean }) {
  const [connectOpen, setConnectOpen] = useState(false)
  const openConnect = () => setConnectOpen(true)
  return (
    <div className="min-h-dvh overflow-x-clip">
      <LandingHeader onConnect={openConnect} />
      {connecting && (
        <p className="py-2 text-center text-sm" style={{ color: 'var(--muted)' }} role="status">
          Reconnecting your wallet…
        </p>
      )}
      <main>
        <Hero onConnect={openConnect} />
        <Features />
        <HowItWorks />
        <Why />
        <UseCases />
        <Ecosystem />
        <DashboardSection onConnect={openConnect} />
        <Faq />
        <FinalCta onConnect={openConnect} />
      </main>
      <LandingFooter onConnect={openConnect} />
      <Sheet open={connectOpen} onClose={() => setConnectOpen(false)} title="Connect your wallet">
        <ConnectWallet plain />
      </Sheet>
    </div>
  )
}
