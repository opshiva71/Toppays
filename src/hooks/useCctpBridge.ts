import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { isAddress, parseUnits, type Address } from 'viem'
import {
  advanceTransfer, clearFailure, createTransferRecord, isRunning, quoteTransfer, trackByIdentifier, validateRecipientAddress, type BridgeEnv, type TrackHow,
} from '@/services/cctp/cctpBridgeService'
import { MAINNET_NETWORKS, findNetwork, type CctpNetwork } from '@/services/cctp/cctpConfig'
import { getPublicClient, readUsdcBalance } from '@/services/cctp/cctpContractService'
import { getNetworkValidation } from '@/services/cctp/cctpNetworkValidator'
import { bridgeTracker, createBrowserSigner, estimateMintFee, estimateSourceFee, readNativeBalance } from '@/services/cctp/bridgeRuntime'
import { nextStep, type BridgeTransfer } from '@/services/cctp/cctpTransactionTracker'

export type Speed = 'standard' | 'fast'

/** Digits and one dot, at most 6 decimals (USDC precision). */
export function sanitizeUsdcInput(value: string): string {
  const cleaned = value.replace(/[^0-9.]/g, '')
  const [whole, ...rest] = cleaned.split('.')
  const fraction = rest.join('').slice(0, 6)
  return rest.length ? `${whole}.${fraction}` : whole
}

function parseUsdc(text: string): bigint | null {
  if (!text || text === '.') return null
  try {
    return parseUnits(text.startsWith('.') ? `0${text}` : text, 6)
  } catch {
    return null
  }
}

/**
 * State and actions for the native CCTP bridge. The transfer itself runs in the services; this hook only
 * gathers real balances and quotes, starts and resumes transfers, and surfaces progress. It never decides that
 * a transfer succeeded: that comes from the verified, persisted record.
 */
export function useCctpBridge() {
  const { address, connector } = useAccount()
  const [sourceId, setSourceId] = useState('base')
  const [destinationId, setDestinationId] = useState('arc')
  const [amountText, setAmountText] = useState('')
  const [speed, setSpeed] = useState<Speed>('standard')
  const [forwardChoice, setForward] = useState(false)
  const [customRecipient, setCustomRecipient] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [switching, setSwitching] = useState(false)
  const [tracking, setTracking] = useState(false)
  const [trackError, setTrackError] = useState<string | null>(null)
  const [tracked, setTracked] = useState<{ id: string; how: TrackHow } | null>(null)

  const [error, setError] = useState<string | null>(null)
  const autoStarted = useRef(new Set<string>())

  const source = findNetwork('mainnet', sourceId) as CctpNetwork
  const destination = findNetwork('mainnet', destinationId) as CctpNetwork
  // Circle completes the transfer only when the user chose it and Circle lists this destination for the Forwarding Service.
  const forward = forwardChoice && destination.forwardingDestination
  const amount = parseUsdc(amountText)
  const owner = address

  const recipientCheck = useMemo(() => {
    if (customRecipient === null) return owner ? ({ ok: true, address: owner } as const) : ({ ok: false, message: 'Connect your wallet.' } as const)
    return validateRecipientAddress(customRecipient, destination)
  }, [customRecipient, owner, destination])

  const transfers = useSyncExternalStore(bridgeTracker.subscribe, bridgeTracker.getSnapshot)
  const mine = useMemo(() => (owner ? transfers.filter((item) => item.environment === 'mainnet' && item.account.toLowerCase() === owner.toLowerCase()) : []), [transfers, owner])

  const env = useMemo<BridgeEnv | null>(() => {
    if (!owner || !connector) return null
    const base = createBrowserSigner(connector, owner)
    // Report when the wallet is being moved to another network, so the UI can say "Switching Network".
    const tracked = {
      address: base.address,
      walletFor: async (network: CctpNetwork) => {
        setSwitching(true)
        try {
          return await base.walletFor(network)
        } finally {
          setSwitching(false)
        }
      },
    }
    return { environment: 'mainnet', signer: tracked, tracker: bridgeTracker, onProgress: setNote }
  }, [owner, connector])

  /* ------------------------------- live reads ------------------------------ */

  const sourceValidation = useQuery({ queryKey: ['cctp-validate', source.id], queryFn: () => getNetworkValidation(source), staleTime: 10 * 60_000 })
  const destinationValidation = useQuery({ queryKey: ['cctp-validate', destination.id], queryFn: () => getNetworkValidation(destination), staleTime: 10 * 60_000 })

  const balance = useQuery({
    queryKey: ['cctp-balance', source.id, owner],
    enabled: Boolean(owner),
    queryFn: () => readUsdcBalance(getPublicClient(source), source, owner as Address),
    refetchInterval: 15_000,
  })
  const sourceGas = useQuery({ queryKey: ['cctp-gas', source.id, owner], enabled: Boolean(owner), queryFn: () => readNativeBalance(source, owner as Address), refetchInterval: 20_000 })
  const destinationGas = useQuery({ queryKey: ['cctp-gas', destination.id, owner], enabled: Boolean(owner), queryFn: () => readNativeBalance(destination, owner as Address), refetchInterval: 20_000 })

  const recipientAddress = recipientCheck.ok ? recipientCheck.address : null
  const quoteKey = ['cctp-quote', source.id, destination.id, amount?.toString() ?? '', speed, forward, recipientAddress, owner]
  const quote = useQuery({
    queryKey: quoteKey,
    enabled: Boolean(env && owner && amount && amount > 0n && recipientAddress && source.id !== destination.id),
    queryFn: () => quoteTransfer(env as BridgeEnv, { source, destination, amount: amount as bigint, recipient: recipientAddress as Address, speed, forward }),
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: 1,
  })

  // Only ever expose a quote that was built for exactly what is on screen (route, amount, speed, recipient).
  const matchedQuote =
    quote.data &&
    amount !== null &&
    quote.data.request.source.id === source.id &&
    quote.data.request.destination.id === destination.id &&
    quote.data.request.amount === amount &&
    quote.data.request.speed === speed &&
    (quote.data.request.forward === true) === forward &&
    quote.data.request.recipient === recipientAddress
      ? quote.data
      : undefined

  const sourceFee = useQuery({
    queryKey: ['cctp-fee', ...quoteKey, matchedQuote?.approvalNeeded],
    enabled: Boolean(matchedQuote && owner && recipientAddress && amount),
    queryFn: () =>
      estimateSourceFee({
        source, destination, owner: owner as Address, recipient: recipientAddress as Address, amount: amount as bigint,
        approvalNeeded: Boolean(matchedQuote?.approvalNeeded), maxFee: matchedQuote?.maxFee ?? 0n, minFinalityThreshold: matchedQuote?.minFinalityThreshold ?? 2000, forward,
      }),
    staleTime: 20_000,
  })
  const mintFee = useQuery({ queryKey: ['cctp-mint-fee', destination.id], queryFn: () => estimateMintFee(destination), staleTime: 60_000 })

  /* -------------------------------- actions -------------------------------- */

  const run = useCallback(
    async (id: string, options: { stopBeforeMint?: boolean } = {}) => {
      if (!env || isRunning(id)) return
      setActiveId(id)
      setError(null)
      setNote('')
      try {
        await advanceTransfer({ ...env, stopBefore: options.stopBeforeMint ? 'mint' : undefined }, id)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'The transfer stopped. You can resume it from Bridge history.')
      } finally {
        setActiveId((current) => (current === id ? null : current))
        void balance.refetch()
        void destinationGas.refetch()
      }
    },
    [env, balance, destinationGas],
  )

  const start = useCallback(async () => {
    const current = matchedQuote
    if (!env || !current || !current.verdict.ok || activeId) return
    setError(null)
    try {
      const record = createTransferRecord(env, current)
      await run(record.id)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start the transfer.')
    }
  }, [env, matchedQuote, activeId, run])

  const resume = useCallback(
    async (id: string) => {
      if (!env || activeId) return
      const record = bridgeTracker.get(id)
      if (record?.failure) clearFailure(env, id)
      await run(id)
    },
    [env, activeId, run],
  )

  /**
   * Find an existing transfer from one hash (a saved message hash, the source transaction, or Circle's nonce) and
   * follow it. Reads real chain and Circle data only; the mint always waits for the user's click.
   */
  const track = useCallback(
    async (networkId: string, input: string) => {
      if (!env) {
        setTrackError('Connect your wallet first.')
        return
      }
      const network = findNetwork('mainnet', networkId)
      if (!network) {
        setTrackError('Choose the network the transfer was sent from.')
        return
      }
      setTracking(true)
      setTrackError(null)
      setTracked(null)
      try {
        const { transfer, how } = await trackByIdentifier(env, { source: network, input })
        setTracked({ id: transfer.id, how })
        const step = nextStep(transfer)
        if (!transfer.failure && !isRunning(transfer.id) && (step === 'await-burn' || step === 'attest' || step === 'forward' || step === 'mint')) void run(transfer.id, { stopBeforeMint: true })
      } catch (caught) {
        setTrackError(caught instanceof Error ? caught.message : 'Could not track that transfer.')
      } finally {
        setTracking(false)
      }
    },
    [env, run],
  )

  const clearTrack = useCallback(() => {
    setTracked(null)
    setTrackError(null)
  }, [])

  // After a refresh, keep following transfers that need no wallet (confirming the burn, waiting for Circle).
  // The mint always waits for the user's click, so loading the page never opens a wallet prompt on its own.
  useEffect(() => {
    if (!env) return
    const timer = setTimeout(() => {
      for (const item of mine) {
        if (autoStarted.current.has(item.id) || item.failure || item.recovery) continue
        const step = nextStep(item)
        if (step === 'await-burn' || step === 'attest' || step === 'forward') {
          autoStarted.current.add(item.id)
          void run(item.id, { stopBeforeMint: true })
        }
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [env, mine, run])

  const swapNetworks = useCallback(() => {
    setSourceId(destinationId)
    setDestinationId(sourceId)
    setSpeed('standard')
  }, [sourceId, destinationId])

  const selectSource = useCallback(
    (id: string) => {
      if (id === destinationId) setDestinationId(sourceId)
      setSourceId(id)
      setSpeed('standard')
    },
    [destinationId, sourceId],
  )
  const selectDestination = useCallback(
    (id: string) => {
      if (id === sourceId) setSourceId(destinationId)
      setDestinationId(id)
    },
    [destinationId, sourceId],
  )

  const busy = activeId !== null
  const customRecipientAddress = customRecipient !== null && isAddress(customRecipient.trim())

  return {
    networks: MAINNET_NETWORKS,
    source, destination, sourceId, destinationId, selectSource, selectDestination, swapNetworks,
    amountText, setAmountText: (value: string) => setAmountText(sanitizeUsdcInput(value)), amount,
    speed, setSpeed, forward, forwardChoice, setForward, customRecipient, setCustomRecipient, recipientCheck, customRecipientAddress,
    sourceValidation: sourceValidation.data, destinationValidation: destinationValidation.data,
    validating: sourceValidation.isLoading || destinationValidation.isLoading,
    balance: balance.data, balanceLoading: balance.isLoading, balanceError: balance.isError,
    sourceGas: sourceGas.data, destinationGas: destinationGas.data,
    quote: matchedQuote, quoting: quote.isFetching && !matchedQuote, quoteError: quote.error instanceof Error ? quote.error.message : null,
    sourceFee: sourceFee.data, sourceFeeLoading: sourceFee.isFetching && !sourceFee.data, sourceFeeFailed: sourceFee.isError,
    mintFee: mintFee.data, mintFeeLoading: mintFee.isFetching && !mintFee.data, mintFeeFailed: mintFee.isError,
    switching,
    transfers: mine, activeId, busy, note, error, setError,
    start, resume, track, tracking, trackError, tracked, clearTrack,
    connected: Boolean(owner), account: owner,
  }
}

export type CctpBridge = ReturnType<typeof useCctpBridge>
export type { BridgeTransfer }
