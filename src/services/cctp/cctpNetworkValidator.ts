/**
 * Verifies, against the live chain, that a CCTP network entry is what Circle says it is before it is offered
 * for a transfer, and validates a route (source, destination, speed, amount) with plain-language reasons.
 */

import { erc20Abi, getAddress, type PublicClient } from 'viem'
import { FINALITY, type CctpNetwork } from './cctpConfig'
import { MESSAGE_TRANSMITTER_V2_ABI, TOKEN_MESSENGER_V2_ABI, USDC_DECIMALS, getPublicClient, readBurnLimit } from './cctpContractService'

export interface Check {
  name: string
  ok: boolean
  detail: string
}

export interface NetworkValidation {
  network: CctpNetwork
  ok: boolean
  checks: Check[]
  /** Per-message burn cap read from the TokenMinterV2 (USDC base units), when readable. */
  burnLimit: bigint | null
  checkedAt: number
}

const TTL_MS = 10 * 60_000
const cache = new Map<string, NetworkValidation>()

async function attempt<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.split('\n')[0].slice(0, 140) : 'failed' }
  }
}

/** Runs every onchain check for one network. Never throws: failures become failed checks. */
export async function validateNetwork(network: CctpNetwork, client: PublicClient = getPublicClient(network)): Promise<NetworkValidation> {
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail })

  const chainId = await attempt(() => client.getChainId())
  add('Chain id', chainId.ok && chainId.value === network.chainId, chainId.ok ? `RPC reports ${chainId.value}, expected ${network.chainId}` : chainId.error)

  const codes = await attempt(() =>
    Promise.all([network.tokenMessenger, network.messageTransmitter, network.tokenMinter, network.usdc].map((address) => client.getCode({ address }))),
  )
  const labels = ['TokenMessengerV2', 'MessageTransmitterV2', 'TokenMinterV2', 'USDC']
  labels.forEach((label, index) => {
    const code = codes.ok ? codes.value[index] : undefined
    add(`${label} has code`, Boolean(code && code !== '0x'), codes.ok ? (code && code !== '0x' ? 'deployed' : 'no contract at this address') : codes.error)
  })

  const domain = await attempt(() => client.readContract({ address: network.messageTransmitter, abi: MESSAGE_TRANSMITTER_V2_ABI, functionName: 'localDomain' }))
  add('CCTP domain', domain.ok && Number(domain.value) === network.domain, domain.ok ? `contract says ${domain.value}, expected ${network.domain}` : domain.error)

  const linkedTransmitter = await attempt(() => client.readContract({ address: network.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'localMessageTransmitter' }))
  add('TokenMessenger uses this MessageTransmitter', linkedTransmitter.ok && getAddress(linkedTransmitter.value) === network.messageTransmitter, linkedTransmitter.ok ? linkedTransmitter.value : linkedTransmitter.error)
  const linkedMinter = await attempt(() => client.readContract({ address: network.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'localMinter' }))
  add('TokenMessenger uses this TokenMinter', linkedMinter.ok && getAddress(linkedMinter.value) === network.tokenMinter, linkedMinter.ok ? linkedMinter.value : linkedMinter.error)

  const meta = await attempt(() =>
    Promise.all([
      client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'symbol' }),
      client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'decimals' }),
    ]),
  )
  add('USDC token', meta.ok && meta.value[0] === 'USDC' && meta.value[1] === USDC_DECIMALS, meta.ok ? `${meta.value[0]} with ${meta.value[1]} decimals` : meta.error)

  const limit = await attempt(() => readBurnLimit(client, network))
  add('USDC is burnable through CCTP', limit.ok && limit.value > 0n, limit.ok ? `per-message limit ${limit.value / 10n ** BigInt(USDC_DECIMALS)} USDC` : limit.error)

  return { network, ok: checks.every((check) => check.ok), checks, burnLimit: limit.ok ? limit.value : null, checkedAt: Date.now() }
}

/** Cached validation (10 minutes). */
export async function getNetworkValidation(network: CctpNetwork, force = false): Promise<NetworkValidation> {
  const key = `${network.environment}:${network.id}`
  const cached = cache.get(key)
  if (!force && cached && Date.now() - cached.checkedAt < TTL_MS) return cached
  const fresh = await validateNetwork(network)
  // A failure is not cached for long, so a transient RPC problem does not disable a network for ten minutes.
  cache.set(key, fresh.ok ? fresh : { ...fresh, checkedAt: Date.now() - TTL_MS + 30_000 })
  return fresh
}

export interface RouteInput {
  source: CctpNetwork
  destination: CctpNetwork
  speed: 'standard' | 'fast'
  /** USDC base units; omit to validate only the route itself. */
  amount?: bigint
  sourceValidation?: NetworkValidation
  destinationValidation?: NetworkValidation
}

export interface RouteVerdict {
  ok: boolean
  /** Why the route cannot be used, in plain language. Empty when ok. */
  reasons: string[]
}

/** Static plus validated checks for a route. A direction that cannot work is disabled with a reason, never faked. */
export function validateRoute(input: RouteInput): RouteVerdict {
  const reasons: string[] = []
  const { source, destination, speed, amount } = input
  if (source.environment !== destination.environment) reasons.push('Source and destination must be on the same environment.')
  if (source.id === destination.id) reasons.push('Choose two different networks.')
  if (speed === 'fast' && !source.fastTransferSource) reasons.push(`${source.name} does not offer Fast Transfer as a source. Use Standard Transfer.`)
  if (input.sourceValidation && !input.sourceValidation.ok) reasons.push(`${source.name} failed the onchain CCTP checks, so it is disabled.`)
  if (input.destinationValidation && !input.destinationValidation.ok) reasons.push(`${destination.name} failed the onchain CCTP checks, so it is disabled.`)
  if (amount !== undefined) {
    if (amount <= 0n) reasons.push('Enter an amount greater than zero.')
    const limit = input.sourceValidation?.burnLimit
    if (limit && amount > limit) reasons.push(`The maximum for one CCTP transfer is ${limit / 10n ** BigInt(USDC_DECIMALS)} USDC. Split it into smaller transfers.`)
  }
  return { ok: reasons.length === 0, reasons }
}

export const FINALITY_FOR = (speed: 'standard' | 'fast') => (speed === 'fast' ? FINALITY.fast : FINALITY.standard)
