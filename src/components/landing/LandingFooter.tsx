import { ExternalLink } from 'lucide-react'
import { Wordmark } from '@/components/Logo'
import { SectionLink } from './shared'

const EXPLORER = 'https://explorer.arc.io'
const ARC_DOCS = 'https://docs.arc.io'

/** Only links that go somewhere real: sections of this page and Arc's own sites. The page has one Connect Wallet button, in the top bar. */
export function LandingFooter() {
  const linkClass = 'inline-flex min-h-10 items-center text-sm transition-colors hover:text-[var(--ink)]'
  return (
    <footer className="border-t" style={{ borderColor: 'var(--border)', background: 'var(--bg-2)' }}>
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr] lg:px-8">
        <div>
          <Wordmark tagline />
          <p className="mt-4 max-w-xs text-sm" style={{ color: 'var(--muted)' }}>
            A non-custodial USDC payment dashboard on Arc Mainnet. Your wallet signs everything.
          </p>
          <p className="mt-4 text-xs" style={{ color: 'var(--subtle)' }}>
            www.toppays.online
          </p>
        </div>
        <nav aria-label="Product">
          <h2 className="label mb-3">Product</h2>
          <ul className="flex flex-col" style={{ color: 'var(--muted)' }}>
            <li>
              <a href="#top" className={linkClass} onClick={(event) => { event.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
                Home
              </a>
            </li>
            <li><SectionLink id="features" className={linkClass}>Features</SectionLink></li>
            <li><SectionLink id="how-it-works" className={linkClass}>How It Works</SectionLink></li>
            <li><SectionLink id="use-cases" className={linkClass}>Use Cases</SectionLink></li>
            <li><SectionLink id="ecosystem" className={linkClass}>Supported Networks</SectionLink></li>
            <li><SectionLink id="faq" className={linkClass}>FAQ</SectionLink></li>
          </ul>
        </nav>
        <nav aria-label="Resources">
          <h2 className="label mb-3">Resources</h2>
          <ul className="flex flex-col" style={{ color: 'var(--muted)' }}>
            <li>
              <a href={EXPLORER} target="_blank" rel="noopener noreferrer" className={linkClass}>
                Arc Mainnet Explorer <ExternalLink className="ml-1.5 size-3.5" aria-hidden="true" />
              </a>
            </li>
            <li>
              <a href={ARC_DOCS} target="_blank" rel="noopener noreferrer" className={linkClass}>
                Arc Documentation <ExternalLink className="ml-1.5 size-3.5" aria-hidden="true" />
              </a>
            </li>
          </ul>
        </nav>
      </div>
      <div className="border-t px-4 py-5 text-center text-xs sm:px-6" style={{ borderColor: 'var(--border)', color: 'var(--subtle)' }}>
        Arc Mainnet moves real USDC and blockchain transactions cannot be reversed. TopPay is non-custodial software, not a bank or financial advice.
      </div>
    </footer>
  )
}
