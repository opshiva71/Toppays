import { Check } from 'lucide-react'
import { Sheet } from '@/components/Sheet'
import type { CctpNetwork } from '@/services/cctp/cctpConfig'

/** A brand-neutral monogram (a label, not a logo) so every network is recognizable without shipping trademarks. */
export function NetworkMark({ network, size = 40 }: { network: Pick<CctpNetwork, 'name' | 'chainId'>; size?: number }) {
  const hue = (network.chainId * 47) % 360
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-2xl font-bold text-white"
      style={{ width: size, height: size, fontSize: size * 0.4, background: `linear-gradient(135deg, hsl(${hue} 78% 56%), hsl(${(hue + 40) % 360} 74% 44%))` }}
      aria-hidden="true"
    >
      {network.name.slice(0, 1)}
    </span>
  )
}

interface NetworkPickerProps {
  open: boolean
  title: string
  networks: readonly CctpNetwork[]
  selectedId: string
  /** Second line for each network. Defaults to the CCTP details used by the bridge. */
  describe?: (network: CctpNetwork) => string
  onSelect: (id: string) => void
  onClose: () => void
}

export function NetworkPicker({ open, title, networks, selectedId, describe, onSelect, onClose }: NetworkPickerProps) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <ul className="space-y-2" role="listbox" aria-label={title}>
        {networks.map((network) => {
          const selected = network.id === selectedId
          return (
            <li key={network.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onSelect(network.id)
                  onClose()
                }}
                className="inner flex min-h-[64px] w-full items-center gap-3 p-3 text-left transition-colors hover:bg-[var(--fill-hover)]"
                style={selected ? { outline: '2px solid var(--accent)' } : undefined}
              >
                <NetworkMark network={network} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{network.name}</span>
                  <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
                    {describe ? describe(network) : `Chain ${network.chainId} · CCTP domain ${network.domain}${network.fastTransferSource ? ' · Fast Transfer' : ''}`}
                  </span>
                </span>
                {selected && <Check className="size-4 shrink-0" style={{ color: 'var(--accent-hover)' }} aria-hidden="true" />}
              </button>
            </li>
          )
        })}
      </ul>
      <p className="mt-4 text-xs" style={{ color: 'var(--subtle)' }}>
        Only networks that Circle lists and that pass TopPay&apos;s onchain checks are offered.
      </p>
    </Sheet>
  )
}
