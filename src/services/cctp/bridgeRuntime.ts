/**
 * Browser wiring for the CCTP bridge: the shared transfer tracker (localStorage), a signer backed by the
 * connected wallet (switching it to the right network for each step), and a source-fee estimate.
 */

import { createWalletClient, custom, erc20Abi, numberToHex, type Address, type EIP1193Provider, type PublicClient, type WalletClient } from 'viem'
import type { Connector } from 'wagmi'
import { getFees } from '../send'
import type { CctpNetwork } from './cctpConfig'
import { FORWARDING_HOOK_DATA, TOKEN_MESSENGER_V2_ABI, addressToBytes32, getPublicClient, viemChainFor } from './cctpContractService'
import type { BridgeSigner } from './cctpBridgeService'
import { TransferTracker, browserStorage } from './cctpTransactionTracker'

/** One tracker for the whole app, backed by localStorage. */
export const bridgeTracker = new TransferTracker(browserStorage())

async function switchWalletTo(provider: EIP1193Provider, network: CctpNetwork): Promise<void> {
  const chainId = numberToHex(network.chainId)
  const current = await provider.request({ method: 'eth_chainId' })
  if (typeof current === 'string' && current.toLowerCase() === chainId.toLowerCase()) return
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  } catch (error) {
    const code = (error as { code?: number } | null)?.code
    // 4902: the wallet does not know this chain yet. Offer to add it with the network's own details.
    if (code === 4902 || code === -32603) {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId,
            chainName: network.name,
            nativeCurrency: network.nativeCurrency,
            rpcUrls: [...network.rpcUrls],
            blockExplorerUrls: [network.explorerUrl],
          },
        ],
      })
    } else {
      throw error
    }
  }
  const after = await provider.request({ method: 'eth_chainId' })
  if (typeof after !== 'string' || after.toLowerCase() !== chainId.toLowerCase()) {
    throw new Error(`Your wallet did not switch to ${network.name}. Switch networks in your wallet and try again.`)
  }
}

/** A signer that uses the connected wallet and moves it to the right network before each step. */
export function createBrowserSigner(connector: Connector, address: Address): BridgeSigner {
  return {
    address,
    async walletFor(network: CctpNetwork): Promise<WalletClient> {
      const provider = (await connector.getProvider()) as EIP1193Provider
      await switchWalletTo(provider, network)
      return createWalletClient({ account: address, chain: viemChainFor(network), transport: custom(provider) })
    },
  }
}

export interface FeeEstimate {
  /** Estimated source-chain fee in the chain's native token, 18-decimal units. */
  nativeWei: bigint
  symbol: string
  /** True when part of the figure is a typical value instead of a simulation (for example the burn before an approval exists). */
  approximate: boolean
}

// Typical gas when a call cannot be simulated yet (the burn needs the approval first). Labelled as an estimate in the UI.
const TYPICAL_APPROVE_GAS = 60_000n
const TYPICAL_BURN_GAS = 220_000n
export const TYPICAL_MINT_GAS = 260_000n

async function gasPrice(network: CctpNetwork, client: PublicClient): Promise<bigint> {
  if (network.environment === 'mainnet' && network.id === 'arc') return (await getFees()).maxFeePerGas
  try {
    return (await client.estimateFeesPerGas()).maxFeePerGas
  } catch {
    return client.getGasPrice()
  }
}

/** Estimates what the source chain will charge for the approval (if needed) and the burn. Never signs. */
export async function estimateSourceFee(params: { source: CctpNetwork; destination: CctpNetwork; owner: Address; recipient: Address; amount: bigint; approvalNeeded: boolean; maxFee: bigint; minFinalityThreshold: number; forward?: boolean }): Promise<FeeEstimate> {
  const { source, owner, amount } = params
  const client = getPublicClient(source)
  const price = await gasPrice(source, client)
  let approximate = false
  let units = 0n
  if (params.approvalNeeded) {
    units += await client
      .estimateContractGas({ account: owner, address: source.usdc, abi: erc20Abi, functionName: 'approve', args: [source.tokenMessenger, amount] })
      .catch(() => {
        approximate = true
        return TYPICAL_APPROVE_GAS
      })
    approximate = true // the burn below cannot be simulated until the approval exists
    units += TYPICAL_BURN_GAS
  } else {
    const common = [amount, params.destination.domain, addressToBytes32(params.recipient), source.usdc, addressToBytes32('0x0000000000000000000000000000000000000000'), params.maxFee, params.minFinalityThreshold] as const
    const estimate = params.forward
      ? client.estimateContractGas({ account: owner, address: source.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'depositForBurnWithHook', args: [...common, FORWARDING_HOOK_DATA] })
      : client.estimateContractGas({ account: owner, address: source.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'depositForBurn', args: common })
    units += await estimate.catch(() => {
      approximate = true
      return TYPICAL_BURN_GAS
    })
  }
  return { nativeWei: (units * 125n * price) / 100n, symbol: source.nativeCurrency.symbol, approximate }
}

export async function readNativeBalance(network: CctpNetwork, owner: Address): Promise<bigint> {
  return getPublicClient(network).getBalance({ address: owner })
}

/** A rough destination mint fee (labelled as an estimate), so the user knows to keep some gas there. */
export async function estimateMintFee(destination: CctpNetwork): Promise<FeeEstimate> {
  const client = getPublicClient(destination)
  const price = await gasPrice(destination, client)
  return { nativeWei: (TYPICAL_MINT_GAS * 125n * price) / 100n, symbol: destination.nativeCurrency.symbol, approximate: true }
}

