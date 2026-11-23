/**
 * Chooses which chains' deposits fund a transfer. The balance looks unified, but every burn comes from one specific
 * chain, so a transfer is one burn intent per source chain. Pure and deterministic: the same inputs give the same plan.
 */

import { MAX_BURN_INTENTS } from './gatewayConfig'

export interface PlannedIntent {
  domain: number
  /** USDC base units minted to the recipient from this source. */
  value: bigint
  /** The most Circle may charge on this burn (the cap Circle estimated). */
  maxFee: bigint
}

export type Plan = { ok: true; intents: PlannedIntent[] } | { ok: false; reason: string; shortfall?: bigint }

/**
 * Order of preference: the destination chain itself (a plain withdrawal pays no transfer fee), then Arc (Gateway
 * charges no transfer fee when Arc is the source or destination), then the largest balance first.
 */
export function sourceOrder(balances: ReadonlyMap<number, bigint>, destinationDomain: number, arcDomain: number): number[] {
  const rank = (domain: number) => (domain === destinationDomain ? 0 : domain === arcDomain ? 1 : 2)
  return [...balances.entries()]
    .filter(([, balance]) => balance > 0n)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || (a[1] === b[1] ? a[0] - b[0] : a[1] > b[1] ? -1 : 1))
    .map(([domain]) => domain)
}

/**
 * Allocates `amount` across the sources. `feeCap(domain, value)` is the fee cap for burning `value` there; each
 * intent needs balance >= value + fee. Prefers one source; falls back to several, never more than 16.
 */
export function allocate(params: { amount: bigint; balances: ReadonlyMap<number, bigint>; destinationDomain: number; arcDomain: number; feeCap: (domain: number, value: bigint) => bigint }): Plan {
  const { amount, balances, destinationDomain, arcDomain, feeCap } = params
  if (amount <= 0n) return { ok: false, reason: 'Enter an amount greater than zero.' }
  const order = sourceOrder(balances, destinationDomain, arcDomain)
  if (order.length === 0) return { ok: false, reason: 'Your Gateway balance is empty. Deposit USDC first.', shortfall: amount }

  for (const domain of order) {
    const balance = balances.get(domain) ?? 0n
    const fee = feeCap(domain, amount)
    if (balance >= amount + fee) return { ok: true, intents: [{ domain, value: amount, maxFee: fee }] }
  }

  const intents: PlannedIntent[] = []
  let remaining = amount
  for (const domain of order) {
    if (remaining === 0n || intents.length >= MAX_BURN_INTENTS) break
    const balance = balances.get(domain) ?? 0n
    // The most this source can contribute after its own fee. The fee depends on the value, so settle it in a few passes.
    let value = balance < remaining ? balance : remaining
    for (let pass = 0; pass < 4 && value > 0n; pass += 1) {
      const fee = feeCap(domain, value)
      if (balance >= value + fee) break
      value = balance > fee ? balance - fee : 0n
    }
    if (value <= 0n) continue
    const fee = feeCap(domain, value)
    if (balance < value + fee) continue
    intents.push({ domain, value, maxFee: fee })
    remaining -= value
  }
  if (remaining > 0n) {
    return { ok: false, reason: 'Your Gateway balance cannot cover this amount plus the transfer fees. Try a smaller amount.', shortfall: remaining }
  }
  return { ok: true, intents }
}

/** Every intent must be fully funded: balance >= value + maxFee. */
export function isFunded(intents: readonly PlannedIntent[], balances: ReadonlyMap<number, bigint>): boolean {
  return intents.every((intent) => (balances.get(intent.domain) ?? 0n) >= intent.value + intent.maxFee)
}
