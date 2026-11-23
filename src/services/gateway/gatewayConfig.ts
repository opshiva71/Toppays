/**
 * Circle Gateway configuration. Gateway gives one unified USDC balance: USDC is deposited into the Gateway Wallet
 * contract on any supported chain, and later minted on any supported chain through the Gateway Minter with a
 * signed burn intent and Circle's attestation.
 *
 * Every address below comes from Circle's published tables
 * (developers.circle.com/gateway/references/contract-addresses) and is cross-checked at runtime against Circle's
 * live `/v1/info` and the chains themselves before a network is offered. Nothing here is trusted blindly.
 *
 * Gateway needs no API key: its REST API is public and every transfer is authorised by the user's own EIP-712
 * signature, so there are no credentials to configure.
 */

import { getAddress, type Address } from 'viem'
import { networksFor, type CctpEnvironment, type CctpNetwork } from '../cctp/cctpConfig'

export type GatewayEnvironment = CctpEnvironment

export const GATEWAY_API: Record<GatewayEnvironment, string> = {
  mainnet: 'https://gateway-api.circle.com/v1',
  testnet: 'https://gateway-api-testnet.circle.com/v1',
}

/** Circle's published contract addresses. The same pair serves every EVM chain of an environment. */
export const GATEWAY_CONTRACTS: Record<GatewayEnvironment, { wallet: Address; minter: Address }> = {
  mainnet: { wallet: getAddress('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'), minter: getAddress('0x2222222d7164433c4c09b0b0d809a9b52c04c205') },
  testnet: { wallet: getAddress('0x0077777d7eba4688bdef3e311b846f25870a19b9'), minter: getAddress('0x0022222abe238cc2c7bb1f21003f0a260052475b') },
}

/**
 * The EVM chains where Circle lists Gateway USDC AND TopPay has independently verified the chain, RPC and USDC
 * address (the CCTP registry). Sei, HyperEVM and Solana are supported by Gateway but not enabled here: they have not
 * been verified in TopPay, and Solana needs a different wallet.
 */
export const GATEWAY_DOMAINS: Record<GatewayEnvironment, readonly number[]> = {
  mainnet: [0, 1, 2, 3, 6, 7, 10, 13, 14, 26],
  testnet: [0, 6, 26],
}

/** Circle's documented time before a deposit is credited (required block confirmations), as an estimate label. */
const DEPOSIT_TIME: Record<number, string> = {
  0: 'about 13 to 19 minutes',
  1: 'about 8 seconds',
  2: 'about 13 to 19 minutes',
  3: 'about 13 to 19 minutes',
  6: 'about 13 to 19 minutes',
  7: 'about 8 seconds',
  10: 'about 13 to 19 minutes',
  13: 'about 8 seconds',
  14: 'about 13 to 19 minutes',
  26: 'under a second',
}

export interface GatewayNetwork extends CctpNetwork {
  wallet: Address
  minter: Address
  /** Estimate of how long a deposit takes to be credited. Circle's published average, never a promise. */
  depositTime: string
}

export function gatewayNetworks(environment: GatewayEnvironment): readonly GatewayNetwork[] {
  const { wallet, minter } = GATEWAY_CONTRACTS[environment]
  return networksFor(environment)
    .filter((network) => GATEWAY_DOMAINS[environment].includes(network.domain))
    .map((network) => ({ ...network, wallet, minter, depositTime: DEPOSIT_TIME[network.domain] ?? 'varies by chain' }))
}

export function findGatewayNetwork(environment: GatewayEnvironment, id: string): GatewayNetwork | undefined {
  return gatewayNetworks(environment).find((network) => network.id === id)
}

export const USDC_DECIMALS = 6
/** The API accepts at most 16 burn intents in one transfer request. */
export const MAX_BURN_INTENTS = 16
/** Circle documents that an attestation expires if it is not minted within about 10 minutes. */
export const ATTESTATION_VALIDITY_NOTE = 'about 10 minutes'
/** More than this asks for an extra, explicit confirmation. */
export const LARGE_AMOUNT_USDC = 100n * 1_000_000n
