/**
 * The CCTP V2 transfer workflow, step by step, against real chains and Circle's attestation API:
 *   approve (only if needed, exact amount) -> depositForBurn -> confirm and decode the burn receipt ->
 *   poll Circle for the attestation -> verify it -> receiveMessage on the destination -> verify the mint.
 *
 * It is wallet-agnostic: it only needs a BridgeSigner (the user's wallet in the app, a local test key in the
 * test scripts). Every step persists to the tracker first, never trusts a status it did not just verify onchain,
 * and never re-sends a burn or a mint that already has a transaction.
 */

import { erc20Abi, getAddress, isAddress, zeroAddress, type Address, type Hash, type Hex, type PublicClient, type WalletClient } from 'viem'
import { classifyError } from '../errors'
import { getFees } from '../send'
import { decodeRevertData, findRevertData } from '../uniswap'
import { collectMessages } from '../rpc'
import {
  AttestationError, feeBpsFor, forwardFeeFor, getFastAllowance, getFeeTiers, lookupMessages, lookupMessagesByNonce, maxFeeFor, maxFeeForForwarding, protocolFeeFor, pollAttestation, requestReattestation, type IrisMessage,
} from './cctpAttestationService'
import { FINALITY, networksFor, type CctpEnvironment, type CctpNetwork } from './cctpConfig'
import {
  FORWARDING_HOOK_DATA, MESSAGE_TRANSMITTER_V2_ABI, TOKEN_MESSENGER_V2_ABI, addressToBytes32, assertBurnMessage, assertSameBurn, bytes32ToAddress, decodeBurnMessage,
  extractBurnFromReceipt, extractMintFromReceipt, getPublicClient, messageHash, readNonceUsed, readUsdcAllowance, readUsdcBalance, viemChainFor,
} from './cctpContractService'
import { getNetworkValidation, validateRoute } from './cctpNetworkValidator'
import { newTransferId, nextStep, type BridgeTransfer, type Step, type TransferTracker } from './cctpTransactionTracker'

export interface BridgeSigner {
  address: Address
  /** Makes the wallet use this network (switching or adding it) and returns a wallet client for it. */
  walletFor(network: CctpNetwork): Promise<WalletClient>
}

export interface BridgeEnv {
  environment: CctpEnvironment
  signer: BridgeSigner
  tracker: TransferTracker
  clientFor?: (network: CctpNetwork) => PublicClient
  signal?: AbortSignal
  onProgress?: (note: string) => void
  /** Overrides for tests and fast chains. */
  attestationTimeoutMs?: number
  /** How long to wait for Circle's forwarded mint, counted from the first wait and saved with the transfer (default 5 minutes; Circle normally mints within seconds of the attestation). */
  forwardTimeoutMs?: number
  /** Poll interval override, for tests. */
  pollMs?: number
  /** After the destination shows the message as used, how long to wait for Circle to report the mint transaction before settling for "executed" (default 45 seconds). */
  forwardGraceMs?: number
  /** Stop (without error) when the next step is this one. The app uses 'mint' so a page load never opens a wallet prompt on its own. */
  stopBefore?: Step
}

export class BridgeError extends Error {
  readonly stage: Step
  readonly retryable: boolean
  constructor(stage: Step, message: string, retryable = true) {
    super(message)
    this.name = 'BridgeError'
    this.stage = stage
    this.retryable = retryable
  }
}

const clientOf = (env: BridgeEnv, network: CctpNetwork) => (env.clientFor ?? getPublicClient)(network)
const netById = (environment: CctpEnvironment, id: string): CctpNetwork => {
  const network = networksFor(environment).find((candidate) => candidate.id === id)
  if (!network) throw new BridgeError('approve', `Unknown network "${id}".`, false)
  return network
}

/* --------------------------------- quoting -------------------------------- */

export interface TransferRequest {
  source: CctpNetwork
  destination: CctpNetwork
  amount: bigint
  recipient: Address
  speed: 'standard' | 'fast'
  /** Let Circle's Forwarding Service mint on the destination (a forwarding fee is added to maxFee). */
  forward?: boolean
}

export interface TransferQuote {
  request: TransferRequest
  maxFee: bigint
  minFinalityThreshold: number
  /** Circle's quoted fee for this route and speed in basis points, or null when Circle's fee service could not be read. */
  feeBps: number | null
  /** True only when Circle's own fee API returned this speed's fee for this route. "Free" is shown only when this is true and the fee is 0. */
  feeVerified: boolean
  /** The protocol fee at the quoted rate (0 when Circle quotes 0). Deducted from the amount minted. */
  protocolFeeEstimate: bigint
  /** Circle's quoted Forwarding Service fee, or null when forwarding is off or Circle did not quote it. */
  forwardFee: bigint | null
  /** What the recipient should receive after the protocol fee (and the forwarding fee, when used). An estimate until the mint. */
  estimatedReceive: bigint
  balance: bigint
  allowance: bigint
  approvalNeeded: boolean
  burnLimit: bigint | null
  verdict: { ok: boolean; reasons: string[] }
}

export function validateRecipientAddress(value: string, destination: CctpNetwork): { ok: true; address: Address } | { ok: false; message: string } {
  const raw = value.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return { ok: false, message: 'Enter a valid wallet address: 0x followed by 40 characters.' }
  if (!isAddress(raw)) return { ok: false, message: 'This address has an invalid checksum. Check it for typos.' }
  const address = getAddress(raw)
  if (address === zeroAddress) return { ok: false, message: 'The recipient cannot be the zero address.' }
  const protocol = [destination.usdc, destination.tokenMessenger, destination.messageTransmitter, destination.tokenMinter].map((entry) => entry.toLowerCase())
  if (protocol.includes(address.toLowerCase())) return { ok: false, message: 'This is a protocol contract, not a wallet. USDC sent here would be lost.' }
  return { ok: true, address }
}

/** Reads real balances, allowance, limits and the current Circle fee, and validates the route. Nothing is signed. */
export async function quoteTransfer(env: BridgeEnv, request: TransferRequest): Promise<TransferQuote> {
  const { source, destination, amount, speed } = request
  const forward = request.forward === true
  const [sourceValidation, destinationValidation] = await Promise.all([getNetworkValidation(source), getNetworkValidation(destination)])
  const verdict = validateRoute({ source, destination, speed, amount, sourceValidation, destinationValidation })

  const client = clientOf(env, source)
  const [balance, allowance] = await Promise.all([
    readUsdcBalance(client, source, env.signer.address),
    readUsdcAllowance(client, source, env.signer.address),
  ])
  const reasons = [...verdict.reasons]
  if (forward && !destination.forwardingDestination) reasons.push(`Circle's Forwarding Service does not list ${destination.name} as a destination. Complete the transfer yourself instead.`)
  if (amount > balance) reasons.push(`Your USDC balance on ${source.name} is lower than this amount.`)

  let maxFee = 0n
  let feeBps: number | null = null
  let forwardFee: bigint | null = null
  if (verdict.ok && !(forward && !destination.forwardingDestination)) {
    try {
      const tiers = await getFeeTiers(env.environment, source.domain, destination.domain, env.signal, forward)
      feeBps = feeBpsFor(tiers, speed)
      maxFee = forward ? maxFeeForForwarding(amount, tiers, speed) : maxFeeFor(amount, tiers, speed)
      if (forward) forwardFee = forwardFeeFor(tiers, speed)
      if (speed === 'fast') {
        const allowanceUsdc = await getFastAllowance(env.environment, env.signal)
        if (Number(amount) / 1e6 > allowanceUsdc) reasons.push('Circle’s Fast Transfer allowance is too low for this amount right now. Use Standard Transfer.')
        if (!forward && maxFee >= amount) reasons.push('This amount is too small to cover the Fast Transfer fee.')
      }
      if (forward && maxFee >= amount) reasons.push('This amount is too small to cover the Forwarding Service fee.')
    } catch (error) {
      // Without Circle's fee quote nothing about the fee is shown as fact. A Fast Transfer or a forwarded transfer needs it, so it is blocked.
      if (speed === 'fast' || forward) reasons.push(error instanceof Error ? error.message : 'Circle’s fee service is unavailable. Use Standard Transfer.')
    }
  }
  const protocolFee = feeBps === null ? 0n : protocolFeeFor(amount, feeBps)

  return {
    request,
    maxFee,
    minFinalityThreshold: speed === 'fast' ? FINALITY.fast : FINALITY.standard,
    feeBps,
    feeVerified: feeBps !== null,
    protocolFeeEstimate: protocolFee,
    forwardFee,
    // With the Forwarding Service Circle collected the whole maxFee in every real transfer, so the estimate is amount - maxFee.
    estimatedReceive: forward ? (amount > maxFee ? amount - maxFee : 0n) : amount > protocolFee ? amount - protocolFee : 0n,
    balance,
    allowance,
    approvalNeeded: allowance < amount,
    burnLimit: sourceValidation.burnLimit,
    verdict: { ok: reasons.length === 0, reasons },
  }
}

/* ------------------------------- record setup ------------------------------ */

export function createTransferRecord(env: BridgeEnv, quote: TransferQuote): BridgeTransfer {
  if (!quote.verdict.ok) throw new BridgeError('approve', quote.verdict.reasons[0] ?? 'This transfer is not allowed.', false)
  const { source, destination, amount, recipient, speed } = quote.request
  const now = Date.now()
  return env.tracker.upsert({
    v: 1,
    id: newTransferId(),
    environment: env.environment,
    account: env.signer.address.toLowerCase() as Address,
    recipient,
    sourceId: source.id,
    destinationId: destination.id,
    sourceDomain: source.domain,
    destinationDomain: destination.domain,
    amount: amount.toString(),
    speed,
    maxFee: quote.maxFee.toString(),
    minFinalityThreshold: quote.minFinalityThreshold,
    ...(quote.request.forward ? { forward: true, forwardFee: (quote.forwardFee ?? 0n).toString() } : {}),
    createdAt: now,
    updatedAt: now,
    approvalNeeded: quote.approvalNeeded,
    approvalConfirmed: !quote.approvalNeeded,
    burnConfirmed: false,
    mintConfirmed: false,
  })
}

/* ------------------------------ shared helpers ----------------------------- */

/** Arc needs a maxFeePerGas of at least 20 gwei; other chains let the wallet choose its fees. */
async function feeOverrides(network: CctpNetwork): Promise<{ maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }> {
  if (network.environment === 'mainnet' && network.id === 'arc') return getFees()
  return {}
}

/** The wallet client already knows its account (a local key signs locally, a browser wallet signs in the wallet). */
function withoutAccount<T extends { account: Address }>(params: T): Omit<T, 'account'> {
  const { account: _ignored, ...rest } = params
  void _ignored
  return rest
}

function explain(error: unknown, stage: Step): BridgeError {
  if (error instanceof BridgeError) return error
  if (error instanceof AttestationError) return new BridgeError(stage, error.message, error.kind !== 'invalid-response')
  const classified = classifyError(error)
  if (classified.kind === 'rejected') return new BridgeError(stage, 'You rejected the request in your wallet. Nothing was sent. You can continue whenever you are ready.')
  const data = findRevertData(error)
  const decoded = data ? decodeRevertData(data) : null
  const text = collectMessages(error)
  const revert = /execution reverted:?\s*([^|\n]*)/i.exec(text)?.[1]?.trim()
  const reason = decoded && !decoded.startsWith('custom error') ? decoded : revert
  if (/insufficient funds|exceeds balance/i.test(text)) return new BridgeError(stage, 'Your balance cannot cover the network fee on this chain. Add some of this chain’s gas token and continue.')
  if (reason) return new BridgeError(stage, `The network rejected this step: ${reason}. Nothing was sent.`)
  // Unknown failure: show what the network actually said instead of hiding it.
  const detail = text.replace(/\s+/g, ' ').trim().slice(0, 240)
  return new BridgeError(stage, classified.kind === 'unknown' && detail ? `The step failed: ${detail}` : classified.message)
}

async function waitSuccess(client: PublicClient, hash: Hash, label: string) {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10 * 60_000, pollingInterval: 1_500 })
  if (receipt.status !== 'success') throw new BridgeError('await-burn', `The ${label} transaction was mined but reverted.`)
  return receipt
}

async function walletOn(env: BridgeEnv, network: CctpNetwork): Promise<WalletClient> {
  const wallet = await env.signer.walletFor(network)
  const account = wallet.account?.address
  if (!account || account.toLowerCase() !== env.signer.address.toLowerCase()) {
    throw new BridgeError('approve', 'Your wallet account changed. Switch back to the account that started this transfer.', true)
  }
  return wallet
}

/* ---------------------------------- steps ---------------------------------- */

/** Step 5: approve exactly the transfer amount for the official TokenMessengerV2, only when the allowance is short. */
export async function approveStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  const source = netById(transfer.environment, transfer.sourceId)
  const amount = BigInt(transfer.amount)
  const client = clientOf(env, source)

  if ((await readUsdcAllowance(client, source, env.signer.address)) >= amount) {
    return env.tracker.patch(id, { approvalConfirmed: true, failure: undefined })
  }
  const wallet = await walletOn(env, source)
  env.onProgress?.(`Approve exactly ${formatUsdc(amount)} USDC in your wallet`)
  const params = { account: env.signer.address, address: source.usdc, abi: erc20Abi, functionName: 'approve', args: [source.tokenMessenger, amount] } as const
  await client.simulateContract(params)
  const gas = ((await client.estimateContractGas(params)) * 125n) / 100n
  const hash = await wallet.writeContract({ ...withoutAccount(params), account: wallet.account ?? env.signer.address, chain: viemChainFor(source), gas, ...(await feeOverrides(source)) })
  env.tracker.patch(id, { approvalTx: hash, failure: undefined })
  await waitSuccess(client, hash, 'approval')
  // Some RPC nodes lag a block behind the receipt: re-read a few times before deciding.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if ((await readUsdcAllowance(client, source, env.signer.address)) >= amount) return env.tracker.patch(id, { approvalConfirmed: true })
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new BridgeError('approve', 'The approval was mined but the allowance did not update. Try again.')
}

/** Step 6: depositForBurn on the official TokenMessengerV2. Never runs twice for the same transfer. */
export async function burnStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (transfer.burnTx) return transfer // a burn transaction already exists: never send a second one
  const source = netById(transfer.environment, transfer.sourceId)
  const amount = BigInt(transfer.amount)
  const client = clientOf(env, source)

  const [balance, allowance] = await Promise.all([readUsdcBalance(client, source, env.signer.address), readUsdcAllowance(client, source, env.signer.address)])
  if (balance < amount) throw new BridgeError('burn', `Your USDC balance on ${source.name} is now lower than this transfer.`, false)
  if (allowance < amount) throw new BridgeError('burn', 'The USDC approval is no longer enough. Approve again to continue.')

  const wallet = await walletOn(env, source)
  env.onProgress?.('Confirm the burn in your wallet')
  const common = [amount, transfer.destinationDomain, addressToBytes32(transfer.recipient), source.usdc, addressToBytes32(zeroAddress), BigInt(transfer.maxFee), transfer.minFinalityThreshold] as const
  const account = wallet.account ?? env.signer.address
  const fees = await feeOverrides(source)
  let hash: Hash
  if (transfer.forward) {
    const params = { account: env.signer.address, address: source.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'depositForBurnWithHook', args: [...common, FORWARDING_HOOK_DATA] } as const
    await client.simulateContract(params)
    const gas = ((await client.estimateContractGas(params)) * 125n) / 100n
    hash = await wallet.writeContract({ ...withoutAccount(params), account, chain: viemChainFor(source), gas, ...fees })
  } else {
    const params = { account: env.signer.address, address: source.tokenMessenger, abi: TOKEN_MESSENGER_V2_ABI, functionName: 'depositForBurn', args: common } as const
    await client.simulateContract(params)
    const gas = ((await client.estimateContractGas(params)) * 125n) / 100n
    hash = await wallet.writeContract({ ...withoutAccount(params), account, chain: viemChainFor(source), gas, ...fees })
  }
  // Persist the hash the instant the wallet returns it: a refresh from here on resumes this exact transaction.
  return env.tracker.patch(id, { burnTx: hash, failure: undefined })
}

/** Steps 7 and 8: wait for the burn receipt, then decode the real CCTP message from its logs. */
export async function confirmBurnStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (!transfer.burnTx) throw new BridgeError('await-burn', 'There is no burn transaction to confirm.', false)
  const source = netById(transfer.environment, transfer.sourceId)
  const destination = netById(transfer.environment, transfer.destinationId)
  const client = clientOf(env, source)

  let receipt
  try {
    receipt = await client.waitForTransactionReceipt({ hash: transfer.burnTx, timeout: 10 * 60_000, pollingInterval: 1_500 })
  } catch {
    throw new BridgeError('await-burn', 'The burn transaction is not confirmed yet. It may still be included: resume to keep tracking it.', true)
  }
  if (receipt.status !== 'success') {
    env.tracker.patch(id, { burnTx: undefined, failure: { stage: 'burn', message: `The burn transaction ${transfer.burnTx} reverted. No USDC was burned.`, at: Date.now() } })
    throw new BridgeError('burn', 'The burn transaction reverted. No USDC was burned.')
  }
  const burn = extractBurnFromReceipt(receipt, source)
  assertBurnMessage(burn.message, {
    sourceNetwork: source,
    destinationNetwork: destination,
    amount: BigInt(transfer.amount),
    mintRecipient: transfer.recipient,
    depositor: getAddress(burn.depositor),
    minFinalityThreshold: transfer.minFinalityThreshold,
    hookData: transfer.forward ? FORWARDING_HOOK_DATA : '0x',
  })
  if (burn.depositor.toLowerCase() !== transfer.account.toLowerCase()) {
    throw new BridgeError('await-burn', 'This burn was made by a different wallet than the one tracking it.', false)
  }
  return env.tracker.patch(id, { burnConfirmed: true, message: burn.message, sourceMessageHash: burn.sourceMessageHash, failure: undefined })
}

/** Steps 9 to 11: poll Circle for the attestation and verify it against the burn in the user's own transaction. */
export async function attestStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (!transfer.burnTx || !transfer.message) throw new BridgeError('attest', 'The burn must be confirmed first.', false)
  const localMessage = transfer.message
  const timeoutMs = env.attestationTimeoutMs ?? (transfer.speed === 'fast' ? 10 * 60_000 : 60 * 60_000)

  const picked: IrisMessage = await pollAttestation({
    environment: transfer.environment,
    sourceDomain: transfer.sourceDomain,
    txHash: transfer.burnTx,
    signal: env.signal,
    timeoutMs,
    onTick: (info) => env.onProgress?.(info.note),
    select: (messages) => {
      // A pending entry carries no message yet: wait for it to complete before comparing anything.
      const ready = messages.filter((candidate) => candidate.attestation !== 'PENDING' && candidate.message.length > 2)
      if (ready.length === 0) return messages[0] ?? null
      const matching = ready.filter((candidate) => {
        try {
          assertSameBurn(localMessage, candidate.message)
          return true
        } catch {
          return false
        }
      })
      if (matching.length === 0) {
        throw new AttestationError('invalid-response', 'Circle returned messages for this transaction, but none match your burn. They were rejected for safety.')
      }
      return matching[0]
    },
  })

  const attested = picked.message
  const decoded = decodeBurnMessage(attested)
  if (decoded.nonce.toLowerCase() !== picked.eventNonce.toLowerCase()) throw new BridgeError('attest', 'Circle’s message nonce does not match its own message. It was rejected for safety.', false)
  if (decoded.finalityThresholdExecuted < transfer.minFinalityThreshold && transfer.minFinalityThreshold >= FINALITY.standard) {
    throw new BridgeError('attest', 'The attested message was not finalized. It was rejected for safety.', false)
  }
  if (decoded.body.feeExecuted > BigInt(transfer.maxFee)) throw new BridgeError('attest', 'The attested fee is higher than the maximum you allowed. It was rejected for safety.', false)
  return env.tracker.patch(id, {
    attestedMessage: attested,
    messageHash: messageHash(attested),
    eventNonce: picked.eventNonce,
    attestation: picked.attestation as Hex,
    mintTxHint: picked.destinationMintTxHash,
    failure: undefined,
  })
}

/**
 * Circle's report of the destination mint is only a hint. It is used only if the destination receipt proves it:
 * a successful transaction whose official events show this exact message nonce, minted to this recipient, with
 * the minted amount plus fee equal to the burn.
 */
async function verifyMintReceipt(client: PublicClient, destination: CctpNetwork, hash: Hash, transfer: BridgeTransfer) {
  const receipt = await client.getTransactionReceipt({ hash })
  const mint = extractMintFromReceipt(receipt, destination)
  if (!transfer.eventNonce || mint.nonce?.toLowerCase() !== transfer.eventNonce.toLowerCase()) return null
  if (mint.mintRecipient.toLowerCase() !== transfer.recipient.toLowerCase()) return null
  if (mint.amount + mint.feeCollected !== BigInt(transfer.amount)) return null
  return { mint, receipt }
}
async function verifyMintTransaction(client: PublicClient, destination: CctpNetwork, hash: Hash, transfer: BridgeTransfer) {
  return (await verifyMintReceipt(client, destination, hash, transfer))?.mint ?? null
}

/** The message nonce is already used on the destination: record that, and attach the mint transaction when it can be verified. */
async function recordExecutedMessage(env: BridgeEnv, id: string, destination: CctpNetwork, client: PublicClient): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  const hint = transfer.mintTxHint
  if (hint) {
    const mint = await verifyMintTransaction(client, destination, hint, transfer).catch(() => null)
    if (mint) {
      return env.tracker.patch(id, {
        executedElsewhere: true,
        mintTx: hint,
        mintConfirmed: true,
        received: mint.amount.toString(),
        feeCollected: mint.feeCollected.toString(),
        recovery: undefined,
        failure: undefined,
        note: 'This transfer was executed by another transaction (for example Circle’s forwarding). The destination receipt was checked and matches.',
      })
    }
  }
  return env.tracker.patch(id, {
    executedElsewhere: true,
    recovery: undefined,
    failure: undefined,
    note: 'This transfer was already executed on the destination chain (the message nonce is used). The mint transaction could not be verified here: check the recipient’s balance on the destination explorer.',
  })
}

/**
 * The Forwarding Service minted for the user. Circle's report of the mint is a hint: it is accepted only after the
 * destination receipt shows this exact message nonce minted to this recipient, with the amount and fee adding up to
 * the burn. The recipient's USDC balance change is checked as well.
 */
async function recordForwardedMint(env: BridgeEnv, id: string, destination: CctpNetwork, client: PublicClient): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  const hint = transfer.mintTxHint
  if (hint) {
    const verified = await verifyMintReceipt(client, destination, hint, transfer).catch(() => null)
    if (verified) {
      const { mint, receipt } = verified
      const before = await readBalanceAt(client, destination, transfer.recipient, receipt.blockNumber - 1n).catch(() => null)
      const after = await readBalanceAt(client, destination, transfer.recipient, receipt.blockNumber).catch(() => null)
      const delta = before === null || after === null ? null : after - before
      const balanceCheck = delta !== null && (delta > mint.amount ? delta - mint.amount : mint.amount - delta) <= 2n ? 'verified' : 'inconclusive'
      return env.tracker.patch(id, {
        mintTx: hint,
        mintConfirmed: true,
        forwarded: true,
        received: mint.amount.toString(),
        feeCollected: mint.feeCollected.toString(),
        balanceCheck,
        recovery: undefined,
        failure: undefined,
        note: 'Circle completed this transfer with the Forwarding Service. The destination receipt was checked and matches.',
      })
    }
  }
  return recordExecutedMessage(env, id, destination, client)
}

/**
 * Forwarding Service: waits for Circle to mint on the destination. No wallet is involved. Finishes only when the
 * message nonce is used on the destination (and records the verified mint transaction), or stops when Circle
 * reports a failure (the attestation stays valid, so the user can still mint by hand) or when the wait runs out
 * (the transfer stays resumable).
 */
export async function forwardStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  let transfer = mustGet(env, id)
  if (transfer.mintConfirmed || transfer.executedElsewhere) return transfer
  if (!transfer.forward) throw new BridgeError('forward', 'This transfer is not using the Forwarding Service.', false)
  if (!transfer.attestation || !transfer.eventNonce || !transfer.burnTx) throw new BridgeError('forward', 'The attestation is not ready.', false)
  const destination = netById(transfer.environment, transfer.destinationId)
  const client = clientOf(env, destination)
  const nonce = transfer.eventNonce
  const burnTx = transfer.burnTx
  // The wait is counted from the first time it began and saved, so a refresh or a new session cannot restart it.
  const started = transfer.forwardWaitStart ?? Date.now()
  if (!transfer.forwardWaitStart) transfer = env.tracker.patch(id, { forwardWaitStart: started })
  let usedSeenAt: number | undefined
  for (let attempt = 0; ; attempt += 1) {
    if (env.signal?.aborted) return mustGet(env, id)
    const used = await readNonceUsed(client, destination, nonce).catch(() => null)
    let state: string | undefined
    const lookup = await lookupMessages(env.environment, transfer.sourceDomain, burnTx, env.signal).catch(() => null)
    if (lookup?.kind === 'ok') {
      const mine = lookup.messages.find((candidate) => candidate.eventNonce.toLowerCase() === nonce.toLowerCase())
      const reported = mine?.forwardTxHash ?? mine?.destinationMintTxHash
      state = mine?.forwardState
      if (reported && reported !== mustGet(env, id).mintTxHint) transfer = env.tracker.patch(id, { mintTxHint: reported })
    }
    if (used === true) {
      // Circle's report of the mint can lag a few seconds behind the chain: give it a short grace period to name the
      // transaction, so the mint can be verified, before settling for "executed" without a receipt.
      usedSeenAt ??= Date.now()
      const reported = mustGet(env, id).mintTxHint
      const proven = reported ? await verifyMintReceipt(client, destination, reported, mustGet(env, id)).catch(() => null) : null
      if (proven || Date.now() - usedSeenAt >= (env.forwardGraceMs ?? 45_000)) return recordForwardedMint(env, id, destination, client)
    } else if (state && /fail/i.test(state)) {
      return env.tracker.patch(id, {
        forwardFailed: true,
        failure: undefined,
        note: 'Circle’s Forwarding Service could not complete this transfer. Your USDC is safe and the attestation is still valid: complete the mint yourself (you need gas on the destination).',
      })
    }
    env.onProgress?.(`Circle is minting on ${destination.name}${state ? ` (${state.toLowerCase()})` : ''}`)
    if (used !== true && Date.now() - started > (env.forwardTimeoutMs ?? 5 * 60_000)) {
      // Circle has not minted and has not said it failed (for example it cannot forward this particular burn). The
      // attestation is valid, so hand the mint to the user. If Circle does mint in the meantime the nonce becomes
      // used and the manual mint step sees that and never mints twice.
      return env.tracker.patch(id, {
        forwardFailed: true,
        failure: undefined,
        note: 'Circle has not minted this transfer. Your USDC is safe and the attestation is valid: complete the mint yourself (you need gas on the destination). If Circle mints it in the meantime, TopPay detects that and will not mint twice.',
      })
    }
    await new Promise((resolve) => setTimeout(resolve, env.pollMs ?? (attempt < 10 ? 3_000 : 8_000)))
  }
}

/**
 * Read-only: has this attested message already been executed on the destination? Never sends anything and never
 * needs the wallet. A failed read leaves the record exactly as it was.
 */
export async function reconcileDestination(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (transfer.mintConfirmed || transfer.executedElsewhere || !transfer.attestation || !transfer.eventNonce) return transfer
  const destination = netById(transfer.environment, transfer.destinationId)
  const client = clientOf(env, destination)
  const used = await readNonceUsed(client, destination, transfer.eventNonce).catch(() => null)
  if (used !== true) return transfer
  return recordExecutedMessage(env, id, destination, client)
}

/** Steps 12 to 15: execute receiveMessage on the official destination MessageTransmitterV2, then verify the mint. */
export async function mintStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (transfer.mintConfirmed || transfer.executedElsewhere) return transfer
  if (!transfer.attestedMessage || !transfer.attestation || !transfer.eventNonce) throw new BridgeError('mint', 'The attestation is not ready.', false)
  const destination = netById(transfer.environment, transfer.destinationId)
  const client = clientOf(env, destination)

  // Duplicate-execution guard: a message can only be executed once.
  if (await readNonceUsed(client, destination, transfer.eventNonce)) return recordExecutedMessage(env, id, destination, client)

  const decoded = decodeBurnMessage(transfer.attestedMessage)
  if (decoded.body.expirationBlock !== 0n && (await client.getBlockNumber()) >= decoded.body.expirationBlock) {
    env.tracker.patch(id, { recovery: { reason: 'The attestation expired before it was used. Request a fresh attestation, then mint again.', at: Date.now() } })
    throw new BridgeError('mint', 'The attestation expired. Request a fresh attestation and mint again.')
  }

  const wallet = await walletOn(env, destination)
  const balanceBefore = await readUsdcBalance(client, destination, transfer.recipient)
  env.onProgress?.(`Confirm the mint on ${destination.name} in your wallet`)
  const params = {
    account: env.signer.address,
    address: destination.messageTransmitter,
    abi: MESSAGE_TRANSMITTER_V2_ABI,
    functionName: 'receiveMessage',
    args: [transfer.attestedMessage, transfer.attestation],
  } as const
  await client.simulateContract(params)
  const gas = ((await client.estimateContractGas(params)) * 125n) / 100n
  const hash = await wallet.writeContract({ ...withoutAccount(params), account: wallet.account ?? env.signer.address, chain: viemChainFor(destination), gas, ...(await feeOverrides(destination)) })
  env.tracker.patch(id, { mintTx: hash, failure: undefined })

  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10 * 60_000, pollingInterval: 1_500 })
  if (receipt.status !== 'success') {
    // Only call it "recovery required" if the message is still unused onchain: that is what makes a retry safe.
    const used = await readNonceUsed(client, destination, transfer.eventNonce).catch(() => true)
    if (used) return env.tracker.patch(id, { executedElsewhere: true, note: 'The message was executed by another transaction.', failure: undefined })
    env.tracker.patch(id, { mintTx: undefined, recovery: { reason: 'The mint transaction reverted. Your USDC is burned and the message is still unused, so you can retry the mint.', at: Date.now() } })
    throw new BridgeError('mint', 'The mint transaction reverted. Your USDC is safe: retry the mint.')
  }

  const mint = extractMintFromReceipt(receipt, destination)
  if (mint.mintRecipient.toLowerCase() !== transfer.recipient.toLowerCase()) throw new BridgeError('mint', 'The mint went to a different address than the recipient. Check the explorer.', false)
  const total = mint.amount + mint.feeCollected
  let note: string | undefined
  if (total !== BigInt(transfer.amount)) note = 'The minted amount plus the fee differs from the burned amount. Check the transaction on the explorer.'

  // Balance verification. On a chain where gas is paid in USDC (Arc) the sender's own balance also pays the fee.
  let expected = mint.amount
  if (destination.gasIsUsdc && receipt.from.toLowerCase() === transfer.recipient.toLowerCase()) {
    expected -= (receipt.gasUsed * receipt.effectiveGasPrice) / 10n ** 12n
  }
  const balanceAfter = await readBalanceAt(client, destination, transfer.recipient, receipt.blockNumber).catch(() => null)
  const delta = balanceAfter === null ? null : balanceAfter - balanceBefore
  const verified = delta !== null && (delta > expected ? delta - expected : expected - delta) <= 2n

  return env.tracker.patch(id, {
    mintConfirmed: true,
    received: mint.amount.toString(),
    feeCollected: mint.feeCollected.toString(),
    balanceCheck: verified ? 'verified' : 'inconclusive',
    recovery: undefined,
    failure: undefined,
    ...(note ? { note } : {}),
  })
}

async function readBalanceAt(client: PublicClient, network: CctpNetwork, owner: Address, blockNumber: bigint): Promise<bigint> {
  return client.readContract({ address: network.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner], blockNumber })
}

/** Asks Circle for a fresh attestation of an expired message, then re-polls for it. */
export async function reattestStep(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  const transfer = mustGet(env, id)
  if (!transfer.eventNonce || !transfer.burnTx) throw new BridgeError('attest', 'There is nothing to re-attest.', false)
  await requestReattestation(transfer.environment, transfer.eventNonce, env.signal)
  env.tracker.patch(id, { attestation: undefined, attestedMessage: undefined, recovery: undefined })
  return attestStep(env, id)
}

/* ---------------------------------- driver --------------------------------- */

const running = new Set<string>()

export function isRunning(id: string): boolean {
  return running.has(id)
}

/**
 * Runs a transfer from wherever it is to the end, one step at a time, persisting after each. Safe to call again
 * after a refresh: it derives the next step from the stored facts and never repeats a burn or a mint.
 */
export async function advanceTransfer(env: BridgeEnv, id: string): Promise<BridgeTransfer> {
  if (running.has(id)) throw new BridgeError('approve', 'This transfer is already being processed.', false)
  running.add(id)
  try {
    for (;;) {
      if (env.signal?.aborted) return mustGet(env, id)
      const transfer = mustGet(env, id)
      const step = nextStep(transfer)
      if (env.stopBefore && env.stopBefore === step) {
        // Stopping before a wallet action: still check, read-only, whether the message was already executed.
        if (step === 'mint') await reconcileDestination(env, id).catch(() => undefined)
        return mustGet(env, id)
      }
      if (transfer.recovery && step === 'mint' && transfer.recovery.reason.includes('expired')) {
        await reattestStep(env, id)
        continue
      }
      try {
        switch (step) {
          case 'approve':
            await approveStep(env, id)
            break
          case 'burn':
            await burnStep(env, id)
            break
          case 'await-burn':
            await confirmBurnStep(env, id)
            break
          case 'attest':
            await attestStep(env, id)
            break
          case 'forward': {
            await forwardStep(env, id)
            // Still waiting for Circle, or Circle did not mint and the user now has to: stop here instead of looping or
            // opening a wallet prompt nobody asked for. Resuming continues the wait or starts the manual mint.
            const after = mustGet(env, id)
            if (nextStep(after) === 'forward' || after.forwardFailed) return after
            break
          }
          case 'mint':
            if (transfer.recovery) env.tracker.patch(id, { recovery: undefined })
            await mintStep(env, id)
            break
          default:
            return mustGet(env, id)
        }
      } catch (error) {
        const failure = explain(error, step)
        // A verified recovery state keeps its own label; everything else is a plain failure that can be resumed.
        if (!mustGet(env, id).recovery) env.tracker.patch(id, { failure: { stage: step, message: failure.message, at: Date.now() } })
        throw failure
      }
    }
  } finally {
    running.delete(id)
  }
}

/** Clears a failure so the transfer can be resumed from the step it stopped at. */
export function clearFailure(env: BridgeEnv, id: string): BridgeTransfer {
  return env.tracker.patch(id, { failure: undefined })
}

/* --------------------------- track an existing burn ------------------------ */

/**
 * Resume tracking a burn made earlier (for example before a refresh): reads the real receipt, decodes the CCTP
 * message, and creates a record that continues from attestation. Checks everything against the chain.
 */
export async function trackExistingBurn(env: BridgeEnv, params: { source: CctpNetwork; txHash: Hash; receipt?: Awaited<ReturnType<PublicClient['getTransactionReceipt']>> }): Promise<BridgeTransfer> {
  const existing = env.tracker.findByBurnTx(env.signer.address, params.txHash)
  if (existing) return existing
  const client = clientOf(env, params.source)
  const receipt = params.receipt ?? (await receiptOrNull(client, params.txHash, params.source))
  if (!receipt) throw new BridgeError('await-burn', `That transaction was not found on ${params.source.name}.`, false)
  const burn = extractBurnFromReceipt(receipt, params.source)
  const destination = networksFor(env.environment).find((candidate) => candidate.domain === burn.destinationDomain)
  if (!destination) throw new BridgeError('await-burn', 'The destination network of this transfer is not supported here.', false)
  const recipient = bytes32ToAddress(burn.mintRecipient)
  if (!recipient) throw new BridgeError('await-burn', 'The recipient of this transfer is not an EVM address.', false)
  const wallet = env.signer.address.toLowerCase()
  if (burn.depositor.toLowerCase() !== wallet && recipient.toLowerCase() !== wallet) {
    throw new BridgeError('await-burn', 'This transfer belongs to a different wallet. Connect the wallet that sent or receives it.', false)
  }
  assertBurnMessage(burn.message, { sourceNetwork: params.source, destinationNetwork: destination, amount: burn.amount, mintRecipient: recipient, depositor: burn.depositor })
  const forward = decodeBurnMessage(burn.message).body.hookData.toLowerCase().startsWith(FORWARDING_HOOK_DATA.slice(0, 26).toLowerCase())
  const now = Date.now()
  return env.tracker.upsert({
    v: 1,
    id: newTransferId(),
    environment: env.environment,
    account: wallet as Address,
    recipient,
    sourceId: params.source.id,
    destinationId: destination.id,
    sourceDomain: params.source.domain,
    destinationDomain: destination.domain,
    amount: burn.amount.toString(),
    speed: burn.minFinalityThreshold <= FINALITY.fast ? 'fast' : 'standard',
    maxFee: burn.maxFee.toString(),
    minFinalityThreshold: burn.minFinalityThreshold,
    createdAt: now,
    updatedAt: now,
    approvalNeeded: false,
    approvalConfirmed: true,
    burnTx: params.txHash,
    burnConfirmed: true,
    message: burn.message,
    sourceMessageHash: burn.sourceMessageHash,
    mintConfirmed: false,
    ...(forward ? { forward: true } : {}),
  })
}

/** A receipt, or null when the chain says the transaction does not exist. Any other failure (an RPC problem) is never reported as "not found". */
async function receiptOrNull(client: PublicClient, hash: Hash, network: CctpNetwork) {
  try {
    return await client.getTransactionReceipt({ hash })
  } catch (error) {
    if (error instanceof Error && error.name === 'TransactionReceiptNotFoundError') return null
    throw new TrackError('network', `Could not reach ${network.name} to look that transaction up (${collectMessages(error).slice(0, 120)}). Nothing was changed. Try again in a moment.`)
  }
}

export type TrackHow = 'saved' | 'transaction' | 'nonce'

export class TrackError extends Error {
  readonly kind: 'invalid' | 'not-found' | 'network' | 'unsupported'
  constructor(kind: TrackError['kind'], message: string) {
    super(message)
    this.name = 'TrackError'
    this.kind = kind
  }
}

const HASH32 = /^0x[0-9a-fA-F]{64}$/

/**
 * Finds an existing transfer from one 32-byte identifier, using only real sources, in this order:
 * 1. a transfer already saved on this device (matched by its message hash, source transaction or Circle nonce);
 * 2. the source transaction on the chosen network (works on any device: it is read from the chain);
 * 3. Circle's event nonce, which Circle's V2 service can search (it cannot search by message hash alone).
 * Nothing is invented: when none of them knows the identifier the result is a clear "not found".
 */
export async function trackByIdentifier(env: BridgeEnv, params: { source: CctpNetwork; input: string }): Promise<{ transfer: BridgeTransfer; how: TrackHow }> {
  const input = params.input.trim()
  if (!HASH32.test(input)) throw new TrackError('invalid', 'Enter a 66-character hash that starts with 0x (a message hash or a transaction hash).')
  const hash = input.toLowerCase() as Hash
  const mine = env.tracker.forAccount(env.signer.address, env.environment)

  const saved = mine.find((record) => [record.messageHash, record.sourceMessageHash, record.burnTx, record.eventNonce, record.mintTx, record.approvalTx].some((value) => value?.toLowerCase() === hash))
  if (saved) return { transfer: saved, how: 'saved' }

  const client = clientOf(env, params.source)
  const wrap = (error: unknown): TrackError => (error instanceof TrackError ? error : new TrackError('unsupported', error instanceof Error ? error.message : 'That transaction could not be tracked.'))

  const receipt = await receiptOrNull(client, hash, params.source)
  if (receipt) {
    try {
      return { transfer: await trackExistingBurn(env, { source: params.source, txHash: hash, receipt }), how: 'transaction' }
    } catch (error) {
      throw wrap(error)
    }
  }

  // No receipt does not always mean "no such transaction": public RPC nodes are load balanced and can differ in how
  // much transaction history they return. If Circle itself has a message for this source transaction, the transaction
  // exists, so ask the nodes again and, failing that, say exactly that instead of "nothing was found".
  const byTransaction = await lookupMessages(env.environment, params.source.domain, hash, env.signal).catch(() => null)
  if (byTransaction?.kind === 'ok' && byTransaction.messages.length > 0) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, env.pollMs ?? 1_500))
      const again = await receiptOrNull(client, hash, params.source)
      if (again) {
        try {
          return { transfer: await trackExistingBurn(env, { source: params.source, txHash: hash, receipt: again }), how: 'transaction' }
        } catch (error) {
          throw wrap(error)
        }
      }
    }
    throw new TrackError(
      'network',
      `Circle’s service knows a transfer for this transaction, but ${params.source.name}’s RPC nodes did not return it just now (public nodes can differ in how much history they keep). TopPay will not show a transfer it cannot verify onchain. Nothing was saved. Try again in a moment.`,
    )
  }

  const byNonce = await lookupMessagesByNonce(env.environment, params.source.domain, hash, env.signal).catch((error: unknown) => {
    throw new TrackError('network', `Circle's attestation service could not be read (${error instanceof Error ? error.message : 'unknown error'}). Nothing was changed.`)
  })
  if (byNonce.kind === 'retry') throw new TrackError('network', `Circle's attestation service could not be reached (${byNonce.reason}). Nothing was changed. Try again in a moment.`)
  if (byNonce.kind === 'ok') {
    if (!byNonce.sourceTxHash) throw new TrackError('not-found', 'Circle knows this nonce but did not report its source transaction, so it cannot be verified here.')
    try {
      return { transfer: await trackExistingBurn(env, { source: params.source, txHash: byNonce.sourceTxHash }), how: 'nonce' }
    } catch (error) {
      throw wrap(error)
    }
  }

  throw new TrackError(
    'not-found',
    `Nothing was found for that hash. TopPay checked your saved transfers, that transaction on ${params.source.name}, and Circle's attestation service by nonce. Circle's V2 service cannot look a transfer up by message hash alone, so if this is a message hash from another device, paste the source transaction hash instead. Also check that the source network is the one the transfer was sent from.`,
  )
}

function mustGet(env: BridgeEnv, id: string): BridgeTransfer {
  const transfer = env.tracker.get(id)
  if (!transfer) throw new BridgeError('approve', 'This transfer record no longer exists.', false)
  return transfer
}

export function formatUsdc(base: bigint): string {
  const whole = base / 1_000_000n
  const fraction = (base % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}
