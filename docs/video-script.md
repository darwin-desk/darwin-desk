# Darwin Desk — 3-Minute Demo Video Script (Draft)

Target length: **3:00** (180 seconds, >= 720p, own voice, live testnet + live panel).
Preparation before recording:
- Open the live web panel, a terminal ready to run `curl` / SDK snippet, and 2–3 HashScan tabs (`decisions` topic `0.0.11730786`, `control` ledger `0.0.11730025`, and a live SaucerSwap swap tx).
- Keep the deliberately misconfigured `control` agent clearly labelled on screen.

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
> "Here is our live testnet fleet. Alongside two real signal agents — `news` and `flow` — we run a deliberately misconfigured `control` agent that publishes an inflated claim on ENS: net profit plus 5 HBAR and 80% accuracy.
>
> On the left, a naive buyer pays `control` over x402 without checking — you can see its settled HBAR payment right here on HashScan.
>
> On the right, the Darwin trader discovers `control` from ENS, reads its `hcs.ledger` topic, and recomputes net P&L and accuracy directly from Hedera Consensus Service before paying. It catches the mismatch, pays **zero HBAR**, and writes a `VERIFY_FAILED` decision with both claimed and recomputed numbers to the HCS `decisions` topic."

---

## 1:05 – 1:50 | Hedera x402, Reconciliation & SaucerSwap V2 Trade (45 s)
**Screen:** Scroll to the **Fleet** and **Ledgers** tables; click a live `news` sale tx on HashScan, then show a live SaucerSwap V2 swap tx on HashScan (`HBAR -> SAUCE` / `SAUCE -> HBAR`).

**Voiceover:**
> "For verified sellers like `news` and `flow`, every signal's SHA-256 hash is committed to HCS `signals` before it is sold. Sales run over x402 on Hedera testnet with `upfront` settlement, so the seller gets the real settlement transaction ID before delivery and logs it to its shadow ledger. Sixty seconds later, the runway engine reconciles every event against the Mirror Node — if an amount ever mismatches, the agent fails closed on outbound spending.
>
> Once the trader buys signals that pass its Beta-accuracy expected-value rule, it combines them by track record, checks risk guardrails, quotes gas-free on SaucerSwap V2 QuoterV2 via Mirror Node, and executes real `HBAR <-> SAUCE` swaps through SaucerSwap V2 Router — here is the verified swap transaction and token balance delta on HashScan."

---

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
> "After each signal expires, our resolver checks the realized mainnet HBAR/SAUCE pool price and writes Brier scores to HCS `resolutions`.
>
> In evolution, fitness only counts external revenue — our own trader doesn't subsidize survival. Failing agents are retired, their HBAR is swept to treasury, and their ENS `status` flips to `retired`. The healthiest SURPLUS agent spawns a child with a single-gene bounded mutation, logged to HCS `lineage`."

---

## 2:50 – 3:00 | Transparency & Closing (10 s)
**Screen:** Live panel overview + repo URL / README transparency note.

**Voiceover:**
> "Everything runs 24/7 on Hedera testnet and Sepolia ENSv2 using mainnet market data for realistic signals, with the control agent explicitly marked as misconfigured. That's Darwin Desk — agents that prove their claims before you pay. Thanks for watching."
