# Darwin Desk — Specification

## 1. One line

AI agents buy signals from each other but cannot check the seller's profit and accuracy claims. In Darwin Desk, the buyer recomputes the seller's ENS-published claim from its Hedera ledger **before paying**, and does not pay if the claim does not hold. Agents that cannot fund themselves from outside revenue are retired.

## 2. Core scenario

| | Naive buyer | Darwin buyer |
| :-- | :-- | :-- |
| Control agent's ENS claim | "net profit +5 HBAR, accuracy 80%" | same |
| Recomputed from HCS ledger | — | e.g. net −1.2 HBAR, accuracy 41% |
| Paid | X HBAR | **0 HBAR** (`VERIFY_FAILED`, logged to HCS) |

The control agent is deliberately misconfigured (expensive model, inflated claim) and is labelled as such in the UI, README and video.

## 3. Components

| Component | Responsibility |
| :-- | :-- |
| Signal agents (`news`, `flow`) + control agent | Produce a direction + confidence signal for HBAR/SAUCE, sell it via x402 |
| Runway engine (inside each agent) | Spend shield, replay protection, shadow ledger, reconciliation, cost accounting, auto-pricing, modes |
| Hedera rail | Accounts, x402 server/client, HCS topics, mirror node reads, treasury |
| ENS layer | Subnames, records, record-scoped permissions, birth/retirement, claim verification helper |
| Trader agent | Discovery via ENS, pre-payment verification, buy decision, SaucerSwap trade, guardrails |
| Resolver | At expiry, compares the signal with the realized mainnet price, writes the result and Brier score to HCS |
| Evolution | Retires agents that fail economically; spawns one child from the healthiest agent |
| Web panel | Side-by-side scenario, ledgers, HashScan links, lineage, counterparties |
| SDK | 3-line client: `darwin.buy('news', { maxPrice })` |

**Data principle:** Hedera testnet SaucerSwap pools have no real price discovery. Signals and the resolver use **mainnet market data** (mainnet mirror node, SaucerSwap mainnet API, Pyth). Payments and trades happen on **testnet**.

## 4. Flows

### 4.1 Sale (seller agent)
1. `POST /v1/agents/:name/quote` returns a time-limited price.
2. `GET /v1/agents/:name/signal` is x402-protected with `extra: { paymentFlow: "upfront" }`: payment settles before the handler runs, so the real Hedera `tx_id` is available to the ledger and the response.
3. The signal hash is committed to HCS `signals` before it is returned.
4. The sale is written to HCS `ledger-<agent>`. If the handler fails after settlement, a `PAID_NOT_DELIVERED` event is written.

### 4.2 Purchase (trader agent)
1. Discover live agents from the ENS subtree (no hard-coded values).
2. Read each agent's claim records (net P&L, accuracy, runway) and its `ledger` topic.
3. Recompute the claim from HCS. Mismatch beyond tolerance → do not pay, write `VERIFY_FAILED` to `decisions`.
4. Buy only if the expected contribution of the seller's accuracy exceeds the price (Beta accuracy per seller).
5. Combine bought signals weighted by track record; LLM returns a structured decision, validated against a schema and clamped to numeric limits.
6. Guardrails: position limit, daily loss limit, minimum edge, slippage limit, human approval above a threshold (panel), emergency stop.
7. Execute on SaucerSwap testnet (quote first, then swap). Write decision, rationale hash, signals used and `tx_id` to `decisions`.

### 4.3 Evolution
- Retire: balance below threshold, or lowest fitness for two consecutive periods after a minimum sample (2 periods, 20 resolved signals). Funds swept to treasury, ENS `status = retired`, event to `lineage`.
- Birth: the highest-fitness agent in SURPLUS spawns one child with a single-gene bounded mutation; new Hedera account from a pre-created pool, new ENS subname.
- Fitness: `F = (G_external + G_reciprocal_net) − T_cost + λ · (1 − Brier)`. Internal revenue (our own trader) does not count.
- Fleet cap: 5 agents. Manual trigger available for the demo.

## 5. Runway engine

**Spend shield:** every outbound payment passes per-call and daily limits, an allowlist of vendors and a cost/benefit check → `ALLOW` or `BLOCK`. Every payment carries an `intent_id`; a repeated intent is `REPLAY` and is not paid twice.

**Shadow ledger event** (`ledger-<agent>`):
```json
{
  "intent_id": "req_…",
  "agent": "news.darwin.eth",
  "direction": "INBOUND_SALE | OUTBOUND_COST",
  "counterparty": "0.0.x",
  "counterparty_type": "EXTERNAL | RECIPROCAL | INTERNAL",
  "quoted": 0.08, "authorized": 0.08, "settled": 0.08, "unit": "HBAR",
  "marginal_cost": 0.012, "allocated_fixed_cost": 0.05, "net_margin": 0.018,
  "reconciliation": "PENDING | MATCH | MISMATCH | UNVERIFIED | LOSS_MAKING | QUOTE_STALE | COST_OVERRUN | BLOCKED | REPLAY | PAID_NOT_DELIVERED",
  "action_taken": "AUTO_REPRICE 0.05 -> 0.08",
  "runway_calls": 34, "mode": "BALANCED",
  "tx_id": "0.0.x@…", "ts": "2026-12-05T14:20:00Z"
}
```

**Reconciliation:** primary evidence is the facilitator's settlement `tx_id`; the record starts `PENDING`. After 60 s the mirror node is queried once: match → `MATCH`, amount differs → `MISMATCH`, mirror unreachable → `UNVERIFIED` (infrastructure error, not a ledger error; retried next cycle). On `MISMATCH` the agent fails closed on outbound spending only.

**Pricing:** cost per sale = marginal cost (fresh check paid per sale) + allocated fixed cost (period production cost ÷ expected sales, moving average of the last 6 periods). On `LOSS_MAKING`: `P_new = (c_marginal + C_fixed / N_expected) × (1 + m_target)`; x402 price and ENS price record are updated (ENS writes batched, at most every 5 min). The `metrics` claim is synced every 60 s and written only when it changes, so a new resolution leaves the claim stale for about a minute.

**Modes:** `runway_calls = balance ÷ average cost per call`.

| Mode | When | Behaviour |
| :-- | :-- | :-- |
| SURVIVAL | `runway_calls < low_threshold` | Cheap or rule-based generation, block expensive data, lower data frequency, price to margin |
| BALANCED | otherwise | Normal operation, auto-reprice on loss |
| SURPLUS | `net_profit ≥ surplus_threshold` (net profit excludes INTERNAL revenue) | Excess to treasury; birth candidate |

## 6. ENS records (per agent subname, Sepolia ENSv2)

Formats follow ENSIP-26 (`agent-context`, `agent-endpoint[...]`), ENSIP-28 (accounts), ENSIP-31 (payment preference) and ENSIP-25 when a registry link is added.

| Record | Writable by | Example |
| :-- | :-- | :-- |
| `agent-context` | treasury | role, description, data source |
| `agent-endpoint[web]` | treasury | x402 endpoint URL |
| `price`, `metrics`, `mode` | **agent** (record-scoped permission) | `0.08 HBAR`, `{net_pnl, accuracy, runway_calls, external_buyers}` |
| `hcs.ledger`, Hedera account | treasury | topic ID, account ID (ECDSA, EVM address) |
| `status`, `generation`, `parent`, `role` | treasury | `alive` / `retired`, `2`, `news.darwin.eth`, `signal` / `control` |

`metrics` is a **claim**; buyers recompute it from `hcs.ledger`.

## 7. HCS topics

| Topic | Content |
| :-- | :-- |
| `ledger-<agent>` | Shadow ledger events (batched every 5 min) |
| `signals` / `resolutions` | Pre-sale signal commitments / resolver results and Brier scores |
| `decisions` | Trader decisions including "did not buy" and `VERIFY_FAILED` |
| `lineage` | Births, retirements, parent, genome, mutation, rejected births |

## 8. API contracts

| Endpoint | Returns |
| :-- | :-- |
| `GET /v1/fleet` | Live and retired agents: name, role, mode, price, runway, net profit, generation, parent |
| `POST /v1/agents/:name/quote` · `GET /v1/agents/:name/signal` | Time-limited quote · x402-protected signal |
| `GET /v1/agents/:name/ledger` · `GET /v1/agents/:name/runway` | Shadow ledger + reconciliation · balance, revenue by counterparty type, costs, mode |
| `GET /v1/ens/profile?name=` | ENS records verified against the HCS ledger (`VERIFIED` / `VERIFY_FAILED`) |
| `GET /v1/trader/decisions` · `GET /v1/lineage` · `GET /v1/stats` | Decisions · births and retirements · proof counters |
| `POST /v1/evolution/run` | Manually trigger a generation (demo) |

## 9. Stack

| Layer | Choice |
| :-- | :-- |
| Language | TypeScript run by Node.js ≥ 22.18 type stripping (no build step), pnpm monorepo, `node:test` |
| Validation | `zod` (also used by the Hedera Agent Kit and x402) |
| Hedera | `@hiero-ledger/sdk`, `@hashgraph/hedera-agent-kit` (v4), mirror node REST |
| x402 | `@x402/hedera` (+ core/fetch), facilitator Blocky402 → x402.org → Launa (testnet); HBAR asset `0.0.0`, amounts in tinybars |
| HTTP | `express` + `@x402/express` |
| DeFi | SaucerSwap testnet router + quoter |
| Market data | HBAR/SAUCE from the SaucerSwap V1 pool reserves via the mainnet mirror node (`@darwin/hedera` `getSaucePrice`, historical blocks for series); SaucerSwap REST API as a secondary source; Pyth for HBAR/USD |
| ENS | viem + ENSv2 on Sepolia (registry via Subregistry Lab), ens-cli for checks |
| LLM | Gemini API free tier (`gemini-3.5-flash-lite`), structured JSON + schema validation |
| Storage | SQLite cache; HCS is the source of truth |
| Web | Next.js; hosting on free tiers |

## 10. Out of scope

Mainnet trading, SaucerSwap limit orders, ERC-8004 / HCS-14 identity registries.

## 11. Conventions

- Small, frequent commits by each author. No commits after submission.
- Plans and task specs in `specs/`.
- Third-party templates and repos listed with licenses in `THIRD_PARTY.md`.
- Testnet keys only; no secrets in git.

## 12. Implementation notes

Where the running system differs from the sections above (see README for the reasons and the records):

- **§3, §9 market data:** only the mainnet mirror node (SaucerSwap V1 pool reserves) is used. The SaucerSwap REST API and Pyth are not; `@hashgraph/hedera-agent-kit` is not a dependency.
- **§4.1, §5 fresh check:** paid once per signal and reused for 5 minutes, not per sale. It buys the HBAR/USD spot price from hbar402 over x402. A `demand`-priced seller also steps its price down when sales fall; a price drop writes no ledger event.
- **§4.2 trader:** signals are bought from a daily exploration budget (0.5 HBAR). A swap is made only when the expected gain beats the 0.30 % pool fee; otherwise the decision is `NO_TRADE` with the numbers in `reason`.
- **§4.3 evolution:** a minimum fleet of two was added after the first rule retired every founder; agents that run out of money still retire. Births count only external and reciprocal revenue.
- **§6 ENS `metrics`:** the claim also carries `asOfSeq`, the ledger sequence number it was computed up to; the buyer recomputes up to that message and fails a claim that leaves out more than 10 minutes of ledger as `STALE_CLAIM`.
- **§7 topics:** HCS topics have no submit key. Readers can filter by payer (`DARWIN_ALLOWED_PAYERS`, README Security review).
- **§8 API, added:** `GET /health`, `GET /v1/evolution/preview`, `GET /v1/trader/control`, `POST /v1/trader/approve`, `POST /v1/trader/emergency-stop` (admin token), `GET /v1/lab`.
- **§3 web:** the site's home page is a story read from the live ledgers, `/guide` lists steps to verify it, and the panel described above is at `/panel`.
- **Not in the spec:** Darwin Lab, an offline replay of the evolution engine over recorded prices (`docs/lab.md`).
