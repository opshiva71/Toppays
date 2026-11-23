/** Browser wiring for Gateway: the saved-records store and a signer backed by the connected wallet. */

import { createWalletClient, custom, type Address, type EIP1193Provider } from 'viem'
import type { Connector } from 'wagmi'
import { browserStorage } from '../cctp/cctpTransactionTracker'
import { createBrowserSigner } from '../cctp/bridgeRuntime'
import type { GatewaySigner } from './gatewayService'
import { GatewayStore } from './gatewayTracker'

export const gatewayStore = new GatewayStore(browserStorage())

export function createGatewaySigner(connector: Connector, address: Address): GatewaySigner {
  const transactions = createBrowserSigner(connector, address)
  return {
    address,
    walletFor: (network) => transactions.walletFor(network),
    async signTypedData(typed) {
      const provider = (await connector.getProvider()) as EIP1193Provider
      const wallet = createWalletClient({ account: address, transport: custom(provider) })
      return wallet.signTypedData({ account: address, domain: typed.domain, types: typed.types, primaryType: typed.primaryType, message: typed.message })
    },
  }
}
