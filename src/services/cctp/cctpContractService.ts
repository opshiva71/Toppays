/**
 * Contract-level helpers for Circle CCTP V2: ABIs, public clients, onchain reads, calldata, and exact
 * decoding of the CCTP message from real transaction receipts. No signing happens here.
 */

import {
  createPublicClient, decodeEventLog, defineChain, erc20Abi, getAddress, hexToBigInt, hexToNumber, keccak256, pad, parseAbi, size, slice,
  type Address, type Chain, type Hex, type PublicClient, type TransactionReceipt,
} from 'viem'
import { arcMainnet } from '../../../config/network'
import { createFailoverTransport, publicClient as arcPublicClient } from '../rpc'
import type { CctpNetwork } from './cctpConfig'

/* ---------------------------------- ABIs ---------------------------------- */

export const TOKEN_MESSENGER_V2_ABI = parseAbi([
  'function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)',
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
  'function localMessageTransmitter() view returns (address)',
  'function localMinter() view returns (address)',
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
  'event MintAndWithdraw(address indexed mintRecipient, uint256 amount, address indexed mintToken, uint256 feeCollected)',
])

/**
 * Circle Forwarding Service hook data: the reserved magic bytes `cctp-forward`, hook version 0 and no extra data
 * (https://developers.circle.com/cctp/concepts/forwarding-service). With this hook Circle signs the attestation and
 * submits the mint on the destination chain, so the user needs no gas there.
 */
export const FORWARDING_HOOK_DATA = '0x636374702d666f72776172640000000000000000000000000000000000000000' as Hex

export const MESSAGE_TRANSMITTER_V2_ABI = parseAbi([
  'function receiveMessage(bytes message, bytes attestation) returns (bool success)',
  'function usedNonces(bytes32 nonce) view returns (uint256)',
  'function localDomain() view returns (uint32)',
  'event MessageSent(bytes message)',
  'event MessageReceived(address indexed caller, uint32 sourceDomain, bytes32 indexed nonce, bytes32 sender, uint32 indexed finalityThresholdExecuted, bytes messageBody)',
])

export const TOKEN_MINTER_V2_ABI = parseAbi(['function burnLimitsPerMessage(address token) view returns (uint256)'])

export const USDC_DECIMALS = 6

/* --------------------------------- clients -------------------------------- */

export function viemChainFor(network: CctpNetwork): Chain {
  if (network.environment === 'mainnet' && network.chainId === arcMainnet.id) return arcMainnet
  return defineChain({
    id: network.chainId,
    name: network.name,
    nativeCurrency: network.nativeCurrency,
    rpcUrls: { default: { http: [...network.rpcUrls] } },
    blockExplorers: { default: { name: `${network.name} Explorer`, url: network.explorerUrl } },
  })
}

const clientCache = new Map<string, PublicClient>()

/** Read-only client for a network: failover across its RPC list, bounded retries and timeouts. Arc mainnet reuses the app's throttled client. */
export function getPublicClient(network: CctpNetwork): PublicClient {
  const key = `${network.environment}:${network.id}`
  const cached = clientCache.get(key)
  if (cached) return cached
  const client: PublicClient =
    network.environment === 'mainnet' && network.id === 'arc'
      ? arcPublicClient
      : (createPublicClient({
          chain: viemChainFor(network),
          // Same failover rules as Arc: one endpoint alone is never trusted for "not found", and a node on another chain is never used.
          transport: createFailoverTransport(network.rpcUrls, network.chainId),
        }))
  clientCache.set(key, client)
  return client
}

/* ----------------------------- address encoding ---------------------------- */

/** An EVM address as the left-padded bytes32 CCTP uses for recipients and callers. */
export function addressToBytes32(address: Address): Hex {
  return pad(getAddress(address), { size: 32 })
}

/** Reads a bytes32 back to an address. Returns null when the top 12 bytes are not zero (not an EVM address). */
export function bytes32ToAddress(value: Hex): Address | null {
  if (size(value) !== 32) return null
  if (slice(value, 0, 12) !== '0x000000000000000000000000') return null
  return getAddress(slice(value, 12, 32))
}

/* ------------------------------ onchain reads ------------------------------ */

export async function readUsdcBalance(client: PublicClient, network: CctpNetwork, owner: Address): Promise<bigint> {
  return client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })
}

export async function readUsdcAllowance(client: PublicClient, network: CctpNetwork, owner: Address): Promise<bigint> {
  return client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, network.tokenMessenger] })
}

export async function readBurnLimit(client: PublicClient, network: CctpNetwork): Promise<bigint> {
  return client.readContract({ address: network.tokenMinter, abi: TOKEN_MINTER_V2_ABI, functionName: 'burnLimitsPerMessage', args: [network.usdc] })
}

/** True once the message transmitter has executed the message with this nonce (duplicate-execution guard). */
export async function readNonceUsed(client: PublicClient, network: CctpNetwork, nonce: Hex): Promise<boolean> {
  const used = await client.readContract({ address: network.messageTransmitter, abi: MESSAGE_TRANSMITTER_V2_ABI, functionName: 'usedNonces', args: [nonce] })
  return used !== 0n
}

/* ---------------------------- CCTP message codec --------------------------- */

export interface DecodedBurnMessage {
  version: number
  sourceDomain: number
  destinationDomain: number
  /** Zero in the message emitted onchain; filled in by Circle's attested copy. */
  nonce: Hex
  sender: Hex
  recipient: Hex
  destinationCaller: Hex
  minFinalityThreshold: number
  finalityThresholdExecuted: number
  body: {
    version: number
    burnToken: Hex
    mintRecipient: Hex
    amount: bigint
    messageSender: Hex
    maxFee: bigint
    feeExecuted: bigint
    expirationBlock: bigint
    hookData: Hex
  }
}

const HEADER_BYTES = 148
const BODY_FIXED_BYTES = 228

/** Decodes a CCTP V2 message carrying a USDC burn. Throws if the bytes are not exactly that shape. */
export function decodeBurnMessage(message: Hex): DecodedBurnMessage {
  const total = size(message)
  if (total < HEADER_BYTES + BODY_FIXED_BYTES) throw new Error('The CCTP message is too short to be a burn message.')
  const bodyOffset = HEADER_BYTES
  const num = (offset: number, length: number) => hexToNumber(slice(message, offset, offset + length))
  const big = (offset: number) => hexToBigInt(slice(message, offset, offset + 32))
  return {
    version: num(0, 4),
    sourceDomain: num(4, 4),
    destinationDomain: num(8, 4),
    nonce: slice(message, 12, 44),
    sender: slice(message, 44, 76),
    recipient: slice(message, 76, 108),
    destinationCaller: slice(message, 108, 140),
    minFinalityThreshold: num(140, 4),
    finalityThresholdExecuted: num(144, 4),
    body: {
      version: num(bodyOffset, 4),
      burnToken: slice(message, bodyOffset + 4, bodyOffset + 36),
      mintRecipient: slice(message, bodyOffset + 36, bodyOffset + 68),
      amount: big(bodyOffset + 68),
      messageSender: slice(message, bodyOffset + 100, bodyOffset + 132),
      maxFee: big(bodyOffset + 132),
      feeExecuted: big(bodyOffset + 164),
      expirationBlock: big(bodyOffset + 196),
      hookData: total > bodyOffset + BODY_FIXED_BYTES ? slice(message, bodyOffset + BODY_FIXED_BYTES, total) : '0x',
    },
  }
}

export function messageHash(message: Hex): Hex {
  return keccak256(message)
}

export interface ExpectedBurn {
  sourceNetwork: CctpNetwork
  destinationNetwork: CctpNetwork
  amount: bigint
  mintRecipient: Address
  /** The depositor: the wallet that sent the burn. */
  depositor: Address
  minFinalityThreshold?: number
  /**
   * The hook data the burn must carry: '0x' for a plain transfer, FORWARDING_HOOK_DATA for the Forwarding Service.
   * When given, the message must carry exactly this, and nobody may be restricted as the only allowed minter.
   */
  hookData?: Hex
}

/**
 * Checks that a message really is the burn that was asked for: right domains, right token, amount,
 * recipient and sender contract. Throws a plain-language error on any mismatch.
 */
export function assertBurnMessage(message: Hex, expected: ExpectedBurn): DecodedBurnMessage {
  const decoded = decodeBurnMessage(message)
  const { sourceNetwork: src, destinationNetwork: dst } = expected
  const fail = (what: string): never => {
    throw new Error(`The CCTP message does not match your transfer (${what}). It was rejected for safety.`)
  }
  if (decoded.version !== 1) fail('message version')
  if (decoded.body.version !== 1) fail('burn message version')
  if (decoded.sourceDomain !== src.domain) fail('source network')
  if (decoded.destinationDomain !== dst.domain) fail('destination network')
  if (decoded.sender.toLowerCase() !== addressToBytes32(src.tokenMessenger).toLowerCase()) fail('sending contract')
  if (decoded.recipient.toLowerCase() !== addressToBytes32(dst.tokenMessenger).toLowerCase()) fail('receiving contract')
  if (decoded.body.burnToken.toLowerCase() !== addressToBytes32(src.usdc).toLowerCase()) fail('token')
  if (decoded.body.mintRecipient.toLowerCase() !== addressToBytes32(expected.mintRecipient).toLowerCase()) fail('recipient')
  if (decoded.body.messageSender.toLowerCase() !== addressToBytes32(expected.depositor).toLowerCase()) fail('sender')
  if (decoded.body.amount !== expected.amount) fail('amount')
  if (expected.minFinalityThreshold !== undefined && decoded.minFinalityThreshold !== expected.minFinalityThreshold) fail('finality setting')
  if (expected.hookData !== undefined) {
    if (decoded.body.hookData.toLowerCase() !== expected.hookData.toLowerCase()) fail('hook data')
    if (BigInt(decoded.destinationCaller) !== 0n) fail('destination caller')
  }
  return decoded
}

/**
 * The attested copy of a message differs from the one emitted onchain only in the fields Circle fills in
 * (nonce, finality executed, fee executed, expiration). Every other byte must be identical.
 */
export function assertSameBurn(sourceMessage: Hex, attestedMessage: Hex): void {
  const a = decodeBurnMessage(sourceMessage)
  const b = decodeBurnMessage(attestedMessage)
  const same = (x: Hex, y: Hex) => x.toLowerCase() === y.toLowerCase()
  const ok =
    a.version === b.version && a.sourceDomain === b.sourceDomain && a.destinationDomain === b.destinationDomain &&
    same(a.sender, b.sender) && same(a.recipient, b.recipient) && same(a.destinationCaller, b.destinationCaller) &&
    a.minFinalityThreshold === b.minFinalityThreshold && a.body.version === b.body.version && same(a.body.burnToken, b.body.burnToken) &&
    same(a.body.mintRecipient, b.body.mintRecipient) && a.body.amount === b.body.amount && same(a.body.messageSender, b.body.messageSender) &&
    a.body.maxFee === b.body.maxFee && same(a.body.hookData, b.body.hookData)
  if (!ok) throw new Error('Circle returned a message that differs from the burn in your transaction. It was rejected for safety.')
}

/* ------------------------------ receipt decoding --------------------------- */

export interface BurnFromReceipt {
  message: Hex
  /** keccak256 of the message as emitted onchain (nonce not yet assigned). */
  sourceMessageHash: Hex
  depositor: Address
  amount: bigint
  mintRecipient: Hex
  destinationDomain: number
  burnToken: Address
  maxFee: bigint
  minFinalityThreshold: number
}

/**
 * Extracts the CCTP message from a confirmed source transaction: the official MessageTransmitterV2 must have
 * emitted `MessageSent` and the official TokenMessengerV2 `DepositForBurn`, and the two must describe the same burn.
 */
export function extractBurnFromReceipt(receipt: TransactionReceipt, source: CctpNetwork): BurnFromReceipt {
  if (receipt.status !== 'success') throw new Error('The source transaction did not succeed, so there is no CCTP message.')
  const transmitter = source.messageTransmitter.toLowerCase()
  const messenger = source.tokenMessenger.toLowerCase()

  const messages: Hex[] = []
  const deposits: Array<{ burnToken: Address; amount: bigint; depositor: Address; mintRecipient: Hex; destinationDomain: number; maxFee: bigint; minFinalityThreshold: number }> = []
  for (const log of receipt.logs) {
    const emitter = log.address.toLowerCase()
    try {
      if (emitter === transmitter) {
        const event = decodeEventLog({ abi: MESSAGE_TRANSMITTER_V2_ABI, data: log.data, topics: log.topics })
        if (event.eventName === 'MessageSent') messages.push(event.args.message)
      } else if (emitter === messenger) {
        const event = decodeEventLog({ abi: TOKEN_MESSENGER_V2_ABI, data: log.data, topics: log.topics })
        if (event.eventName === 'DepositForBurn') deposits.push(event.args)
      }
    } catch {
      // A log from the official contract that is not one of these events: ignore.
    }
  }
  if (messages.length === 0 || deposits.length === 0) {
    throw new Error('This transaction did not emit the official CCTP burn events, so it is not a CCTP USDC transfer from this network.')
  }

  for (const message of messages) {
    let decoded: DecodedBurnMessage
    try {
      decoded = decodeBurnMessage(message)
    } catch {
      continue
    }
    const deposit = deposits.find(
      (candidate) =>
        candidate.amount === decoded.body.amount &&
        candidate.destinationDomain === decoded.destinationDomain &&
        candidate.mintRecipient.toLowerCase() === decoded.body.mintRecipient.toLowerCase() &&
        addressToBytes32(candidate.burnToken).toLowerCase() === decoded.body.burnToken.toLowerCase(),
    )
    if (!deposit) continue
    return {
      message,
      sourceMessageHash: messageHash(message),
      depositor: getAddress(deposit.depositor),
      amount: deposit.amount,
      mintRecipient: deposit.mintRecipient,
      destinationDomain: deposit.destinationDomain,
      burnToken: getAddress(deposit.burnToken),
      maxFee: deposit.maxFee,
      minFinalityThreshold: deposit.minFinalityThreshold,
    }
  }
  throw new Error('The CCTP message in this transaction does not match its burn event. It was rejected for safety.')
}

export interface MintFromReceipt {
  mintRecipient: Address
  /** Amount minted to the recipient (after any fast-transfer fee). */
  amount: bigint
  feeCollected: bigint
  token: Address
  caller: Address | null
  nonce: Hex | null
}

/** Extracts the mint from a confirmed destination receipt: official TokenMessengerV2 `MintAndWithdraw` and MessageTransmitterV2 `MessageReceived`. */
export function extractMintFromReceipt(receipt: TransactionReceipt, destination: CctpNetwork): MintFromReceipt {
  if (receipt.status !== 'success') throw new Error('The destination transaction did not succeed.')
  const messenger = destination.tokenMessenger.toLowerCase()
  const transmitter = destination.messageTransmitter.toLowerCase()
  let mint: MintFromReceipt | null = null
  let received: { caller: Address; nonce: Hex } | null = null
  for (const log of receipt.logs) {
    const emitter = log.address.toLowerCase()
    try {
      if (emitter === messenger) {
        const event = decodeEventLog({ abi: TOKEN_MESSENGER_V2_ABI, data: log.data, topics: log.topics })
        if (event.eventName === 'MintAndWithdraw') {
          mint = { mintRecipient: getAddress(event.args.mintRecipient), amount: event.args.amount, feeCollected: event.args.feeCollected, token: getAddress(event.args.mintToken), caller: null, nonce: null }
        }
      } else if (emitter === transmitter) {
        const event = decodeEventLog({ abi: MESSAGE_TRANSMITTER_V2_ABI, data: log.data, topics: log.topics })
        if (event.eventName === 'MessageReceived') received = { caller: getAddress(event.args.caller), nonce: event.args.nonce }
      }
    } catch {
      // not an event we track
    }
  }
  if (!mint) throw new Error('The destination transaction did not emit the official mint event.')
  if (mint.token.toLowerCase() !== destination.usdc.toLowerCase()) throw new Error('The destination mint was not for the official USDC token.')
  return { ...mint, caller: received?.caller ?? null, nonce: received?.nonce ?? null }
}


