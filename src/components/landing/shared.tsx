import { useEffect, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from 'react'

/** Fades a block in once, the first time it scrolls into view. Shows immediately when the browser has no IntersectionObserver. */
export function Reveal({ children, delay = 0, as: Tag = 'div', className = '' }: { children: ReactNode; delay?: number; as?: ElementType; className?: string }) {
  const ref = useRef<HTMLElement>(null)
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const node = ref.current
    if (!node || seen) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true)
          observer.disconnect()
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [seen])
  return (
    <Tag ref={ref} className={`reveal ${className}`} data-in={seen} style={{ '--reveal-delay': `${delay}ms` } as CSSProperties}>
      {children}
    </Tag>
  )
}

/** Smoothly scrolls to a section without touching the URL hash (the hash is the app's page router). */
export function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function SectionLink({ id, children, className = '' }: { id: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={`#${id}`}
      className={className}
      onClick={(event) => {
        event.preventDefault()
        scrollToSection(id)
      }}
    >
      {children}
    </a>
  )
}

export function SectionHeading({ label, title, body, align = 'center' }: { label: string; title: ReactNode; body?: string; align?: 'center' | 'left' }) {
  return (
    <div className={align === 'center' ? 'mx-auto max-w-2xl text-center' : 'max-w-2xl'}>
      <p className="label">{label}</p>
      <h2 className="display mt-3 text-balance text-3xl font-bold leading-tight tracking-tight sm:text-4xl">{title}</h2>
      {body && (
        <p className="mt-4 text-pretty text-base sm:text-lg" style={{ color: 'var(--muted)' }}>
          {body}
        </p>
      )}
    </div>
  )
}

export const Section = ({ id, children, className = '', width = 'max-w-6xl' }: { id?: string; children: ReactNode; className?: string; width?: string }) => (
  <section id={id} className={`mx-auto w-full ${width} px-4 py-16 sm:px-6 sm:py-24 lg:px-8 ${className}`}>
    {children}
  </section>
)
