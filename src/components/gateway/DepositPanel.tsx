import { useState } from 'react'
import { ChevronDown, Info, Loader2, ShieldAlert } from 'lucide-react'
import { NetworkMark, NetworkPicker } from '@/components/bridge/NetworkPicker'
import { formatUsdc } from '@/services/cctp/cctpBridgeService'
import type { GatewayState } from '@/hooks/useGateway'

export function DepositPanel({ gateway }: { gateway: GatewayState }) {
  const [picking, setPicking] = useState(false)
  const { depositNetwork: network, depositAmount: amount, depositPre, depositPreFailed, depositValidation, depositValidating } = gateway
  const balance = depositPre?.balance
  const allowance = depositPre?.allowance
  const over = amount !== null && balance !== undefined && amount > balance
  const needsApproval = amount !== null && allowance !== undefined ? allowance < amount : undefined
  const validationFailed = depositValidation !== undefined && !depositValidation.ok

  const label = (() => {
    if (gateway.busy) return 'Working…'
    if (depositValidating) return 'Checking network…'
    if (validationFailed) return 'Network unavailable'
    if (amount === null || amount === 0n) return 'Enter an amount'
    if (over) return 'Insufficient USDC balance'
    if (balance === undefined) return 'Reading your balance…'
    return needsApproval ? 'Approve and deposit' : 'Deposit USDC'
  })()
  const canDeposit = !gateway.busy && !validationFailed && !depositValidating && amount !== null && amount > 0n && !over && balance !== undefined

  return (
    <div className="space-y-3" role="tabpanel" aria-label="Deposit">
      <div className="inner p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="label">Deposit from</span>
          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full border px-2.5 py-1 text-sm font-semibold" style={{ borderColor: 'var(--border)', background: 'var(--fill)' }} onClick={() => setPicking(true)} aria-label={`Deposit network: ${network.name}. Change`} disabled={gateway.busy}>
            <NetworkMark network={network} size={24} />
            {network.name}
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 text-xs" style={{ color: 'var(--muted)' }}>
          <span>Your USDC on {network.name}</span>
          <span className="flex items-center gap-2">
            <span className="tabular-nums" data-testid="deposit-wallet-balance">
              {balance === undefined ? (depositPreFailed ? 'unavailable' : '…') : `${formatUsdc(balance)} USDC`}
            </span>
            <button type="button" className="rounded-full px-2.5 py-1 text-xs font-semibold" style={{ background: 'rgba(59,130,246,0.14)', color: 'var(--accent-hover)' }} disabled={balance === undefined || balance === 0n} onClick={() => balance !== undefined && gateway.setDepositText(formatUsdc(balance).replace(/,/g, ''))}>
              MAX
            </button>
          </span>
        </div>
        <label className="mt-2 flex items-baseline gap-2">
          <span className="sr-only">Amount to deposit</span>
          <input className="display w-full min-w-0 bg-transparent text-4xl font-bold tabular-nums outline-none placeholder:text-slate-500 focus-visible:!outline-none" inputMode="decimal" autoComplete="off" placeholder="0.00" value={gateway.depositText} onChange={(event) => gateway.setDepositText(event.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount to deposit" />
          <span className="text-lg font-semibold" style={{ color: 'var(--muted)' }}>
            USDC
          </span>
        </label>
        {gateway.depositText !== '' && amount === null && (
          <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>
            Enter a USDC amount with at most 6 decimals.
          </p>
        )}
      </div>

      <dl className="inner divide-y p-1 text-sm" style={{ borderColor: 'var(--border)' }}>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>You deposit</dt>
          <dd className="tabular-nums">{amount ? `${formatUsdc(amount)} USDC` : '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>USDC approval</dt>
          <dd data-testid="deposit-approval">{amount === null || needsApproval === undefined ? 'Checked when you enter an amount' : needsApproval ? 'Approval required: exactly this amount, never unlimited' : 'Approved'}</dd>
        </div>
        <div className="flex justify-between gap-3 px-3 py-2.5">
          <dt style={{ color: 'var(--muted)' }}>Credited to your unified balance</dt>
          <dd>{network.depositTime} (estimate)</dd>
        </div>
      </dl>

      {validationFailed && (
        <p role="alert" className="flex items-start gap-2 rounded-xl p-3 text-sm" style={{ background: 'rgba(248,113,113,0.1)', color: 'var(--danger)' }}>
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Gateway is not available on {network.name} right now: {depositValidation?.reason}. Nothing will be sent.
        </p>
      )}
      {network.depositTime.includes('minutes') && (
        <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--muted)' }}>
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Gateway waits for the deposit to finalize on {network.name}. Until then it shows as pending and cannot be spent.
        </p>
      )}
      <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--subtle)' }}>
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        Only deposit with this button. Sending USDC straight to the Gateway contract is not credited and cannot be recovered.
      </p>
      {gateway.error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--danger)' }}>
          {gateway.error}
        </p>
      )}
      <button type="button" className="btn btn-primary w-full" disabled={!canDeposit} onClick={() => void gateway.deposit()}>
        {gateway.busy && <Loader2 className="size-4 animate-spin" />} {label}
      </button>
      <NetworkPicker open={picking} title="Deposit from" networks={gateway.networks} selectedId={gateway.depositId} describe={(item) => `Credited in ${(item as typeof network).depositTime}`} onSelect={gateway.selectDeposit} onClose={() => setPicking(false)} />
    </div>
  )
}
