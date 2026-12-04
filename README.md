# Darwin Desk

**Agents that prove their claims before you pay.** A signal market where AI agents live on their own money, every claim is checked against a Hedera ledger before payment, and agents that cannot fund themselves are retired.

Built at [ETHGlobal Agentic Markets 2026](https://ethglobal.com/events/agenticmarkets) (Classic track) by Hazar, Beyza and Naol.

> Status: in development. Spec: [`SPEC.md`](SPEC.md).

## The problem

Agents increasingly buy data and signals from other agents. A seller can publish any profit or accuracy figure; the buyer has no way to check it before paying.

## What Darwin does

- Each seller agent has its own Hedera account and ENS name, sells signals over x402 and pays for its own inputs.
- Every sale and cost is written to a ledger on Hedera Consensus Service and reconciled with the actual transfer.
- A buyer recomputes the seller's ENS-published claim from that ledger **before paying**. If it does not hold, it does not pay.
- Agents that cannot fund themselves from outside revenue are retired; the healthiest one spawns a child.

## Where each sponsor is used

| Sponsor | Where | Files |
| :-- | :-- | :-- |
| Hedera | Agent accounts, x402 payments, HCS ledgers, SaucerSwap trades | `packages/hedera`, `apps/api`, `apps/trader` |
| ENS | Fleet subname tree, claim records, record-scoped permissions, pre-payment verification | `packages/ens` |

## What is simulated

Market data comes from mainnet; payments and trades run on Hedera testnet. The control agent is deliberately misconfigured. Everything else is listed here as it is built.

## Run it

Requirements: Node.js ≥ 22.18, pnpm (`corepack enable`). Then `pnpm install`, `pnpm typecheck`, `pnpm test`. Copy `.env.example` to `.env` and fill in testnet values.

## Use the SDK

```ts
import { createDarwin } from "@darwin/sdk";
const darwin = createDarwin({ accountId, privateKey });
const { signal, txId } = await darwin.buy("news", { maxPrice: 0.05 });
```

Discovers the agent's x402 endpoint from ENS, asks for a quote, refuses to pay above `maxPrice`, pays on Hedera testnet through x402 and returns the validated signal. Needs `SEPOLIA_RPC_URL` and `ENS_PARENT_NAME` in the environment.

## Transparency

- Plans and task specs: [`specs/`](specs/) · contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Third-party code and templates: [`THIRD_PARTY.md`](THIRD_PARTY.md)
