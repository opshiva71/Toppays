/**
 * The pure parts of Circle Gateway: contract ABIs, the EIP-712 burn intent the user signs, the TransferSpec hash,
 * and the decoder for the attestation Circle returns. Field names, types and order follow Circle's documentation
 * and the evm-gateway-contracts sources exactly; changing any of them produces signatures Circle rejects.
 */

import {
  concat,
  decodeEventLog,
  getAddress,
  hexToBigInt,
  hexToNumber,
  isHex,
  keccak256,
  pad,
  parseAbi,
  parseAbiItem,
  parseUnits,
  size,
  slice,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { USDC_DECIMALS, type GatewayNetwork } from './gatewayConfig'

/* --------------------------------- ABIs --------------------------------- */

export const GATEWAY_WALLET_ABI = parseAbi([
  'function deposit(address token, uint256 value)',
  'function availableBalance(address token, address depositor) view returns (uint256)',
  'function totalBalance(address token, address depositor) view returns (uint256)',
  'function withdrawingBalance(address token, address depositor) view returns (uint256)',
  'function withdrawalDelay() view returns (uint256)',
  'function domain() view returns (uint32)',
  'function isTokenSupported(address token) view returns (bool)',
  'function isDenylisted(address addr) view returns (bool)',
])
export const GATEWAY_MINTER_ABI = parseAbi([
  'function gatewayMint(bytes attestationPayload, bytes signature)',
  'function domain() view returns (uint32)',
  'function isTokenSupported(address token) view returns (bool)',
  'function isTransferSpecHashUsed(bytes32 transferSpecHash) view returns (bool)',
])
export const DEPOSITED_EVENT = parseAbiItem('event Deposited(address indexed token, address indexed depositor, address indexed sender, uint256 value)')
export const ATTESTATION_USED_EVENT = parseAbiItem(
  'event AttestationUsed(address indexed token, address indexed recipient, bytes32 indexed transferSpecHash, uint32 sourceDomain, bytes32 sourceDepositor, bytes32 sourceSigner, uint256 value)',
)

/* ------------------------------ burn intents ------------------------------ */

export interface TransferSpec {
  version: 1
  sourceDomain: number
  destinationDomain: number
  sourceContract: Address
  destinationContract: Address
  sourceToken: Address
  destinationToken: Address
  sourceDepositor: Address
  destinationRecipient: Address
  sourceSigner: Address
  destinationCaller: Address
  value: bigint
  salt: Hex
  hookData: Hex
}

export interface BurnIntent {
  maxBlockHeight: bigint
  maxFee: bigint
  spec: TransferSpec
}

export const toBytes32 = (address: Address): Hex => pad(address.toLowerCase() as Hex, { size: 32 })

/** A fresh random salt. Identical transfers need different salts, or their spec hashes would collide. */
export function randomSalt(random: (length: number) => Uint8Array = (length) => crypto.getRandomValues(new Uint8Array(length))): Hex {
  return toHex(random(32))
}

/** Builds a USDC transfer spec for one source chain. Never hands the recipient or destination caller to anyone else. */
export function buildSpec(params: { source: GatewayNetwork; destination: GatewayNetwork; depositor: Address; recipient: Address; value: bigint; salt: Hex }): TransferSpec {
  return {
    version: 1,
    sourceDomain: params.source.domain,
    destinationDomain: params.destination.domain,
    sourceContract: params.source.wallet,
    destinationContract: params.destination.minter,
    sourceToken: params.source.usdc,
    destinationToken: params.destination.usdc,
    sourceDepositor: params.depositor,
    destinationRecipient: params.recipient,
    sourceSigner: params.depositor,
    destinationCaller: zeroAddress,
    value: params.value,
    salt: params.salt,
    hookData: '0x',
  }
}

/** Exactly Circle's EIP-712 definition (developers.circle.com/gateway/howtos/transfer-unified-usdc-balance). */
export const BURN_INTENT_TYPES = {
  EIP712Domain: [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
  ],
  TransferSpec: [
    { name: 'version', type: 'uint32' },
    { name: 'sourceDomain', type: 'uint32' },
    { name: 'destinationDomain', type: 'uint32' },
    { name: 'sourceContract', type: 'bytes32' },
    { name: 'destinationContract', type: 'bytes32' },
    { name: 'sourceToken', type: 'bytes32' },
    { name: 'destinationToken', type: 'bytes32' },
    { name: 'sourceDepositor', type: 'bytes32' },
    { name: 'destinationRecipient', type: 'bytes32' },
    { name: 'sourceSigner', type: 'bytes32' },
    { name: 'destinationCaller', type: 'bytes32' },
    { name: 'value', type: 'uint256' },
    { name: 'salt', type: 'bytes32' },
    { name: 'hookData', type: 'bytes' },
  ],
  BurnIntent: [
    { name: 'maxBlockHeight', type: 'uint256' },
    { name: 'maxFee', type: 'uint256' },
    { name: 'spec', type: 'TransferSpec' },
  ],
} as const

export const BURN_INTENT_DOMAIN = { name: 'GatewayWallet', version: '1' } as const

/** The message the wallet signs: addresses padded to 32 bytes, as the typed data requires. */
export function burnIntentMessage(intent: BurnIntent) {
  const { spec } = intent
  return {
    maxBlockHeight: intent.maxBlockHeight,
    maxFee: intent.maxFee,
    spec: {
      version: spec.version,
      sourceDomain: spec.sourceDomain,
      destinationDomain: spec.destinationDomain,
      sourceContract: toBytes32(spec.sourceContract),
      destinationContract: toBytes32(spec.destinationContract),
      sourceToken: toBytes32(spec.sourceToken),
      destinationToken: toBytes32(spec.destinationToken),
      sourceDepositor: toBytes32(spec.sourceDepositor),
      destinationRecipient: toBytes32(spec.destinationRecipient),
      sourceSigner: toBytes32(spec.sourceSigner),
      destinationCaller: toBytes32(spec.destinationCaller),
      value: spec.value,
      salt: spec.salt,
      hookData: spec.hookData,
    },
  }
}

export function burnIntentTypedData(intent: BurnIntent) {
  return { domain: BURN_INTENT_DOMAIN, types: BURN_INTENT_TYPES, primaryType: 'BurnIntent' as const, message: burnIntentMessage(intent) }
}

/** The JSON body Circle's /v1/transfer expects for one signed intent (bigints as decimal strings). */
export function signedIntentJson(intent: BurnIntent, signature: Hex) {
  const message = burnIntentMessage(intent)
  return {
    burnIntent: {
      maxBlockHeight: message.maxBlockHeight.toString(),
      maxFee: message.maxFee.toString(),
      spec: { ...message.spec, value: message.spec.value.toString() },
    },
    signature,
  }
}

/* ---------------------- TransferSpec encoding and hash ---------------------- */

const TRANSFER_SPEC_MAGIC = '0xca85def7' as Hex
const ATTESTATION_MAGIC = '0xff6fb334' as Hex
const ATTESTATION_SET_MAGIC = '0x1e12db71' as Hex
const u32 = (value: number): Hex => pad(toHex(value), { size: 4 })
const u256 = (value: bigint): Hex => pad(toHex(value), { size: 32 })

/** Circle's byte encoding of a TransferSpec (evm-gateway-contracts/src/lib/TransferSpec.sol). */
export function encodeTransferSpec(spec: TransferSpec): Hex {
  const hookLength = size(spec.hookData)
  return concat([
    TRANSFER_SPEC_MAGIC,
    u32(spec.version),
    u32(spec.sourceDomain),
    u32(spec.destinationDomain),
    toBytes32(spec.sourceContract),
    toBytes32(spec.destinationContract),
    toBytes32(spec.sourceToken),
    toBytes32(spec.destinationToken),
    toBytes32(spec.sourceDepositor),
    toBytes32(spec.destinationRecipient),
    toBytes32(spec.sourceSigner),
    toBytes32(spec.destinationCaller),
    u256(spec.value),
    spec.salt,
    u32(hookLength),
    spec.hookData,
  ])
}

/** The cross-chain identifier: the same hash appears on the burn (source) and the mint (destination). */
export const transferSpecHash = (spec: TransferSpec): Hex => keccak256(encodeTransferSpec(spec))

/** Decodes an encoded TransferSpec back to its fields. Throws on anything malformed. */
export function decodeTransferSpec(encoded: Hex): TransferSpec {
  if (size(encoded) < 340) throw new Error('The attestation contains a transfer spec that is too short.')
  if (slice(encoded, 0, 4).toLowerCase() !== TRANSFER_SPEC_MAGIC) throw new Error('The attestation does not contain a Gateway transfer spec.')
  const word = (offset: number): Hex => slice(encoded, offset, offset + 32)
  const address = (offset: number): Address => {
    const value = word(offset)
    if (slice(value, 0, 12) !== '0x000000000000000000000000') throw new Error('The attestation contains an address that is not 20 bytes.')
    return getAddress(slice(value, 12, 32))
  }
  const hookLength = hexToNumber(slice(encoded, 336, 340))
  if (size(encoded) !== 340 + hookLength) throw new Error('The attestation transfer spec has an unexpected length.')
  return {
    version: hexToNumber(slice(encoded, 4, 8)) as 1,
    sourceDomain: hexToNumber(slice(encoded, 8, 12)),
    destinationDomain: hexToNumber(slice(encoded, 12, 16)),
    sourceContract: address(16),
    destinationContract: address(48),
    sourceToken: address(80),
    destinationToken: address(112),
    sourceDepositor: address(144),
    destinationRecipient: address(176),
    sourceSigner: address(208),
    destinationCaller: address(240),
    value: hexToBigInt(word(272)),
    salt: word(304),
    hookData: hookLength === 0 ? '0x' : slice(encoded, 340, 340 + hookLength),
  }
}

export interface DecodedAttestation {
  maxBlockHeight: bigint
  spec: TransferSpec
}

/** Decodes the attestation payload from Circle: a single attestation or a set of them. */
export function decodeAttestationPayload(payload: Hex): DecodedAttestation[] {
  if (!isHex(payload) || size(payload) < 8) throw new Error('The attestation is empty or malformed.')
  const magic = slice(payload, 0, 4).toLowerCase()
  const readOne = (start: number): { attestation: DecodedAttestation; end: number } => {
    if (slice(payload, start, start + 4).toLowerCase() !== ATTESTATION_MAGIC) throw new Error('The attestation has an unexpected format.')
    const maxBlockHeight = hexToBigInt(slice(payload, start + 4, start + 36))
    const specLength = hexToNumber(slice(payload, start + 36, start + 40))
    const end = start + 40 + specLength
    if (end > size(payload)) throw new Error('The attestation is truncated.')
    return { attestation: { maxBlockHeight, spec: decodeTransferSpec(slice(payload, start + 40, end)) }, end }
  }
  if (magic === ATTESTATION_MAGIC) {
    const { attestation, end } = readOne(0)
    if (end !== size(payload)) throw new Error('The attestation has trailing bytes.')
    return [attestation]
  }
  if (magic !== ATTESTATION_SET_MAGIC) throw new Error('The attestation has an unexpected format.')
  const count = hexToNumber(slice(payload, 4, 8))
  if (count < 1 || count > 16) throw new Error('The attestation set has an unexpected size.')
  const list: DecodedAttestation[] = []
  let cursor = 8
  for (let index = 0; index < count; index += 1) {
    const { attestation, end } = readOne(cursor)
    list.push(attestation)
    cursor = end
  }
  if (cursor !== size(payload)) throw new Error('The attestation set has trailing bytes.')
  return list
}

/**
 * Before anything is minted, the attestation Circle returned must contain exactly the transfers the user signed:
 * the same hashes, recipient, token, destination and value. Anything else is refused.
 */
export function assertAttestationMatches(payload: Hex, expected: readonly TransferSpec[], destination: GatewayNetwork): DecodedAttestation[] {
  const decoded = decodeAttestationPayload(payload)
  if (decoded.length !== expected.length) throw new Error(`Circle's attestation covers ${decoded.length} transfer(s) but you signed ${expected.length}. Nothing was minted.`)
  const wanted = new Map(expected.map((spec) => [transferSpecHash(spec), spec]))
  const seen = new Set<Hex>()
  for (const { spec } of decoded) {
    const hash = transferSpecHash(spec)
    const match = wanted.get(hash)
    if (!match || seen.has(hash)) throw new Error("Circle's attestation does not match what you signed. Nothing was minted.")
    seen.add(hash)
    if (spec.destinationDomain !== destination.domain || spec.destinationContract.toLowerCase() !== destination.minter.toLowerCase() || spec.destinationToken.toLowerCase() !== destination.usdc.toLowerCase() || spec.destinationRecipient.toLowerCase() !== match.destinationRecipient.toLowerCase() || spec.value !== match.value) {
      throw new Error("Circle's attestation does not match the destination you chose. Nothing was minted.")
    }
  }
  return decoded
}

/* ------------------------------ receipt checks ------------------------------ */

export interface DepositFromReceipt {
  token: Address
  depositor: Address
  sender: Address
  value: bigint
}

/** The deposit actually recorded by the Gateway Wallet contract in a receipt. Throws if there is none that matches. */
export function extractDeposit(receipt: TransactionReceipt, network: GatewayNetwork, expected: { depositor: Address; value: bigint }): DepositFromReceipt {
  if (receipt.status !== 'success') throw new Error('The deposit transaction reverted onchain. No USDC was deposited.')
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== network.wallet.toLowerCase()) continue
    try {
      const event = decodeEventLog({ abi: [DEPOSITED_EVENT], data: log.data, topics: log.topics })
      const args = event.args
      if (args.token.toLowerCase() === network.usdc.toLowerCase() && args.depositor.toLowerCase() === expected.depositor.toLowerCase() && args.value === expected.value) {
        return { token: args.token, depositor: args.depositor, sender: args.sender, value: args.value }
      }
    } catch {
      /* not a Deposited event */
    }
  }
  throw new Error('The receipt has no matching Deposited event from the Gateway Wallet contract. Nothing is credited for it.')
}

export interface MintFromReceipt {
  hashes: Hex[]
  recipient: Address
  total: bigint
}

/** The mints actually recorded by the Gateway Minter in a receipt, checked against the transfers that were signed. */
export function extractMints(receipt: TransactionReceipt, destination: GatewayNetwork, expected: readonly TransferSpec[]): MintFromReceipt {
  if (receipt.status !== 'success') throw new Error('The mint transaction reverted onchain. Nothing was minted.')
  const wanted = new Map(expected.map((spec) => [transferSpecHash(spec), spec]))
  const hashes: Hex[] = []
  let total = 0n
  let recipient: Address | undefined
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== destination.minter.toLowerCase()) continue
    try {
      const event = decodeEventLog({ abi: [ATTESTATION_USED_EVENT], data: log.data, topics: log.topics })
      const args = event.args
      const spec = wanted.get(args.transferSpecHash)
      if (!spec) continue
      if (args.token.toLowerCase() !== destination.usdc.toLowerCase() || args.recipient.toLowerCase() !== spec.destinationRecipient.toLowerCase() || args.value !== spec.value) {
        throw new Error('A mint event in the receipt does not match what you signed.')
      }
      hashes.push(args.transferSpecHash)
      total += args.value
      recipient = args.recipient
    } catch (error) {
      if (error instanceof Error && /does not match/.test(error.message)) throw error
    }
  }
  if (hashes.length !== expected.length || !recipient) throw new Error('The mint receipt does not contain every transfer you signed, so it is not treated as complete.')
  return { hashes, recipient, total }
}

/* ------------------------------- amount helpers ------------------------------- */

/** Parses a USDC amount with at most 6 decimals. Returns null for anything else. */
export function parseUsdcAmount(text: string): bigint | null {
  const trimmed = text.trim()
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null
  return parseUnits(trimmed, USDC_DECIMALS)
}

/** Circle returns balances as decimal strings in USDC units. */
export function parseDecimalUsdc(text: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`Unexpected balance value from Circle: ${text}`)
  const [whole, fraction = ''] = text.split('.')
  return parseUnits(`${whole}.${fraction.slice(0, USDC_DECIMALS).padEnd(USDC_DECIMALS, '0')}`, USDC_DECIMALS)
}
