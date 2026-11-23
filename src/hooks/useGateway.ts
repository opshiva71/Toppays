import { useCallback, useMemo, useRef, useState, useSyncExternalStore, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { readNativeBalance } from '@/services/cctp/bridgeRuntime'
import { gatewayNetworks, type GatewayNetwork } from '@/services/gateway/gatewayConfig'
import { readAllowanceToWallet, readWalletUsdc, validateGatewayNetwork } from '@/services/gateway/gatewayChain'
import { parseUsdcAmount } from '@/services/gateway/gatewayProtocol'
import { createGatewaySigner, gatewayStore } from '@/services/gateway/gatewayRuntime'
import {
  GatewayError,
  QUOTE_MAX_AGE_MS,
  awaitCredit,
  createDeposit,
  isTransferRunnable,
  loadUnifiedBalance,
  quoteTransfer,
  runDeposit,
  runTransfer,
  submitTransfer,
  validateRecipient,
  type GatewayEnv,
  type GatewayQuote,
} from '@/services/gateway/gatewayService'
import type { GatewayDeposit, GatewayRecord, GatewayTransfer } from '@/services/gateway/gatewayTracker'

const ENVIRONMENT = 'mainnet' as const
/** Records being worked on right now, so a second click or a re-render never starts the same step twice. */
const running = new Set<string>()

/**
 * State and actions for the Gateway page. Everything shown comes from Circle's ledger, the Gateway contracts or a
 * saved, receipt-verified record. A deposit or transfer is only ever reported done by the service that verified it.
 */
/** `active` is true while the Gateway page is open: the live reads only run then, so other pages add no traffic. */
export function useGateway({ active = true }: { active?: boolean } = {}) {
  const { address, connector } = useAccount()
  const networks = useMemo(() => gatewayNetworks(ENVIRONMENT), [])
  const [depositId, setDepositId] = useState('arc')
  const [depositText, setDepositText] = useState('')
  const [destinationId, setDestinationId] = useState('base')
  const [transferText, setTransferText] = useState('')
  const [customRecipient, setCustomRecipient] = useState<string | null>(null)
  const [forwarder, setForwarder] = useState(false)
  const [note, setNote] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [quoteState, setQuoteState] = useState<{ quote?: GatewayQuote; loading: boolean; error?: string; key?: string }>({ loading: false })
  const quoteRun = useRef(0)

  const depositNetwork = networks.find((network) => network.id === depositId) as GatewayNetwork
  const destination = networks.find((network) => network.id === destinationId) as GatewayNetwork
  const depositAmount = parseUsdcAmount(depositText)
  const transferAmount = parseUsdcAmount(transferText)
  const owner = address

  const records = useSyncExternalStore(gatewayStore.subscribe, gatewayStore.getSnapshot)
  const mine = useMemo<GatewayRecord[]>(() => (owner ? records.filter((record) => record.environment === ENVIRONMENT && record.account === owner.toLowerCase()) : []), [records, owner])

  const env = useMemo<GatewayEnv | null>(() => {
    if (!owner || !connector) return null
    return { environment: ENVIRONMENT, signer: createGatewaySigner(connector, owner), store: gatewayStore, onProgress: setNote }
  }, [owner, connector])

  /* ------------------------------- live reads ------------------------------- */

  const overview = useQuery({
    queryKey: ['gateway-overview', owner],
    queryFn: () => loadUnifiedBalance(env as GatewayEnv, owner as NonNullable<typeof owner>),
    enabled: Boolean(env && owner) && active,
    refetchInterval: 20_000,
    staleTime: 10_000,
    retry: 1,
  })
  const depositValidation = useQuery({ queryKey: ['gateway-validate', depositId], queryFn: () => validateGatewayNetwork(depositNetwork), enabled: active, staleTime: 10 * 60_000, retry: 1 })
  const destinationValidation = useQuery({ queryKey: ['gateway-validate', destinationId], queryFn: () => validateGatewayNetwork(destination), enabled: active, staleTime: 10 * 60_000, retry: 1 })
  const arcValidation = useQuery({ queryKey: ['gateway-validate', 'arc'], queryFn: () => validateGatewayNetwork(networks.find((network) => network.id === 'arc') as GatewayNetwork), enabled: active, staleTime: 10 * 60_000, retry: 1 })
  const depositPre = useQuery({
    queryKey: ['gateway-deposit-pre', depositId, owner],
    queryFn: async () => {
      const [balance, allowance] = await Promise.all([readWalletUsdc(depositNetwork, owner as NonNullable<typeof owner>), readAllowanceToWallet(depositNetwork, owner as NonNullable<typeof owner>)])
      return { balance, allowance }
    },
    enabled: Boolean(owner) && active,
    refetchInterval: 15_000,
    retry: 1,
  })
  const destinationGas = useQuery({ queryKey: ['gateway-dest-gas', destinationId, owner], queryFn: () => readNativeBalance(destination, owner as NonNullable<typeof owner>), enabled: Boolean(owner) && active, refetchInterval: 30_000, retry: 1 })

  /* --------------------------------- quoting -------------------------------- */

  const credited = useMemo(() => new Map((overview.data?.domains ?? []).map((view) => [view.network.domain, view.credited ?? 0n])), [overview.data])
  const recipientText = customRecipient ?? owner ?? ''
  const recipientCheck = owner ? validateRecipient(recipientText, ENVIRONMENT) : ({ ok: false, message: 'Connect your wallet.' } as const)
  const quoteKey = `${destinationId}|${transferAmount?.toString() ?? ''}|${recipientText}|${forwarder}|${overview.data?.readAt ?? 0}`

  // Re-quote when the inputs (or the credited balances) change, after a short pause. A quote never outlives its inputs.
  useEffect(() => {
    if (!active || !env || !transferAmount || transferAmount <= 0n || !recipientCheck.ok || !overview.data?.circleReachable) return
    const run = ++quoteRun.current
    const timer = setTimeout(() => {
      setQuoteState((state) => ({ ...state, loading: true, error: undefined }))
      quoteTransfer(env, { destination, recipient: recipientText, amount: transferAmount, forwarder }, new Map(credited)).then(
        (quote) => run === quoteRun.current && setQuoteState({ quote, loading: false, key: quoteKey }),
        (caught: unknown) => run === quoteRun.current && setQuoteState({ loading: false, error: caught instanceof Error ? caught.message : 'Could not get a quote.', key: quoteKey }),
      )
    }, 600)
    return () => clearTimeout(timer)
  }, [active, env, destination, transferAmount, recipientText, recipientCheck.ok, forwarder, credited, overview.data?.circleReachable, quoteKey])

  // The quote shown must belong to the inputs on screen and be fresh.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [])
  const quote = quoteState.quote && quoteState.key === quoteKey && now - quoteState.quote.quotedAt < QUOTE_MAX_AGE_MS ? quoteState.quote : undefined
  const quoteStale = Boolean(quoteState.quote && quoteState.key === quoteKey && !quote)

  /* --------------------------------- actions -------------------------------- */

  const refresh = useCallback(() => {
    void overview.refetch()
    void depositPre.refetch()
    void destinationGas.refetch()
  }, [overview, depositPre, destinationGas])

  const guarded = useCallback(
    async (id: string, work: () => Promise<unknown>) => {
      if (running.has(id)) return
      running.add(id)
      setActiveId(id)
      setError(null)
      try {
        await work()
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Something went wrong.')
      } finally {
        running.delete(id)
        setActiveId((current) => (current === id ? null : current))
        setNote('')
        refresh()
      }
    },
    [refresh],
  )

  const deposit = useCallback(async () => {
    if (!env || !depositAmount || running.size > 0) return
    setError(null)
    let created: GatewayDeposit
    try {
      created = await createDeposit(env, { network: depositNetwork, amount: depositAmount })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start the deposit.')
      return
    }
    setDepositText('')
    await guarded(created.id, () => runDeposit(env, created.id))
  }, [env, depositAmount, depositNetwork, guarded])

  const transfer = useCallback(async () => {
    if (!env || !quote || running.size > 0) return
    setError(null)
    let saved: GatewayTransfer | undefined
    await guarded(`transfer-${quote.quotedAt}`, async () => {
      saved = await submitTransfer(env, quote)
      setActiveId(saved.id)
      running.add(saved.id)
      try {
        await runTransfer(env, saved.id)
      } finally {
        running.delete(saved.id)
      }
    })
    if (saved) setTransferText('')
  }, [env, quote, guarded])

  /** Continue a saved record from wherever it stands. Never repeats a transaction that already has a hash. */
  const resume = useCallback(
    async (id: string) => {
      const record = gatewayStore.get(id)
      if (!env || !record) return
      if (record.kind === 'deposit') await guarded(id, () => runDeposit(env, id))
      else await guarded(id, () => runTransfer(env, id))
    },
    [env, guarded],
  )

  // After a refresh, quietly keep following deposits waiting for credit and transfers Circle is forwarding.
  const resumed = useRef(new Set<string>())
  useEffect(() => {
    if (!env) return
    const timer = setTimeout(() => {
      for (const record of mine) {
        if (resumed.current.has(record.id) || running.has(record.id)) continue
        if (record.kind === 'deposit' && record.depositConfirmed && !record.creditedAt && !record.failure) {
          resumed.current.add(record.id)
          void guarded(record.id, () => awaitCredit(env, record.id))
        } else if (record.kind === 'transfer' && (record.status === 'forwarding' || (record.status === 'mint-pending' && record.mintTx))) {
          resumed.current.add(record.id)
          void guarded(record.id, () => runTransfer(env, record.id))
        }
      }
    }, 800)
    return () => clearTimeout(timer)
  }, [env, mine, guarded])

  const busy = activeId !== null
  const unfinished = mine.filter((record) => (record.kind === 'deposit' ? !record.creditedAt && !record.failure : isTransferRunnable(record))).length

  return {
    networks,
    connected: Boolean(owner),
    account: owner,
    // deposit
    depositNetwork, depositId, selectDeposit: setDepositId, depositText, setDepositText, depositAmount,
    depositPre: depositPre.data, depositPreLoading: depositPre.isLoading, depositPreFailed: depositPre.isError,
    depositValidation: depositValidation.data, depositValidating: depositValidation.isLoading,
    deposit,
    // transfer
    destination, destinationId, selectDestination: setDestinationId, transferText, setTransferText, transferAmount,
    customRecipient, setCustomRecipient, recipientCheck, forwarder, setForwarder,
    destinationValidation: destinationValidation.data, destinationValidating: destinationValidation.isLoading,
    destinationGas: destinationGas.data,
    quote, quoting: quoteState.loading, quoteError: quoteState.error, quoteStale,
    transfer,
    // balances and history
    overview: overview.data, overviewLoading: overview.isLoading, overviewError: overview.isError, refreshing: overview.isFetching,
    arcValidation: arcValidation.data, arcValidating: arcValidation.isLoading,
    records: mine, unfinished, resume,
    busy, activeId, note, error, setError, refresh,
  }
}

export type GatewayState = ReturnType<typeof useGateway>
export { GatewayError }
