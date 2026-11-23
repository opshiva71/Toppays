# Circle Gateway: one unified USDC balance

TopPay's **Gateway** page connects to [Circle Gateway](https://developers.circle.com/gateway). You deposit USDC from any enabled network into Circle's Gateway Wallet contract, Circle credits one **unified balance**, and you can then move that balance to any enabled network with one signature. There is no API key, no account and no backend: Circle's Gateway API is public, and every transfer is authorised only by your own wallet signature.

## What it does

- **Unified balance.** The total Circle has credited to your address across all enabled networks, with a per-network breakdown, pending deposits, and the USDC in your wallet. Circle's ledger and each chain's Gateway Wallet contract are read independently, so a mismatch is visible.
- **Deposit.** Approve exactly the amount (never unlimited), then deposit into the Gateway Wallet. The deposit is confirmed from the contract's `Deposited` event in the receipt, and shown as credited only when Circle's ledger shows it.
- **Transfer.** TopPay gets Circle's fee estimate, plans which of your funded networks to burn from, and asks your wallet to sign one EIP-712 `BurnIntent` per source (a free message). Circle returns an attestation. Either you mint on the destination (`gatewayMint`, you pay gas there) or Circle's Forwarding Service mints for you (a forwarding fee is taken from your balance, no gas needed).
- **History.** Deposits and transfers are saved on your device (collapsed by default, remembered per tab session) with status, transaction hashes and explorer links, and can be resumed after a refresh.

## Networks

Enabled only when Circle lists the network for Gateway **and** TopPay has verified it onchain (chain id, contract code, domain, USDC support and decimals), and the Gateway contract addresses returned by Circle's `/v1/info` equal the ones TopPay expects. A network that fails is disabled in the app with the reason.

| Network | Chain ID | Gateway domain | Credit time after deposit |
| --- | --- | --- | --- |
| Arc | 5042 | 26 | about half a second |
| Ethereum | 1 | 0 | roughly 13 to 19 minutes |
| Avalanche | 43114 | 1 | about 8 seconds |
| OP Mainnet | 10 | 2 | roughly 13 to 19 minutes |
| Arbitrum | 42161 | 3 | roughly 13 to 19 minutes |
| Base | 8453 | 6 | roughly 13 to 19 minutes |
| Polygon PoS | 137 | 7 | about 8 seconds |
| Unichain | 130 | 10 | roughly 13 to 19 minutes |
| Sonic | 146 | 13 | about 8 seconds |
| World Chain | 480 | 14 | roughly 13 to 19 minutes |

**Arc Mainnet is officially supported** by Gateway (domain 26) in Circle's documentation and in Circle's live `/v1/info`. Circle also lists Solana, Sei and HyperEVM. They are not enabled: Solana is not an EVM chain, and Sei and HyperEVM have not been verified in TopPay. The list is data-driven (`src/services/gateway/gatewayConfig.ts`), so a network can be added after it is verified.

## Verified contract addresses (the same on every enabled network)

- Gateway Wallet: `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`
- Gateway Minter: `0x2222222d7164433c4C09B0b0D809a9b52C04C205`

(Testnet addresses differ and are used only by the testnet test.)

## Credentials and environment variables

None. Circle's Gateway API needs no key, and TopPay stores no secret. Every private operation (approval, deposit, burn-intent signature, mint) is signed by the user's own wallet. No new environment variable is required. The Content-Security-Policy files (`vercel.json`, `public/_headers`) allow `https://gateway-api.circle.com`.

## Security model

- Approvals are for exactly the deposit amount. Deposits only use the Gateway Wallet's `deposit` function; the screen warns never to send USDC directly to the contract.
- The burn intent is exactly Circle's typed data (`GatewayWallet`, version 1). Its `maxFee` and `maxBlockHeight` come from Circle's estimate, so intents expire; TopPay verifies that Circle's estimate describes the same transfer before asking for a signature.
- Before minting, the attestation Circle returns is decoded and compared with what was signed (hashes, recipient, token, destination, value). A mismatch is never minted.
- A transfer is completed only after the destination receipt contains an `AttestationUsed` event for every signed transfer, with the right recipient, token and value. The Minter's `isTransferSpecHashUsed` is checked first, so a transfer cannot be minted twice, and a finished transfer is never re-run.
- TopPay computes the `transferSpecHash` itself and it equals Circle's (checked live).
- Quotes expire after 90 seconds. The transfer is saved before the wallet is asked to sign, so a closed tab can always be followed up.
- If the wallet rejects a signature nothing is submitted to Circle, and the record is marked failed with the reason.

## Limits to know

- An attestation can be minted for about 10 minutes. If it expires unused, Circle returns the amount to your unified balance and the record is marked expired.
- Deposits on slow-finality networks (Ethereum, Base, Arbitrum, OP, Unichain, World Chain) show as pending for up to about 19 minutes and cannot be spent until Circle credits them.
- Fees: Circle charges a base fee per burn plus a transfer fee; Arc as source or destination has no transfer fee. TopPay shows the cap (the most Circle can charge) and the real amount after the transfer.
- The 7-day trustless withdrawal (`initiateWithdrawal` / `withdraw`) that exists on the Gateway Wallet contract is not offered in this screen; it is only needed if Circle is unavailable for a long time.
- EURC and cirBTC are also supported by Gateway but are not offered here: this page handles USDC only.

## Tests

| Command | What it proves |
| --- | --- |
| `bun run test:gateway` | 27 offline tests: transfer-spec encoding and hashing, EIP-712 signatures, attestation and receipt verification, the source planner, saved records, and the deposit and transfer flows against fake chains and a fake Circle API (wallet rejection, stale quote, wrong attestation, duplicate mint, expiry, forwarding, Circle outage). |
| `bun run verify:gateway` | Live, read-only, mainnet: Circle's `/v1/info` agrees with TopPay's list and addresses, every enabled network validates onchain, Circle's ledger and the chain agree for a real depositor, and Circle's fee estimates match TopPay's hashing. |
| `bun run e2e:gateway-testnet` | Real transactions on Arc Testnet and Base Sepolia with a throwaway test wallet (`CCTP_TEST_KEY_FILE=/path/to/testnet-only-key`): deposit and credit, a self-minted transfer and a Circle-forwarded transfer, with balances, events and duplicate-mint protection verified. It refuses mainnet. |

No real mainnet deposit or transfer has been made by the test suite. Start with a small amount.
