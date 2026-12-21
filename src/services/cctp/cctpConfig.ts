/**
 * Circle CCTP V2 network registry. Every address and domain below comes from Circle's published tables
 * (developers.circle.com/cctp/references/contract-addresses and /concepts/supported-chains-and-domains,
 * USDC addresses from /stablecoins/usdc-contract-addresses). Nothing here is trusted at runtime:
 * `cctpNetworkValidator` re-checks chain id, code, domain and contract links onchain before a network is
 * offered for a transfer, so a wrong entry disables that network instead of misrouting funds.
 *
 * To add a network: add one entry, run `bun run verify:cctp`, and enable it only if every check passes.
 */

import { getAddress, type Address } from 'viem'

export type CctpEnvironment = 'mainnet' | 'testnet'

export interface CctpNetwork {
  /** Stable id used in storage and URLs. */
  id: string
  name: string
  environment: CctpEnvironment
  chainId: number
  /** Circle CCTP domain id (not a chain id). */
  domain: number
  rpcUrls: readonly string[]
  explorerUrl: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  /** USDC ERC-20 (6 decimals on every CCTP chain, including Arc's ERC-20 interface). */
  usdc: Address
  tokenMessenger: Address
  messageTransmitter: Address
  tokenMinter: Address
  /** Circle lists Fast Transfer as available when this chain is the SOURCE. */
  fastTransferSource: boolean
  /** Circle's Forwarding Service can mint on this network for you (a destination capability, from Circle's supported-blockchains table). */
  forwardingDestination: boolean
  /** Average attestation time for a Standard Transfer from this chain, from Circle's finality table. An estimate, never a promise. */
  standardTime: string
  /** Average attestation time for a Fast Transfer from this chain (only when fastTransferSource). */
  fastTime?: string
  /** Gas on this chain is paid in USDC itself (Arc), which changes the balance maths. */
  gasIsUsdc?: boolean
}

/** CCTP V2 finality thresholds: 1000 = confirmed (Fast Transfer), 2000 = finalized (Standard Transfer). */
export const FINALITY = { fast: 1000, standard: 2000 } as const

export const IRIS_API: Record<CctpEnvironment, string> = {
  mainnet: 'https://iris-api.circle.com',
  testnet: 'https://iris-api-sandbox.circle.com',
}

/** Per-message burn cap is read onchain (TokenMinterV2.burnLimitsPerMessage); this is only the documented fallback label. */
export const DOCUMENTED_MAX_BURN_USDC = 10_000_000n * 1_000_000n

const MAINNET_CONTRACTS = {
  tokenMessenger: getAddress('0x28b5a0e9c621a5badaa536219b3a228c8168cf5d'),
  messageTransmitter: getAddress('0x81d40f21f12a8f0e3252bccb954d722d4c464b64'),
  tokenMinter: getAddress('0xfd78ee919681417d192449715b2594ab58f5d002'),
} as const

const TESTNET_CONTRACTS = {
  tokenMessenger: getAddress('0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa'),
  messageTransmitter: getAddress('0xe737e5cebeeba77efe34d4aa090756590b1ce275'),
  tokenMinter: getAddress('0xb43db544e2c27092c107639ad201b3defabcf192'),
} as const

const eth = { name: 'Ether', symbol: 'ETH', decimals: 18 } as const

type Draft = Omit<CctpNetwork, 'usdc' | 'tokenMessenger' | 'messageTransmitter' | 'tokenMinter' | 'environment'> & { usdc: string }

function mainnet(draft: Draft): CctpNetwork {
  return { ...draft, environment: 'mainnet', usdc: getAddress(draft.usdc.toLowerCase()), ...MAINNET_CONTRACTS }
}
function testnet(draft: Draft): CctpNetwork {
  return { ...draft, environment: 'testnet', usdc: getAddress(draft.usdc.toLowerCase()), ...TESTNET_CONTRACTS }
}

/**
 * Mainnets verified live against Circle's tables (chain id, code, domain, TokenMessenger links, USDC decimals).
 * Linea is intentionally left out: Circle documents 6 to 32 hours for its Standard Transfers.
 */
export const MAINNET_NETWORKS: readonly CctpNetwork[] = [
  mainnet({
    id: 'arc', name: 'Arc', chainId: 5042, domain: 26, usdc: '0x3600000000000000000000000000000000000000',
    rpcUrls: ['https://rpc.mainnet.arc.io', 'https://rpc.blockdaemon.mainnet.arc.io'], explorerUrl: 'https://explorer.arc.io',
    nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, fastTransferSource: false, forwardingDestination: true, standardTime: 'about 0.5 seconds', gasIsUsdc: true,
  }),
  mainnet({
    id: 'ethereum', name: 'Ethereum', chainId: 1, domain: 0, usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    rpcUrls: ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com'], explorerUrl: 'https://etherscan.io',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 20 seconds',
  }),
  mainnet({
    id: 'base', name: 'Base', chainId: 8453, domain: 6, usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    rpcUrls: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'], explorerUrl: 'https://basescan.org',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'arbitrum', name: 'Arbitrum', chainId: 42161, domain: 3, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    rpcUrls: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'], explorerUrl: 'https://arbiscan.io',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'optimism', name: 'OP Mainnet', chainId: 10, domain: 2, usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    rpcUrls: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'], explorerUrl: 'https://optimistic.etherscan.io',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'polygon', name: 'Polygon PoS', chainId: 137, domain: 7, usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    rpcUrls: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon-rpc.com'], explorerUrl: 'https://polygonscan.com',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 }, fastTransferSource: false, forwardingDestination: true, standardTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'avalanche', name: 'Avalanche', chainId: 43114, domain: 1, usdc: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
    rpcUrls: ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche-c-chain-rpc.publicnode.com'], explorerUrl: 'https://snowtrace.io',
    nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 }, fastTransferSource: false, forwardingDestination: true, standardTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'unichain', name: 'Unichain', chainId: 130, domain: 10, usdc: '0x078D782b760474a361dDA0AF3839290b0EF57AD6',
    rpcUrls: ['https://mainnet.unichain.org', 'https://unichain-rpc.publicnode.com'], explorerUrl: 'https://uniscan.xyz',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'worldchain', name: 'World Chain', chainId: 480, domain: 14, usdc: '0x79A02482A880bCe3F13E09da970dC34dB4cD24D1',
    rpcUrls: ['https://worldchain-mainnet.g.alchemy.com/public', 'https://480.rpc.thirdweb.com'], explorerUrl: 'https://worldscan.org',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: '15 to 19 minutes', fastTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'sonic', name: 'Sonic', chainId: 146, domain: 13, usdc: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894',
    rpcUrls: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'], explorerUrl: 'https://sonicscan.org',
    nativeCurrency: { name: 'Sonic', symbol: 'S', decimals: 18 }, fastTransferSource: false, forwardingDestination: true, standardTime: 'about 8 seconds',
  }),
  mainnet({
    id: 'ink', name: 'Ink', chainId: 57073, domain: 21, usdc: '0x2D270e6886d130D724215A266106e6832161EAEd',
    rpcUrls: ['https://rpc-gel.inkonchain.com', 'https://ink.drpc.org'], explorerUrl: 'https://explorer.inkonchain.com',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: 'about 30 minutes', fastTime: 'about 8 seconds',
  }),
]

/** Testnets. Used only by the verification and end-to-end test scripts, never offered in the app. */
export const TESTNET_NETWORKS: readonly CctpNetwork[] = [
  testnet({
    id: 'arc-testnet', name: 'Arc Testnet', chainId: 5042002, domain: 26, usdc: '0x3600000000000000000000000000000000000000',
    rpcUrls: ['https://rpc.testnet.arc.io'], explorerUrl: 'https://explorer.testnet.arc.io',
    nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, fastTransferSource: false, forwardingDestination: true, standardTime: 'about 0.5 seconds', gasIsUsdc: true,
  }),
  testnet({
    id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, domain: 6, usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    rpcUrls: ['https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com'], explorerUrl: 'https://sepolia.basescan.org',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: 'about 20 seconds (testnet)', fastTime: 'about 8 seconds',
  }),
  testnet({
    id: 'ethereum-sepolia', name: 'Ethereum Sepolia', chainId: 11155111, domain: 0, usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    rpcUrls: ['https://ethereum-sepolia-rpc.publicnode.com'], explorerUrl: 'https://sepolia.etherscan.io',
    nativeCurrency: eth, fastTransferSource: true, forwardingDestination: true, standardTime: 'about 20 seconds (testnet)', fastTime: 'about 20 seconds',
  }),
]

export function networksFor(environment: CctpEnvironment): readonly CctpNetwork[] {
  return environment === 'mainnet' ? MAINNET_NETWORKS : TESTNET_NETWORKS
}

export function findNetwork(environment: CctpEnvironment, id: string): CctpNetwork | undefined {
  return networksFor(environment).find((network) => network.id === id)
}

export function explorerTxUrl(network: CctpNetwork, hash: string): string {
  return `${network.explorerUrl}/tx/${hash}`
}
export function explorerAddressUrl(network: CctpNetwork, address: string): string {
  return `${network.explorerUrl}/address/${address}`
}
