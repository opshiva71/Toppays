import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/** Open/closed preference for this browser tab session only: a fresh session always starts collapsed. */
export function useSessionFlag(key: string): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      return sessionStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  const update = (next: boolean) => {
    setValue(next)
    try {
      sessionStorage.setItem(key, next ? '1' : '0')
    } catch {
      // Storage unavailable: the choice still applies until the page reloads.
    }
  }
  return [value, update]
}

interface CollapsibleSectionProps {
  title: string
  /** Decorative icon before the title. */
  icon?: ReactNode
  /** Short text before Show / Hide (for example a count). Plain text only, so it never carries an icon. */
  summary?: ReactNode
  /** sessionStorage key: every section remembers its own choice, independently of the others. */
  storageKey: string
  children: ReactNode
  className?: string
}

/**
 * A section that is collapsed on a fresh session. The header is one button (aria-expanded) with a chevron; the
 * content animates open and closed, and while closed it is both invisible and `inert`, so it can neither be
 * focused with the keyboard nor read by a screen reader. Reduced-motion users get no animation.
 */
export function CollapsibleSection({ title, icon, summary, storageKey, children, className = 'mt-4' }: CollapsibleSectionProps) {
  const [open, setOpen] = useSessionFlag(storageKey)
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (panel.current) panel.current.inert = !open
  }, [open])

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={panelId}
        className="inner flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--fill-hover)]"
      >
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          {icon}
          <span className="truncate">{title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs" style={{ color: 'var(--subtle)' }}>
          {summary && (
            <>
              <span>{summary}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>{open ? 'Hide' : 'Show'}</span>
          <ChevronDown className="size-4 transition-transform duration-300 motion-reduce:transition-none" style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }} aria-hidden="true" />
        </span>
      </button>
      <div id={panelId} ref={panel} className="collapse" data-open={open}>
        <div className="collapse-inner">{children}</div>
      </div>
    </div>
  )
}
