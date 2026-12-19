import { Wallet } from 'lucide-react'
import { Wordmark } from '@/components/Logo'
import { ThemeToggle } from '@/components/ThemeToggle'
import { SectionLink } from './shared'

const LINKS = [
  { id: 'features', label: 'Features' },
  { id: 'how-it-works', label: 'How it works' },
  { id: 'use-cases', label: 'Use cases' },
  { id: 'faq', label: 'FAQ' },
] as const

/** Sticky glass bar: brand, section links on larger screens, theme switch and the Connect Wallet button. */
export function LandingHeader({ onConnect }: { onConnect: () => void }) {
  return (
    <header className="sticky top-0 z-40 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bar-bg)', backdropFilter: 'blur(20px) saturate(160%)', WebkitBackdropFilter: 'blur(20px) saturate(160%)' }}>
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <a href="#top" aria-label="TopPay home" className="flex min-h-11 items-center" onClick={(event) => { event.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
          <Wordmark />
        </a>
        <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
          {LINKS.map((link) => (
            <SectionLink key={link.id} id={link.id} className="rounded-full px-3.5 py-2 text-sm font-medium transition-colors hover:bg-[var(--fill)]">
              {link.label}
            </SectionLink>
          ))}
        </nav>
        <span className="flex items-center gap-2">
          <span className="hidden min-[360px]:inline-flex">
            <ThemeToggle />
          </span>
          <button type="button" onClick={onConnect} className="btn btn-primary !min-h-11 whitespace-nowrap !px-3.5 text-sm sm:!px-5">
            <Wallet className="hidden size-4 min-[400px]:block" aria-hidden="true" /> Connect Wallet
          </button>
        </span>
      </div>
    </header>
  )
}
