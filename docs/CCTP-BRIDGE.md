# TopPay native USDC bridge (Circle CCTP V2)

TopPay's **Bridge** page moves native USDC between networks with Circle's Cross-Chain Transfer Protocol (CCTP) **V2**.
USDC is **burned** on the source network and **minted** natively on the destination. It does not use wrapped tokens
or a liquidity pool, so there is no slippage. Source: https://developers.circle.com/cctp

## Contracts (CCTP V2, identical on every network below)

| Contract | Address |
| --- | --- |
| TokenMessengerV2 | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` |
| MessageTransmitterV2 | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64` |
| TokenMinterV2 | `0xfd78EE919681417d192449715b2594ab58f5D002` |
| MessageV2 (library) | `0xec546b6B005471ECf012e5aF77FBeC07e0FD8f78` |

The app calls `TokenMessengerV2.depositForBurn` on the source and `MessageTransmitterV2.receiveMessage` on the
destination. These addresses are copied from Circle's published tables and re-checked against Circle's live docs and the
chains themselves by `bun run verify:cctp`. The attestation API is Circle's Iris (`https://iris-api.circle.com`).

## Networks

| Network | Chain ID | CCTP domain | USDC | Fast Transfer from here |
| --- | --- | --- | --- | --- |
| Arc | 5042 | 26 | `0x3600000000000000000000000000000000000000` | No |
| Ethereum | 1 | 0 | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | Yes |
| Base | 8453 | 6 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Yes |
| Arbitrum | 42161 | 3 | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` | Yes |
| OP Mainnet | 10 | 2 | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` | Yes |
| Polygon PoS | 137 | 7 | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | No |
| Avalanche | 43114 | 1 | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` | No |
| Unichain | 130 | 10 | `0x078D782b760474a361dDA0AF3839290b0EF57AD6` | Yes |
| World Chain | 480 | 14 | `0x79A02482A880bCe3F13E09da970dC34dB4cD24D1` | Yes |
| Sonic | 146 | 13 | `0x29219dd400f2Bf60E5a23d13Be72B486D4038894` | No |
| Ink | 57073 | 21 | `0x2D270e6886d130D724215A266106e6832161EAEd` | Yes |

Arc is domain 26. Circle lists Arc as supported for Standard Transfers as a source (about 1 second) and as a
destination. Fast Transfer is not offered from Arc, Polygon, Avalanche or Sonic because Circle says their standard
attestation is already fast. Linea is intentionally not offered: Circle documents 6 to 32 hours for its Standard
Transfers. Networks live in `src/services/cctp/cctpConfig.ts`; each is re-validated onchain before it can be used
(chain id, contract code, domain, TokenMessenger links, USDC symbol and decimals, burn limit). A network that fails is
disabled with a reason. To add one, add an entry, run `bun run verify:cctp`, and enable it only if every check passes.

## Transfer Details

The Bridge form stays minimal. Under the Standard / Fast selector, a **Transfer Details** section (collapsed by default, remembered for the browser session only) lists: You Send, Circle Protocol Fee, You Receive (Estimate), Network Fee on Source (Estimate), Fee to Receive on Destination (Estimate), Estimated Completion, Route and CCTP parameters, USDC Approval, Wallet status, and the slippage note. Every value is read from live state: the chain, Circle's fee API, or the network registry. "Free" appears only when Circle's own fee service quotes 0 for that route and speed; if it cannot be read the row says "Unavailable". Switching Standard and Fast re-quotes the route (finality threshold 2000 or 1000), the fee, the receive estimate and the completion time.

## Bridge History and Track an Existing Transfer

Both live under the form as separate sections that are **collapsed on a fresh session**. Each has its own Show / Hide button and remembers its own choice for the current browser tab only (`sessionStorage`); opening one never opens the other. While collapsed, a section is invisible and `inert`, so it cannot be tabbed into or read by a screen reader, and with `prefers-reduced-motion` the animation is off.

**Bridge History** lists the transfers saved on this device (real records only; an empty history says so). A compact card shows the route, date and time, speed, status, sent and received amounts and the action a transfer needs (Continue, Complete transfer, Retry mint, Resume tracking). Each card has its own **Details** toggle with the approval state, the burn, Circle's attestation, the destination mint, and copy and explorer buttons for the approval, source and destination transaction hashes and the CCTP message hash. Every state is derived from verified facts in the record (receipts, the attested message, the destination receipt), never from the UI.

**Track an Existing Transfer** takes one 32-byte hash and the source network, and looks it up in this order: (1) transfers saved on this device, matched by message hash, source transaction or Circle nonce; (2) the source transaction on that network, read from the chain (works on any device or browser); (3) Circle's event nonce through the attestation service. Circle's V2 service can be searched by transaction hash or nonce only, not by message hash, so a message hash from another device cannot be resolved; the not-found message says so and asks for the source transaction hash. An RPC or Circle outage is reported as an outage (nothing saved), never as "not found". A found transfer is followed read-only (burn confirmation, attestation, and whether the message was already executed); the mint always waits for the user's click. Circle's report of the destination mint transaction is only a hint: it is used only if the destination receipt proves the same nonce, recipient and amount.

## Workflow (every step is verified, nothing is assumed)

1. Connect the wallet and choose a route. The route is validated (distinct networks, Fast only where Circle offers it,
   the per-message burn limit read from TokenMinterV2, both networks pass the onchain checks).
2. Read the real USDC balance and allowance on the source network.
3. Approve **exactly** the transfer amount (never unlimited), only if the allowance is short.
4. Simulate and send `depositForBurn` (destination domain, recipient as bytes32, amount, USDC, no destination caller,
   `maxFee`, finality threshold: 2000 Standard, 1000 Fast). The hash is saved the moment the wallet returns it.
5. Wait for the source receipt. Decode `MessageSent` (official MessageTransmitterV2) and `DepositForBurn` (official
   TokenMessengerV2) from the logs, check they describe the same burn, and check amount, recipient, domains, token and
   sender against what you reviewed.
6. Poll Circle for the attestation (2s, then 5s, then 15s intervals, with rate-limit and outage handling and a timeout).
   Only a `complete` response is accepted. Circle's message must match your burn in every field except the ones Circle
   fills in (nonce, finality executed, fee executed, expiration).
7. Check the destination: if the message nonce is already used the transfer is NOT executed again; if the attestation
   expired it asks for a fresh one instead of sending a doomed mint.
8. Simulate and send `receiveMessage(message, attestation)` on the destination, switching the wallet there.
9. Require a successful receipt and the official `MintAndWithdraw` event for the official USDC and your recipient, and
   compare the recipient's USDC balance before and after. Only then is the transfer **Completed**.

Statuses: Awaiting Approval, Approval Confirmed, Source Transaction Pending, Source Transaction Confirmed, Waiting for
Circle Attestation, Attestation Completed, Destination Transaction Pending, Completed, Failed, Recovery Required.
"Recovery Required" is shown only when it is verified onchain that the USDC is burned and the message is still unused
(for example a reverted mint or an expired attestation). CCTP has no refunds: a burned transfer is always completed by
minting, so nothing is labeled "Refunded".

## Bridge history and recovery

Transfers are saved in this browser (`localStorage`, key `toppay.cctp.transfers.v1`): hashes, amounts, the public CCTP
message and Circle's public attestation. No keys or secrets. After a refresh the page re-reads the chain and keeps
following transfers that need no wallet (confirming the burn, waiting for Circle); the mint always waits for your click.
If you lose the record, paste the source transaction hash under **Track an existing transfer**: TopPay reads the receipt
from the chain, verifies it, and continues from the attestation.

## Security

- Official Circle contract addresses only, checked against Circle's docs and the live chains.
- No private keys, seed phrases or API secrets anywhere. Circle's attestation API is public and keyless with open CORS,
  so the browser calls it directly; there is no server route and nothing to hide. Its answers are never trusted blindly.
- Recipients are validated (checksum, not zero, not a protocol contract). Approvals are exact. Every transaction is
  simulated before the wallet opens. Status is derived from verified facts, never from the frontend alone.
- Duplicate protection: a burn with a recorded transaction is never sent twice, a message with a used nonce is never
  executed twice, and a running transfer cannot be started again.
- You need gas on both networks: the source (to approve and burn) and the destination (to mint; on Arc gas is USDC).
  If the destination has no gas, your USDC stays safe and you can complete the transfer later from Bridge history.

## Circle Forwarding Service ("Circle mints it")

By default you sign the mint on the destination network, which needs some of that network's gas token (on Arc, USDC). The **Completion** choice on the Bridge page lets you pick **Circle mints it** instead: the burn carries Circle's `cctp-forward` hook, Circle signs the attestation and submits the mint, and you need no gas on the destination.

- **Where it is available.** Only destinations Circle lists for the Forwarding Service in its supported-blockchains table. All 11 networks here are listed and `bun run verify:cctp` re-checks that column against Circle's live docs. If a destination is ever not listed the option is disabled with the reason.
- **Fee.** Circle's Iris fee API (`/v2/burn/USDC/fees/{src}/{dst}?forward=true`) returns a gas-based `forwardFee`. TopPay uses the `med` level Circle recommends and adds it to the protocol fee, so `maxFee` covers both. Measured on testnet, Circle collected the whole `maxFee`, so the receive estimate is `amount - maxFee`. If `maxFee` were too low Circle would run the transfer as Standard with forwarding, so a Fast transfer always includes the buffer.
- **Burn.** `depositForBurnWithHook(amount, domain, recipient, usdc, 0x0 destinationCaller, maxFee, finality, hookData)` with the 32-byte hook `0x636374702d666f72776172640000...00` (magic `cctp-forward`, version 0, no extra data). The destination caller stays empty, so Circle may mint.
- **Verification.** After the burn, TopPay checks the emitted message carries exactly that hook and an empty destination caller, then waits for Circle's attestation as usual. It does not trust Circle's reported mint: the transfer is marked complete only when the destination receipt shows this exact message nonce minted to this recipient with amount plus fee equal to the burn, and the recipient's USDC balance change is checked. If the chain shows the message used but Circle has not named the mint transaction, TopPay waits up to 45 seconds for it, then records "executed" without claiming a verified mint.
- **If forwarding fails.** If Circle reports a failed forward the transfer is not lost: the attestation stays valid, the record shows a note, and **Complete transfer** lets you mint yourself (you then need gas on the destination).
- **Status.** The stage "Circle mints on destination" shows "Circle is minting" until the receipt is verified; resuming after a refresh keeps waiting without any wallet prompt.
- **Not used.** CCTP "upfront fees" (`TokenMessengerWithFees`, signed quotes from the USDC Quote API) are not implemented: they need a signed quote service and are a separate design. Circle lists Arc and the other networks here as supporting them.

## Audit against Circle's current documentation

Last checked against developers.circle.com on 21 December 2026 (see its CCTP release notes):

- TokenMessengerV2, MessageTransmitterV2, TokenMinterV2, USDC addresses and domains for all 11 networks still match (`bun run verify:cctp`).
- Fast Transfer source availability per network still matches Circle's table (Arc, Avalanche, Polygon PoS and Sonic are Standard-only sources).
- Standard Transfers remain free; Fast Transfer fees come from the live fee API and allowance. Arc's Standard attestation is about 0.5 seconds in Circle's finality table.
- Circle moved its supported-blockchains page to `/crosschain-transfers/supported-blockchains.md`; the live check follows the new location.
- Circle added more CCTP networks (for example Linea, Monad, HyperEVM, Plasma, Sei, Solana, X Layer). They are intentionally not enabled here: each must pass TopPay's onchain validation before it is listed.

## Tests

| Command | What it does |
| --- | --- |
| `bun run test:cctp` | 52 offline tests: message codec and verification, API parsing and polling (outages, rate limits, timeouts), receipt decoding, tracker, route validation, duplicate protection, failure recovery, and the Forwarding Service (hook data, fees, burn call, receipt-proven mint, failure fallback). |
| `bun run verify:cctp` | Live and read-only: cross-checks all networks against Circle's docs, validates every network onchain, calls Circle's fee and allowance APIs, decodes real mainnet events, tests RPC fallback, reads a real quote. |
| `CCTP_TEST_KEY_FILE=<file> bun run e2e:cctp-testnet` | Real transfers on **testnets** (Arc Testnet and Base Sepolia, both directions) with a throwaway test key: approve, burn, attestation, mint, verification, duplicate checks. Refuses mainnet. Fund the key from https://faucet.circle.com. |

## Enabling live mainnet bridging

The bridge is live in the app. Nothing needs enabling except your own decision to use real funds:

1. Make sure your wallet has USDC on the source network and gas on both networks.
2. Start with a **small amount** (for example 1 USDC) on a short route such as Arc to Base.
3. Watch it reach **Completed**, then check the destination transaction on the explorer.
4. Only then move larger amounts. Transfers cannot be reversed.
