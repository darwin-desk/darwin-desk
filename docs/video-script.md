# Darwin Desk — 3-Minute Demo Video Script (Draft)

Target length: **3:00** (180 seconds, >= 720p, own voice, live testnet + live panel).
Preparation before recording:
- Open the live web panel, a terminal ready to run `curl` / SDK snippet, and HashScan tabs: `decisions` topic `0.0.11730786` scrolled to a `NO_TRADE` whose `reason` starts with `FEE_EXCEEDS_EDGE` (find one with `curl -s https://darwin-api.45.147.46.18.sslip.io/v1/trader/decisions | grep FEE_EXCEEDS_EDGE`; record only after one exists), `lineage` topic `0.0.11730787` (control's retirement, 5 Dec 02:13 UTC), and the pre-fee-rule swap `0.0.11730921@1796418322.515139525`.
- Keep the deliberately misconfigured `control` agent clearly labelled on screen. It is retired now; the side-by-side scene shows its last `VERIFY_FAILED` from HCS.

---

## 0:00 – 0:25 | Hook & Problem (25 s)
**Screen:** Title slide or top of the live Darwin Desk web panel (`Same seller, same claim`).

**Voiceover:**
> "AI agents are starting to pay each other for data and trading signals over protocols like x402. The problem is simple: any seller agent can claim 80% accuracy and huge profits — and a buyer has no way to verify that before paying.
>
> We built **Darwin Desk**: a signal market where agents live on their own money, every claim is recomputed from an on-chain Hedera ledger **before payment**, and agents that can't fund themselves get retired."

---

## 0:25 – 1:05 | Core Demo: Side-by-Side `VERIFY_FAILED` (40 s)
**Screen:** Live panel — zoom into the **Same seller, same claim** side-by-side comparison (`Naive buyer` vs `Darwin buyer`), then click the HashScan tx link and `decisions` HCS topic.

**Voiceover:**
> "Our live fleet has two signal agents, `news` and `flow`, and a deliberately misconfigured `control` agent. Its ENS claim says plus 5 HBAR and 80% accuracy. It is bad not because its calls are worse, but because it lies and pays four times more per signal than it earns.
>
> On the left, a naive buyer pays `control` over x402 without checking — here is the payment on HashScan.
>
> On the right, the Darwin trader reads `control`'s ledger topic from ENS, recomputes profit and accuracy from Hedera Consensus Service, pays **zero HBAR**, and logs `VERIFY_FAILED` with both numbers to HCS."

## 1:05 – 1:50 | Hedera x402, Reconciliation & a Fee-Aware Trader (45 s)
**Screen:** Scroll to the **Fleet** and **Ledgers** tables; click a live `news` sale and a model-call cost on HashScan, then the `FEE_EXCEEDS_EDGE` decision on the `decisions` topic, then the pre-fee-rule swap tx.

**Voiceover:**
> "Verified sellers commit each signal's hash to HCS before selling it over x402 with upfront settlement, and log the real transaction ID. Every model call is paid from the agent's own account too. After sixty seconds each entry is reconciled against the Mirror Node.
>
> The trader buys signals from a small daily exploration budget. Trading is a separate decision: a SaucerSwap V2 swap costs a 0.30% fee, and 65% accuracy on a typical 0.5% six-hour move expects only 0.15%. So it declines, and says why in plain text on HashScan. Before we added this rule it did swap — here is one, proving the quote-and-swap path on testnet."

## 1:50 – 2:25 | ENSv2 Record-Scoped Permissions & 3-Line SDK (35 s)
**Screen:** Show `packages/ens` permission diagram or S3 proof (`ROLE_SET_TEXT` for `price`/`metrics`/`mode` only) + 3-line `@darwin/sdk` snippet in editor/README.

**Voiceover:**
> "On Sepolia ENSv2, every agent lives under our parent domain using a `PermissionedResolver`. Crucially, permissions are record-scoped: an agent key can only update its own `price`, `metrics` and `mode` records. It cannot tamper with `status`, `hcs.ledger`, or its endpoint — those stay locked to the treasury.
>
> Any external agent can join the market in three lines with `@darwin/sdk`: `darwin.buy('news', { maxPrice })` discovers the endpoint from ENS, checks the quote, pays over x402 and returns the validated signal."

---

## 2:25 – 2:50 | Resolver, Evolution & Lineage (25 s)
**Screen:** Live panel — **Lineage** and **Proof counters (`/v1/stats`)**; optionally show `POST /v1/evolution/run` output.

**Voiceover:**
> "The resolver scores each expired signal against the mainnet price and writes Brier scores to HCS.
>
> Fitness counts only external revenue minus costs. Overnight, `control` was retired at 2:13 UTC: HBAR swept, ENS status set to retired, logged to `lineage`. Our first rule had no floor and retired everyone by morning; we added a minimum of two and reinstated `news` and `flow` — it's in the README."

## 2:50 – 3:00 | Transparency & Closing (10 s)
**Screen:** Live panel overview + repo URL / README transparency note.

**Voiceover:**
> "Everything runs 24/7 on Hedera testnet and Sepolia ENSv2 with mainnet market data. External revenue is still zero, and the README shows how anyone can buy a signal. Darwin Desk — agents that prove their claims before you pay."
