/**
 * Onchain side of Gateway: validates a network before it is offered, and reads balances, allowances and receipts
 * straight from the chain. Circle's API is used for the unified ledger; these reads are the independent check.
 */

import { erc20Abi, type Address, type Hex, type PublicClient } from 'viem'
import { getPublicClient } from '../cctp/cctpContractService'
import { getInfo } from './gatewayApi'
import { GATEWAY_CONTRACTS, type GatewayEnvironment, type GatewayNetwork } from './gatewayConfig'
import { GATEWAY_MINTER_ABI, GATEWAY_WALLET_ABI } from './gatewayProtocol'

export interface GatewayCheck {
  name: string
  ok: boolean
  detail: string
}
export interface GatewayValidation {
  ok: boolean
  checks: GatewayCheck[]
  /** The first failing check, in plain words, for the UI. */
  reason?: string
}

export const clientFor = (network: GatewayNetwork): PublicClient => getPublicClient(network)

const CACHE_MS = 10 * 60 * 1000
const cache = new Map<string, { at: number; result: Promise<GatewayValidation> }>()
let infoCache: { at: number; environment: GatewayEnvironment; value: ReturnType<typeof getInfo> } | undefined

function circleInfo(environment: GatewayEnvironment) {
  if (!infoCache || infoCache.environment !== environment || Date.now() - infoCache.at > CACHE_MS) {
    const value = getInfo(environment)
    value.catch(() => {
      infoCache = undefined // never cache a failure
    })
    infoCache = { at: Date.now(), environment, value }
  }
  return infoCache.value
}

async function validate(network: GatewayNetwork): Promise<GatewayValidation> {
  const checks: GatewayCheck[] = []
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail })
  const expected = GATEWAY_CONTRACTS[network.environment]

  add('Circle lists the contracts', network.wallet === expected.wallet && network.minter === expected.minter, `Wallet ${network.wallet}, Minter ${network.minter}`)

  try {
    const info = (await circleInfo(network.environment)).find((entry) => entry.domain === network.domain)
    add('Circle Gateway lists this network', Boolean(info), info ? `${info.chain} ${info.network}, domain ${info.domain}` : 'not in /v1/info')
    if (info) {
      add('Circle reports the same contract addresses', info.wallet === network.wallet && info.minter === network.minter, `${info.wallet} / ${info.minter}`)
      add('Circle reports USDC as supported', info.usdcSupported, info.usdcSupported ? 'USDC' : 'USDC not listed')
    }
  } catch (error) {
    add("Circle's /v1/info is reachable", false, error instanceof Error ? error.message : 'unreachable')
  }

  try {
    const client = clientFor(network)
    const [chainId, walletCode, minterCode] = await Promise.all([client.getChainId(), client.getCode({ address: network.wallet }), client.getCode({ address: network.minter })])
    add('RPC answers chain ' + network.chainId, chainId === network.chainId, `chain ${chainId}`)
    add('Gateway Wallet has contract code', Boolean(walletCode) && walletCode !== '0x', network.wallet)
    add('Gateway Minter has contract code', Boolean(minterCode) && minterCode !== '0x', network.minter)
    if (walletCode && walletCode !== '0x' && minterCode && minterCode !== '0x') {
      const [walletDomain, minterDomain, walletUsdc, minterUsdc, symbol, decimals] = await Promise.all([
        client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'domain' }),
        client.readContract({ address: network.minter, abi: GATEWAY_MINTER_ABI, functionName: 'domain' }),
        client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'isTokenSupported', args: [network.usdc] }),
        client.readContract({ address: network.minter, abi: GATEWAY_MINTER_ABI, functionName: 'isTokenSupported', args: [network.usdc] }),
        client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'symbol' }),
        client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'decimals' }),
      ])
      add('Gateway Wallet domain matches', walletDomain === network.domain, `domain ${walletDomain}`)
      add('Gateway Minter domain matches', minterDomain === network.domain, `domain ${minterDomain}`)
      add('Gateway Wallet accepts this USDC', walletUsdc, network.usdc)
      add('Gateway Minter mints this USDC', minterUsdc, network.usdc)
      add('USDC has 6 decimals', symbol === 'USDC' && decimals === 6, `${symbol}/${decimals}`)
    }
  } catch (error) {
    add('The network could be checked', false, error instanceof Error ? error.message.slice(0, 140) : 'RPC error')
  }
  const failed = checks.find((check) => !check.ok)
  return { ok: !failed, checks, reason: failed ? `${failed.name}: ${failed.detail}` : undefined }
}

/** Validates a network (cached for ten minutes, never caching a network that could not be reached). */
export function validateGatewayNetwork(network: GatewayNetwork, force = false): Promise<GatewayValidation> {
  const key = `${network.environment}:${network.id}`
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.result
  const result = validate(network)
  cache.set(key, { at: Date.now(), result })
  void result.then((value) => {
    if (!value.ok) cache.delete(key)
  })
  return result
}

/* ------------------------------- balance reads ------------------------------- */

export async function readWalletUsdc(network: GatewayNetwork, owner: Address, client: PublicClient = clientFor(network)): Promise<bigint> {
  return client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })
}
export async function readAllowanceToWallet(network: GatewayNetwork, owner: Address, client: PublicClient = clientFor(network)): Promise<bigint> {
  return client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, network.wallet] })
}
export interface OnchainGatewayBalance {
  /** Deposited and usable once Circle has seen the deposit finalize. */
  available: bigint
  /** In a trustless withdrawal, no longer spendable. */
  withdrawing: bigint
}
export async function readOnchainGatewayBalance(network: GatewayNetwork, owner: Address, client: PublicClient = clientFor(network)): Promise<OnchainGatewayBalance> {
  const [available, withdrawing] = await Promise.all([
    client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'availableBalance', args: [network.usdc, owner] }),
    client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'withdrawingBalance', args: [network.usdc, owner] }),
  ])
  return { available, withdrawing }
}
export async function readDenylisted(network: GatewayNetwork, address: Address, client: PublicClient = clientFor(network)): Promise<boolean> {
  return client.readContract({ address: network.wallet, abi: GATEWAY_WALLET_ABI, functionName: 'isDenylisted', args: [address] })
}
export async function readSpecUsed(network: GatewayNetwork, hash: Hex, client: PublicClient = clientFor(network)): Promise<boolean> {
  return client.readContract({ address: network.minter, abi: GATEWAY_MINTER_ABI, functionName: 'isTransferSpecHashUsed', args: [hash] })
}
