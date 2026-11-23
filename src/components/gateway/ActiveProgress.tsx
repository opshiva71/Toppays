import { Check, Loader2, X } from 'lucide-react'
import type { GatewayState } from '@/hooks/useGateway'
import type { GatewayDeposit, GatewayTransfer } from '@/services/gateway/gatewayTracker'

type StepState = 'done' | 'active' | 'todo' | 'failed'

function depositSteps(deposit: GatewayDeposit): { label: string; state: StepState }[] {
  const failed = Boolean(deposit.failure)
  const firstOpen = (done: boolean, previous: boolean): StepState => (done ? 'done' : previous ? (failed ? 'failed' : 'active') : 'todo')
  const approved = !deposit.approvalNeeded || Boolean(deposit.approvalConfirmed)
  return [
    ...(deposit.approvalNeeded ? [{ label: 'Approve USDC (exact amount)', state: firstOpen(approved, true) }] : []),
    { label: 'Deposit into the Gateway Wallet', state: firstOpen(Boolean(deposit.depositTx), approved) },
    { label: 'Deposit confirmed onchain', state: firstOpen(Boolean(deposit.depositConfirmed), Boolean(deposit.depositTx)) },
    { label: 'Credited by Circle', state: firstOpen(Boolean(deposit.creditedAt), Boolean(deposit.depositConfirmed)) },
  ]
}

function transferSteps(transfer: GatewayTransfer): { label: string; state: StepState }[] {
  const failed = transfer.status === 'failed'
  const signed = transfer.status !== 'awaiting-signature'
  const attested = Boolean(transfer.attestation) || transfer.status === 'forwarding' || Boolean(transfer.mintTx) || transfer.status === 'completed'
  const minted = transfer.status === 'completed'
  const open = (done: boolean, previous: boolean): StepState => (done ? 'done' : previous ? (failed ? 'failed' : 'active') : 'todo')
  return [
    { label: 'Sign the burn intent', state: open(signed && transfer.status !== 'submitting', true) },
    { label: 'Circle issues the attestation', state: open(attested, signed) },
    { label: transfer.forwarder ? 'Circle mints on the destination' : 'Mint on the destination', state: open(Boolean(transfer.mintTx) || minted, attested) },
    { label: 'Verified from the mint event', state: open(minted, Boolean(transfer.mintTx)) },
  ]
}

/** The step list for whatever is running (or the newest unfinished item), driven only by saved, verified facts. */
export function ActiveProgress({ gateway }: { gateway: GatewayState }) {
  const record = gateway.records.find((item) => item.id === gateway.activeId) ?? (gateway.busy ? undefined : undefined)
  if (!record) {
    return gateway.busy ? (
      <section className="card flex items-center gap-3 p-4 text-sm" role="status" aria-live="polite">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> {gateway.note || 'Working…'}
      </section>
    ) : null
  }
  const steps = record.kind === 'deposit' ? depositSteps(record) : transferSteps(record)
  return (
    <section className="card p-4 sm:p-5" aria-label="Progress" data-testid="gateway-progress">
      <h2 className="display text-base font-semibold">{record.kind === 'deposit' ? 'Deposit in progress' : 'Transfer in progress'}</h2>
      <ol className="mt-3 space-y-2.5">
        {steps.map((step) => (
          <li key={step.label} className="flex items-center gap-3 text-sm">
            <span className="grid size-6 shrink-0 place-items-center rounded-full" style={{ background: step.state === 'done' ? 'rgba(52,211,153,0.18)' : step.state === 'failed' ? 'rgba(248,113,113,0.18)' : 'var(--fill)', color: step.state === 'done' ? 'var(--success)' : step.state === 'failed' ? 'var(--danger)' : 'var(--muted)' }}>
              {step.state === 'done' ? <Check className="size-3.5" /> : step.state === 'failed' ? <X className="size-3.5" /> : step.state === 'active' ? <Loader2 className="size-3.5 animate-spin" /> : <span className="size-1.5 rounded-full bg-current" />}
            </span>
            <span style={{ color: step.state === 'todo' ? 'var(--muted)' : 'var(--ink)' }}>{step.label}</span>
          </li>
        ))}
      </ol>
      {gateway.note && (
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }} role="status" aria-live="polite">
          {gateway.note}
        </p>
      )}
      <p className="mt-3 text-xs" style={{ color: 'var(--subtle)' }}>
        If you close this page the money is safe: Circle keeps the record and TopPay resumes from Gateway History.
      </p>
    </section>
  )
}
