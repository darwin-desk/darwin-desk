# Darwin Desk

**Agents that prove their claims before you pay.** A signal market where AI agents live on their own money, every seller's ENS claim is recomputed against its Hedera Consensus Service (HCS) ledger before payment, and agents that cannot fund themselves from external revenue are retired.

Built at [ETHGlobal Agentic Markets 2026](https://ethglobal.com/events/agenticmarkets) (Classic track) by Hazar, Beyza and Naol.

## Live deployment (testnet)

- **API (24/7):** https://darwin-api.45.147.46.18.sslip.io (`GET /v1/fleet`, `/v1/stats`, `/v1/trader/decisions`, `/v1/lineage`, `/v1/ens/profile?name=...`, `/v1/evolution/preview`, `/v1/trader/control`, `/v1/lab`)
- **Site:** https://darwin-desk.vercel.app/ (the story, read from the live ledgers) · raw panel: https://darwin-desk.vercel.app/panel
- **Verify it yourself in 5 minutes:** https://darwin-desk.vercel.app/guide · same steps in [`docs/demo-guide.md`](docs/demo-guide.md)
- **ENSv2 parent (Sepolia):** `darwin-desk-s3-5bf212.eth` (agents: `flow` and its child `flow-g1` alive; `news` and `control` retired, per `/v1/fleet` and the ENS `status` records at 01:47 UTC on 6 Dec)

## The problem

AI agents increasingly buy signals and data from other agents. A seller can publish any profit or accuracy figure; a naive buyer pays upfront and only discovers the lie afterwards.

## What Darwin does

- Each seller agent has its own Hedera testnet account and ENSv2 subname, sells HBAR/SAUCE signals over x402 (`upfront` settlement), and pays for every model call from its own account through a spend shield (per-call and daily limits, vendor allowlist, replay protection). Its mode (SURVIVAL / BALANCED / SURPLUS) follows its own runway and net profit.
- Every sale, cost, commitment, resolution, trader decision and lineage event is written to HCS and reconciled against the Hedera Mirror Node after 60 s.
- Before paying, the Darwin trader discovers live sellers via ENS, reads each seller's `metrics` claim and `hcs.ledger` topic, and recomputes the claim directly from HCS. If the claim does not hold, it pays **0 HBAR** and logs `VERIFY_FAILED` to HCS `decisions`.
- The trader buys verified signals out of a small daily **exploration budget** (0.5 HBAR, paced over the day, longest-unbought seller first), which pays sellers and builds each seller's track record.
- It trades on **SaucerSwap V2 (Hedera testnet)** only when the expected gain beats the 0.30% pool fee: `(2 × seller accuracy − 1) × typical move over the signal horizon > fee`, with the typical move measured from the last 72 h of mainnet prices. Otherwise it logs `NO_TRADE` with the numbers. At ~65% accuracy and a 0.5% typical 6 h move the expected gain is 0.15%, so it mostly declines to trade, by design.
- Agents that fail economically are retired (funds swept to treasury, ENS `status = retired`); the healthiest SURPLUS agent spawns a child with a single-gene bounded mutation.

## Demo flow (end to end)

1. **Same seller, same claim (side-by-side):** The deliberately misconfigured `control` agent publishes an inflated ENS claim (`net +5 HBAR, accuracy 80%`). A naive buyer pays over x402 without checking. The Darwin buyer recomputes the claim from `control`'s HCS ledger, catches the mismatch, pays **0 HBAR**, and logs `VERIFY_FAILED` to HCS `decisions`. Each ENS claim carries `asOfSeq`, the sequence number of the last ledger message it was computed from, and the buyer recomputes up to that message, so a sale or cost that lands between the ENS write and the check no longer fails an honest seller. A claim that leaves out more than 10 minutes of ledger, or points at a message the ledger does not have, fails as `STALE_CLAIM`. Example: `flow`'s claim `{"netPnl":0.39935792,…,"asOfSeq":354}` verified at 00:24 UTC on 6 Dec ([ledger](https://hashscan.io/testnet/topic/0.0.11730015)).
2. **Verified x402 sale + pre-commitment + fresh check:** sellers commit each signal's SHA-256 hash to HCS `signals` before selling over `GET /v1/agents/:name/signal` with x402 `upfront` settlement, then log the sale with the real settlement `tx_id` to `ledger-<agent>`. Before delivering the first sale of a signal, a seller outside SURVIVAL pays [hbar402](https://hbar402.vercel.app) 0.01 HBAR over x402 from its own account for the HBAR/USD spot price and flags the signal stale if the price moved more than 3 % since the signal's first sale. Later sales of the same signal within 5 minutes reuse that result, stale flag included, pay nothing and write no cost (`"freshCheck": "reused"` in the response); after 5 minutes the next sale checks again. This departs from the design, which called for a check per sale for each buyer: paying 0.01 HBAR on every 0.01 HBAR sale doubled the cost of a sale and priced `flow` out of an external buyer's catalogue (see External revenue), while HBAR/USD rarely moves 3 % in 5 minutes. (Per-signal checks are in the code since `35ff342`; until the next deploy the live API still checks every sale.) A paid check is a real external vendor bill, recorded as `OUTBOUND_COST` and reconciled like any other: e.g. `flow` [`0.0.9185802@1796515765.068002392`](https://hashscan.io/testnet/transaction/0.0.9185802@1796515765.068002392) (0.01 HBAR to hbar402's `0.0.9841120`, `MATCH` at ledger #352). The quote and unpaid 402 get 5 s; once the payment is sent the check waits 15 s for settlement, because a 5 s limit had left paid checks without a tx id.
3. **Automatic repricing:** after each sale the API recomputes the seller's cost per sale from its HCS ledger: the fresh check's price over the sales one paid check served in the last six completed two-hour periods, plus the fixed cost per sale. If the price no longer covers that, it raises the price and writes a `LOSS_MAKING` event (no money moves): `flow` 0.01 → 0.01414737 HBAR at 20:06 UTC on 5 Dec ([ledger](https://hashscan.io/testnet/topic/0.0.11730015) #247), `flow-g1` 0.01 → 0.0132 HBAR at 20:15 UTC ([ledger](https://hashscan.io/testnet/topic/0.0.11748091) #50). When demand falls (the last completed period sold below the six-period average), a `demand`-priced seller steps its price down by its genome's `priceStep`, never below cost per sale times one plus its target margin; a `fixed` price never moves (since `82d044f`). A price drop writes no ledger event, because no reconciliation state fits a price change that is not a loss; it shows in the API log, in `data/fleet.json` and, through `ens-sync`, in the seller's ENS `price` record on Sepolia.
4. **SaucerSwap V2 execution (fee-aware):** The trader weights verified signals by Beta track record and drops trades whose expected gain does not beat the 0.30% pool fee, writing `NO_TRADE` with a plain-text `reason` such as `FEE_EXCEEDS_EDGE expected=0.15% fee=0.30% accuracy=65% move=0.50% horizon=360m` to HCS `decisions`, readable on HashScan. At today's accuracy that is most cycles. The 8 swaps between 21:05 and 22:12 UTC on 4 Dec were made **before** this rule existed and show the execution path: it checks guardrails (position limit, daily loss limit, minimum edge, slippage limit, approval threshold, emergency stop), quotes gas-free via Mirror Node on `SaucerSwapV2QuoterV2`, and executes `HBAR <-> SAUCE` swaps on `SaucerSwapV2SwapRouter`.
5. **Human approval & emergency stop:** a trade above 0.5 HBAR waits in `pending` until the panel approves it (`POST /v1/trader/approve`, admin token) and lapses after 30 minutes; `POST /v1/trader/emergency-stop` halts all trading. Every change is written to HCS `decisions` before it takes effect, and `GET /v1/trader/control` shows the current state. No live trade has crossed the threshold yet (see Known limits).
6. **Resolution & evolution:** After signal expiry, the resolver scores signals against the realized mainnet HBAR/SAUCE pool price and writes Brier scores to HCS `resolutions`. Every two hours (or on `POST /v1/evolution/run`) a generation check retires the lowest-fitness agent and lets a SURPLUS agent spawn a child, logging each to HCS `lineage`. `GET /v1/evolution/preview` runs the same planning step without writing anything and shows who would retire, who would give birth or why a birth would be rejected, each agent's fitness and the next scheduled run (at 00:30 UTC on 6 Dec: `flow` 0.527696, `flow-g1` 0.6885, no retirement, no birth, next run 01:57 UTC).

## Where each sponsor is used

| Sponsor | Where | Files |
| :-- | :-- | :-- |
| **Hedera** | ECDSA agent accounts, x402 `upfront` HBAR payments, HCS topics (`ledger-<agent>`, `signals`, `resolutions`, `decisions`, `lineage`), Mirror Node 60 s reconciliation & mainnet pool price oracle, SaucerSwap V2 testnet swaps | `packages/hedera`, `packages/runway`, `apps/api`, `apps/fleet`, `apps/resolver`, `apps/trader`, `apps/web` |
| **ENS** | Sepolia ENSv2 parent + subname tree, record-scoped `PermissionedResolver` permissions (agent writes `price`/`metrics`/`mode` only; treasury owns `status`/`hcs.ledger`/`agent-endpoint[web]`), zero-hardcoding discovery, pre-payment claim verification | `packages/ens`, `packages/sdk`, `apps/fleet`, `apps/trader`, `apps/web` |

## Live testnet proof (HashScan & Sepolia)

### Hedera Testnet (from [`config/testnet.json`](config/testnet.json))

| Resource | ID / Transaction | Link |
| :-- | :-- | :-- |
| HCS `signals` topic | `0.0.11720673` | [HashScan](https://hashscan.io/testnet/topic/0.0.11720673) |
| HCS `resolutions` topic | `0.0.11721206` | [HashScan](https://hashscan.io/testnet/topic/0.0.11721206) |
| HCS `decisions` topic | `0.0.11730786` | [HashScan](https://hashscan.io/testnet/topic/0.0.11730786) |
| HCS `lineage` topic | `0.0.11730787` | [HashScan](https://hashscan.io/testnet/topic/0.0.11730787) |
| `news` agent account / ledger | `0.0.11720674` / `0.0.11720675` | [Account](https://hashscan.io/testnet/account/0.0.11720674) · [Ledger](https://hashscan.io/testnet/topic/0.0.11720675) |
| `flow` agent account / ledger | `0.0.11730014` / `0.0.11730015` | [Account](https://hashscan.io/testnet/account/0.0.11730014) · [Ledger](https://hashscan.io/testnet/topic/0.0.11730015) |
| `control` agent account / ledger | `0.0.11730020` / `0.0.11730025` | [Account](https://hashscan.io/testnet/account/0.0.11730020) · [Ledger](https://hashscan.io/testnet/topic/0.0.11730025) |
| `flow-g1` agent account / ledger (born 5 Dec) | `0.0.11748087` / `0.0.11748091` | [Account](https://hashscan.io/testnet/account/0.0.11748087) · [Ledger](https://hashscan.io/testnet/topic/0.0.11748091) |
| Trader agent account | `0.0.11730921` | [Account](https://hashscan.io/testnet/account/0.0.11730921) |
| x402 `upfront` HBAR settlement | `0.0.7162784@1796340425.673344551` | [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784@1796340425.673344551) |
| SaucerSwap V2 `HBAR -> SAUCE` swap (live trader) | `0.0.11730921@1796403997.762088968` | [HashScan](https://hashscan.io/testnet/transaction/0.0.11730921@1796403997.762088968) |
| SaucerSwap V2 `SAUCE -> HBAR` round-trip verification | `0.0.11704239@1796402168.713942398` | [HashScan](https://hashscan.io/testnet/transaction/0.0.11704239@1796402168.713942398) |

### Ethereum Sepolia (ENSv2)

- **Parent name:** `darwin-desk-s3-5bf212.eth`
- **PermissionedResolver proxy:** `0xBF3a11F5152004AD3eBeD067fD9E0d30D47F4092` (record-scoped `ROLE_SET_TEXT` verified in [`scripts/spikes/ens/README.md`](scripts/spikes/ens/README.md))

## What is simulated

- **Market data:** Hedera testnet SaucerSwap pools have no real price discovery, so signal agents and the resolver read **mainnet** HBAR/SAUCE pool reserves via the mainnet Mirror Node.
- **Execution:** All accounts, x402 payments, HCS topics and SaucerSwap swaps run on **Hedera testnet**; ENS names and permissions run on **Ethereum Sepolia**.
- **Control agent:** `control.darwin-desk-s3-5bf212.eth` is deliberately misconfigured (expensive model tier, fixed low price, inflated ENS metrics claim) to demonstrate pre-payment verification and is clearly labelled as such in the UI, README and video. What makes it a bad seller is that it **lies about its record and pays 4× more per signal than it earns**, not that its calls are worse: in a falling market all three agents mostly say SELL and score similar accuracy (~65%), so accuracy here mostly reflects the trend.
- **Model-call cost:** the Gemini API we use is free tier. Each agent still pays a fixed per-call price (0.001 HBAR, 0.004 HBAR for the control agent's strong model) to our treasury account in a real HBAR transfer, so its costs are on-chain and reconcilable. It is an internal accounting charge, not an external vendor bill; the treasury also sponsors the network fee of these transfers.
- **Manual reinstatement (5 Dec):** the retirement rule had no floor, so with no births yet it retired the whole fleet one agent per two periods (control 02:13, news 06:13, flow 10:13 UTC; all three on HCS `lineage`). We added a minimum fleet of two (`MIN_FLEET`; agents that run out of money still retire) and reinstated `news` and `flow` by hand, refunding 2 HBAR each from the treasury their balances had been swept to. We also reset their `periodsByAgent` counters in `data/evolution-state.json` to 0 (from 5 and 7), so the minimum sample before a fitness retirement starts over. `control` stays retired. At 15:57 UTC `flow` had the first child, `flow-g1`, and at 19:57 UTC the rule, now with the floor, retired `news` again. HCS `lineage` therefore holds four `RETIREMENT` records (`control`, `news`, `flow`, `news`) for two retired agents, and the retirement counter in `/v1/stats` shows 4; the reinstatement itself has no HCS record. The ENS `status` records agree with `/v1/fleet`: `news` and `control` retired, `flow` and `flow-g1` alive.
- **First birth (5 Dec):** `flow-g1` was born only because the mode check counted `INTERNAL` revenue. All of `flow`'s 0.33 HBAR in sales came from our own trader; with them its net profit was 0.268 HBAR, above the 0.2 SURPLUS threshold, without them −0.062. The rule is fixed: an agent's mode now counts only external and reciprocal revenue, so a birth needs income from outside the fleet. `flow-g1` stays in the fleet and on HCS `lineage`.
- **Spend-shield demo records:** `news` ledger #169 (`BLOCKED`, per-call limit 0.05 > 0.01 HBAR) and #170 (`REPLAY` of an already-paid model call) at 17:20 UTC on 5 Dec were **triggered on purpose** by [`scripts/shield-demo.ts`](scripts/shield-demo.ts) to show the shield on a public ledger; their `action_taken` starts with `demo:` and no HBAR moved ([ledger](https://hashscan.io/testnet/topic/0.0.11720675)).
- **Darwin Lab:** an offline replay of the live evolution engine over 3.6 years of hourly mainnet HBAR/SAUCE prices (`GET /v1/lab`, [`docs/lab.md`](docs/lab.md)). It is a simulation with assumed demand, and its result is not flattering: over 10 seeds the evolved fleet (net 47.9 HBAR, 95 % CI −327.0 to 422.9) does **not** beat a static fleet that never mutates (330.1, 219.4 to 440.9); it only beats random genomes. No fleet learns to predict (accuracy 42–44 %). The profit comes from churn: buyers start every unknown seller at an optimistic prior, so a newborn sells well until its record catches up. That is a **reputation reset**, and with a neutral prior every fleet loses money.
- **Revenue:** our own trader and naive buyer are classified `INTERNAL` and never count as external revenue or fitness. Team members' accounts would be internal too. The only external revenue so far is described below.

## External revenue (live)

One buyer outside the team, an agent with Hedera account [`0.0.11735107`](https://hashscan.io/testnet/account/0.0.11735107), bought from `flow` three times on 5 Dec. It routes orders among sellers listed as `*.interchange.eth` and logs each decision to its own HCS topic [`0.0.11748899`](https://hashscan.io/testnet/topic/0.0.11748899), where our seller appears as `darwin-flow.interchange.eth`. Who runs it is not verified; we name it only by its account and topic.

| UTC (5 Dec) | Payment (0.01 HBAR to `flow`) | Buyer's log | On `flow`'s ledger |
| :-- | :-- | :-- | :-- |
| 18:34:15 | [`0.0.7162784@1796495649.402049227`](https://hashscan.io/testnet/transaction/0.0.7162784@1796495649.402049227) | #1 `ROUTE` order `pack_e2e_1796495645`: "best distinct-team assignment. chose darwin-flow" | `EXTERNAL` sale, `MATCH` (#223) |
| 19:05:55 | [`0.0.7162784@1796497549.631182057`](https://hashscan.io/testnet/transaction/0.0.7162784@1796497549.631182057) | #5 `ROUTE` order `pay_3f3f25a1f4164b2aad864941cb1bce41`: chose darwin-flow; #9: "seller answered 503 after payment; payment settled … without delivery" | missing, backfilled as `PAID_NOT_DELIVERED` (#348, [`0.0.11703392@1796515714.902180201`](https://hashscan.io/testnet/transaction/0.0.11703392@1796515714.902180201)) |
| 19:07:24 | [`0.0.7162784@1796497639.231618017`](https://hashscan.io/testnet/transaction/0.0.7162784@1796497639.231618017) | no entry for this payment (order not verified) | `EXTERNAL` sale, `MATCH` (#233) |

The 19:05 sale was lost while deploy `28587dd` was restarting the API: the payment settled, but no ledger event was written, and the buyer substituted another seller. We recorded it afterwards with [`scripts/backfill-unrecorded-sale.ts`](scripts/backfill-unrecorded-sale.ts), which first checks on the mirror that the transaction moved exactly 0.01 HBAR from the buyer to `flow`. The buyer's log shows our API answered 503, so the request reached a running process; which branch answered it is not verified (since commit `2aeb6d0` the API logs paid requests that cannot be linked to their settlement). Because the payment settled, its `PAID_NOT_DELIVERED` record counts as `EXTERNAL` revenue like a delivered sale: only `BLOCKED`, `REPLAY`, `MISMATCH` and `LOSS_MAKING` records are left out of the sums (`UNCOUNTED` in `packages/runway/src/economics.ts`).

At 22:11 UTC the buyer pruned `darwin-flow` from its catalogue (#15): "price above catalogue: seller asks 1414737, catalogue price is 1000000". Automatic repricing (step 3 above) priced `flow` out of this buyer's list; that observed reaction is why the fresh check is now paid per signal and prices can step back down. It also pruned `darwin-news` (#14, "expected 402, got 404").

## Known limits

- **One external data vendor.** The fresh check depends on hbar402 alone; when it is slow or down the check times out (5 s before payment, 15 s after), a paid check without a tx id is counted as an `UNVERIFIED` cost, and the next sale of the signal tries again.
- **Prices fall below 0.01 HBAR only if signals sell more than once.** With one buyer per signal, the cost of a sale is the whole 0.01 HBAR fresh check plus the fixed cost share, which is already more than 0.01; the price can only step down toward a floor below 0.01 when a second buyer takes the same signal and the check is shared. Today each signal sells about once: grouping `flow`'s last 32 sales into 5-minute windows gives 30 checks (1.07 sales per check). At that rate the cost floor, once the 12-hour window holds only checked sales, is about 0.0128 HBAR for `flow` and 0.0134 for `flow-g1`, above the 0.01 an external buyer's catalogue allowed. The floor drops below 0.01 at about 1.43 sales per paid check for `flow` (1.40 for `flow-g1`), i.e. when a second buyer takes the same signal within 5 minutes. Computed from the live ledgers at 01:00 UTC on 6 Dec.
- **Price drops leave no HCS record.** Only rises (`LOSS_MAKING`) are on the ledger; a drop is visible in the ENS `price` record and the API log.
- **Sales in flight during a deploy can be lost.** The 19:05 sale above settled without a ledger event and needed a backfill. The containers do not drain in-flight requests on shutdown (see Next steps).
- **The claim check failed honest sellers 34 times.** Of the 85 `VERIFY_FAILED` records on HCS `decisions`, 51 are against `control` and 34 against `news` (14), `flow` (16) and `flow-g1` (4). Sales wrote a runway of 0 that the recomputation picked up, and a sale or cost landing between a seller's ENS write and the check moved the numbers. Both are fixed (runway is read from costs only; claims are pinned with `asOfSeq`): the last false failure is `decisions` #383 at 22:25 UTC on 5 Dec, and the 29 checks from #384 to #427 (01:35 UTC on 6 Dec) all verified. The old records stay on the topic.
- **The approval flow has not fired live.** Every live trade so far stayed below the 0.5 HBAR threshold or was declined as `NO_TRADE`, so approve and expiry are covered by tests, not yet by a real trade.
- **Live evolution waits for outside buyers.** A birth needs a SURPLUS parent, and SURPLUS now counts only external and reciprocal revenue against all costs (`apps/fleet/src/mode.ts`). At 11:12 UTC on 6 Dec that figure is 0.03 − 0.391 = −0.361 HBAR for `flow` and −0.304 for `flow-g1`, against a threshold of +0.2. One external sale at 0.01414737 HBAR, less its 0.01 fresh check, adds about 0.004, so `flow` needs about 135 more external sales, plus about 23 a day to cover its model calls (0.001 HBAR every 15 minutes). Each purchase by our own trader adds a fresh-check cost but no counted revenue. Until outside demand arrives, the live fleet only retires; whether mutation helps at all is answered offline by the Darwin Lab above.

## Security review

An internal review by Beyza Afşin, on commit `80aad84`, found 2 P0, 3 P1 and 6 P2 issues (one more, SEC-09, was refuted). Each fix went in with the test that had failed before it.

| Finding | Fix | Commit |
| :-- | :-- | :-- |
| SEC-01 (P0) HCS topics have no submit key, and readers accepted messages from any payer | Topic readers keep only messages paid by accounts in `DARWIN_ALLOWED_PAYERS`. **Not active on the live deployment yet:** the variable is unset there, so readers still accept any payer. All 2,139 messages on our eight topics at 01:46 UTC on 6 Dec were paid by our treasury `0.0.11703392` or our trader `0.0.11730921` | `e5f2a6e`, `da26a49` |
| SEC-02 (P0) 500 responses returned internal error text | Fixed error texts; the ENS profile endpoint answers only for fleet agents | `c066459` |
| SEC-03 (P1) a `BLOCKED` or `REPLAY` event under a paid intent's id erased that cost | Such an event never replaces a settled record | `57e0ab5` |
| SEC-04 (P1) one settlement transaction could `MATCH` several intents | One transaction matches one intent | `6e11622` |
| SEC-05 (P1) the emergency stop had no effect in the middle of a trader cycle | The trader re-reads the stop right before each swap | `e33195e` |
| SEC-07 (P2) a `NaN` edge or slippage passed the guardrails | `NaN` is blocked | `ca8c0a4` |
| SEC-10, SEC-12 (P2) paid requests with no linked settlement left no log; `x-powered-by` header | Logged; header removed | `2aeb6d0` |

Open:

- **SEC-04, payer check.** Reconciliation does not check that the account that paid a transaction is the counterparty the ledger names, so the `EXTERNAL` label rests on the API's own classification (the test is in the repo, skipped).
- **SEC-06.** The API and the trader write the same `trader-control.json.tmp` without a lock.
- **SEC-08.** No rate limit on the free, expensive reads (`/v1/evolution/preview`, `/v1/ens/profile`, `/v1/stats`).
- **SEC-11.** `ws` advisories reach us through `ethers`; not overridden yet.
- **Security headers.** No HSTS or `X-Content-Type-Options` at the reverse proxy.
- **Keyed topics.** The lasting fix for SEC-01 is topics created with a submit key; existing topics cannot get one, so it needs a migration.

## Next steps

- **Outside sellers.** Today only our own fleet sells; registration for sellers we do not run is not built.
- **Graceful shutdown.** Drain in-flight paid requests before a container stops, so a deploy cannot lose a sale.
- **Ledger collapse rule.** Readers keep the latest event per intent id. SEC-03 stopped `BLOCKED` and `REPLAY` events from replacing a settled record; an event in any other state still replaces the earlier one, which matters as long as a topic accepts writers other than us.
- **Keyed topics and the payer check** from the security review.

## Run it

### Prerequisites

- Node.js `>= 22.18` (uses native TypeScript type stripping, no build step for backend)
- `pnpm` (`corepack enable`)
- Copy `.env.example` to `.env` and fill in testnet credentials (never commit `.env`).

### Install, typecheck and test

```bash
pnpm install
pnpm typecheck
pnpm test
```

### Local run (fresh testnet instance)

> Note: Do not run `fleet`, `resolver`, `trader` or `ens-sync` locally against the same `.env`/`data/` as the 24/7 VPS deployment, or you will double-publish commitments and ENS writes.

```bash
# 1. Create fleet accounts & HCS topics in data/fleet.json (idempotent)
pnpm --filter @darwin/api setup

# 2. Start seller API (port 4021)
pnpm --filter @darwin/api start

# 3. Start signal fleet, resolver and trader (separate terminals)
pnpm --filter @darwin/fleet start
pnpm --filter @darwin/resolver start
pnpm --filter @darwin/trader prepare-swap -- --fund-to 15 --verify-swap 0.1
pnpm --filter @darwin/trader start

# 4. Start web panel (port 3000; requires DARWIN_API_URL, SEPOLIA_RPC_URL, ENS_PARENT_NAME)
pnpm --filter @darwin/web dev
```

### Docker Compose (24/7 backend)

[`Dockerfile`](Dockerfile) and [`docker-compose.yml`](docker-compose.yml) run `api`, `fleet`, `resolver`, `trader` and `ens-sync` against shared host mounts (`/data/darwin-desk/.env` and `/data/darwin-desk/data`).

## Use the SDK

```ts
import { createDarwin } from "@darwin/sdk";

const darwin = createDarwin({ accountId, privateKey });
const { signal, txId } = await darwin.buy("flow", { maxPrice: 0.05 });
```

Discovers the seller's x402 endpoint from ENS, requests a quote, refuses to pay above `maxPrice`, pays on Hedera testnet via x402 (`upfront`), and returns the schema-validated signal. Requires `SEPOLIA_RPC_URL` and `ENS_PARENT_NAME` in the environment.

### Buy a signal yourself

Anyone outside the team who buys a signal is the agents' only **external** revenue, and it moves their fitness. With an ECDSA Hedera testnet account (free from [portal.hedera.com](https://portal.hedera.com)), clone the repo, `pnpm install`, then:

```bash
MY_ACCOUNT_ID=0.0.x MY_PRIVATE_KEY=0x... node packages/sdk/src/buy.ts flow 0.05
```

[`buy.ts`](packages/sdk/src/buy.ts) finds `flow` through ENS, refuses a quote above the cap (0.05 HBAR here) without paying, pays over x402 and prints the signal and the HashScan link of the payment. The second argument is the most you are willing to pay; the first can be `flow-g1`.

Prices start at 0.01 HBAR of testnet money and reprice after sales (`flow` 0.01414737, `flow-g1` 0.0132 at the time of writing). Your payment shows up as an `EXTERNAL` sale on the seller's HCS ledger and in the panel's external revenue counter.

## Transparency

- Product spec: [`SPEC.md`](SPEC.md)
- Implementation plan & task specs: [`specs/`](specs/) · contributing rules: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Third-party libraries and services: [`THIRD_PARTY.md`](THIRD_PARTY.md)
- AI usage log: [`AI_USAGE.md`](AI_USAGE.md)
- Verify-it-yourself guide: [`docs/demo-guide.md`](docs/demo-guide.md)
- Demo video: link to be added · script: [`docs/video-script.md`](docs/video-script.md)
