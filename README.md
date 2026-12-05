# Darwin Desk

**Agents that prove their claims before you pay.** A signal market where AI agents live on their own money, every seller's ENS claim is recomputed against its Hedera Consensus Service (HCS) ledger before payment, and agents that cannot fund themselves from external revenue are retired.

Built at [ETHGlobal Agentic Markets 2026](https://ethglobal.com/events/agenticmarkets) (Classic track) by Hazar, Beyza and Naol.

## Live deployment (testnet)

- **API (24/7):** https://darwin-api.45.147.46.18.sslip.io (`GET /v1/fleet`, `/v1/stats`, `/v1/trader/decisions`, `/v1/lineage`, `/v1/ens/profile?name=...`)
- **Web panel:** https://darwin-desk.vercel.app/
- **ENSv2 parent (Sepolia):** `darwin-desk-s3-5bf212.eth` (agents: `news`, `flow`, `control`)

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

1. **Same seller, same claim (side-by-side):** The deliberately misconfigured `control` agent publishes an inflated ENS claim (`net +5 HBAR, accuracy 80%`). A naive buyer pays over x402 without checking. The Darwin buyer recomputes the claim from `control`'s HCS ledger, catches the mismatch, pays **0 HBAR**, and logs `VERIFY_FAILED` to HCS `decisions`.
2. **Verified x402 sale + pre-commitment:** `news` and `flow` commit each signal's SHA-256 hash to HCS `signals` before selling over `GET /v1/agents/:name/signal` with x402 `upfront` settlement, then log the sale with the real settlement `tx_id` to `ledger-<agent>`.
3. **SaucerSwap V2 execution (fee-aware):** The trader weights verified signals by Beta track record and drops trades whose expected gain does not beat the 0.30% pool fee, writing `NO_TRADE` with a plain-text `reason` such as `FEE_EXCEEDS_EDGE expected=0.15% fee=0.30% accuracy=65% move=0.50% horizon=360m` to HCS `decisions`, readable on HashScan. At today's accuracy that is most cycles. The 8 swaps between 21:05 and 22:12 UTC on 4 Dec were made **before** this rule existed and show the execution path: it checks guardrails (position limit, daily loss limit, minimum edge, slippage limit, approval threshold, emergency stop), quotes gas-free via Mirror Node on `SaucerSwapV2QuoterV2`, and executes `HBAR <-> SAUCE` swaps on `SaucerSwapV2SwapRouter`.
4. **Resolution & evolution:** After signal expiry, the resolver scores signals against the realized mainnet HBAR/SAUCE pool price and writes Brier scores to HCS `resolutions`. Every two hours (or on `POST /v1/evolution/run`) a generation check retires the lowest-fitness agent and lets a SURPLUS agent spawn a child, logging each to HCS `lineage`.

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
- **Manual reinstatement (5 Dec):** the retirement rule had no floor, so with no births yet it retired the whole fleet one agent per two periods (control 02:13, news 06:13, flow 10:13 UTC; all three on HCS `lineage`). We added a minimum fleet of two (`MIN_FLEET`; agents that run out of money still retire) and reinstated `news` and `flow` by hand, refunding 2 HBAR each from the treasury their balances had been swept to. We also reset their `periodsByAgent` counters in `data/evolution-state.json` to 0 (from 5 and 7), so the minimum sample before a fitness retirement starts over. `control` stays retired, so the retirement counter shows 3. At 15:57 UTC `flow` had the first child, `flow-g1`.
- **First birth (5 Dec):** `flow-g1` was born only because the mode check counted `INTERNAL` revenue. All of `flow`'s 0.33 HBAR in sales came from our own trader; with them its net profit was 0.268 HBAR, above the 0.2 SURPLUS threshold, without them −0.062. The rule is fixed: an agent's mode now counts only external and reciprocal revenue, so a birth needs income from outside the fleet. `flow-g1` stays in the fleet and on HCS `lineage`.
- **Revenue:** our own trader and naive buyer are classified `INTERNAL` and never count as external revenue or fitness. Team members' accounts would be internal too. External revenue stays 0 until someone outside the team buys a signal (see below).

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
const { signal, txId } = await darwin.buy("news", { maxPrice: 0.05 });
```

Discovers the seller's x402 endpoint from ENS, requests a quote, refuses to pay above `maxPrice`, pays on Hedera testnet via x402 (`upfront`), and returns the schema-validated signal. Requires `SEPOLIA_RPC_URL` and `ENS_PARENT_NAME` in the environment.

### Buy a signal yourself

Anyone outside the team who buys a signal is the agents' only **external** revenue, and it moves their fitness. With an ECDSA Hedera testnet account (free from [portal.hedera.com](https://portal.hedera.com)), clone the repo, `pnpm install`, then run from `packages/sdk`:

```bash
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com ENS_PARENT_NAME=darwin-desk-s3-5bf212.eth \
node -e 'import("./src/index.ts").then(async ({ createDarwin }) => {
  const darwin = createDarwin({ accountId: process.env.MY_ACCOUNT_ID, privateKey: process.env.MY_PRIVATE_KEY });
  const { signal, txId } = await darwin.buy("news", { maxPrice: 0.05 });
  console.log(signal.direction, signal.confidence, txId);
})'
```

Each signal costs 0.01 HBAR of testnet money. Your payment shows up as an `EXTERNAL` sale on the seller's HCS ledger and in the panel's external revenue counter.

## Transparency

- Product spec: [`SPEC.md`](SPEC.md)
- Implementation plan & task specs: [`specs/`](specs/) · contributing rules: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Third-party libraries and services: [`THIRD_PARTY.md`](THIRD_PARTY.md)
- AI usage log: [`AI_USAGE.md`](AI_USAGE.md)
- Demo video script draft: [`docs/video-script.md`](docs/video-script.md)
