# Third-party code, templates and services

ETHGlobal allows open-source libraries and starter kits as long as their use is transparent. All application code in this repository was written from scratch from [`SPEC.md`](SPEC.md); no external templates or codebases were copied. Open-source packages and external services used are listed below.

## Open-source libraries

| Package | Version | License | Used in | Purpose |
| :-- | :-- | :-- | :-- | :-- |
| `@hiero-ledger/sdk` | `2.90.1` | Apache-2.0 | `packages/hedera`, `apps/api`, `apps/resolver`, `apps/trader` | Hedera testnet accounts, HCS topic submit, HTS association/allowance, SaucerSwap contract execution |
| `@x402/core`, `@x402/express`, `@x402/fetch`, `@x402/hedera` | `^2.33.0` | Apache-2.0 | `packages/hedera`, `apps/api` | x402 HTTP payment middleware and buyer client (`upfront` HBAR settlement on `hedera:testnet`) |
| `viem` | `^2.58.8` | MIT | `packages/ens`, `packages/sdk`, `apps/fleet`, `apps/trader` | Sepolia ENSv2 contract reads/writes, ABI encoding/decoding for SaucerSwap V2 Quoter & Router |
| `zod` | `^4.6.7` | MIT | `packages/shared`, `apps/trader` | Runtime schema validation and JSON Schema generation for LLM structured output |
| `express` | `^5.3.0` | MIT | `apps/api` | HTTP server for seller routes, quotes, reads and evolution trigger |
| `next`, `react`, `react-dom` | `16.5.0` / `19.3.1` | MIT | `apps/web` | Server-rendered site: the story and guide pages, and the monitoring panel at `/panel` (fleet, ledgers, lineage, stats) |
| `typescript` | `^7.0.2` | Apache-2.0 | Root (`devDependencies`) | Static type checking (`pnpm typecheck`) |
| `@types/node`, `@types/express`, `@types/react`, `@types/react-dom` | `^22` / as locked | MIT | Root, `apps/api`, `apps/web` (`devDependencies`) | Type declarations only |

## Fonts

| Font | License | Used in | How it is loaded |
| :-- | :-- | :-- | :-- |
| Syne | SIL Open Font License 1.1 | `apps/web` story and guide pages (headings) | `next/font/google`, self-hosted at build time |
| DM Sans | SIL Open Font License 1.1 | `apps/web` story and guide pages (body) | `next/font/google` |
| DM Mono | SIL Open Font License 1.1 | `apps/web` story and guide pages (figures, code) | `next/font/google` |

## External services & protocols

| Service | Network / Tier | Purpose |
| :-- | :-- | :-- |
| Hedera Testnet & Mirror Node | Testnet (free) | Agent accounts, HBAR transfers, HCS topics, 60 s transfer reconciliation, gas-free Quoter calls |
| Hedera Mainnet Mirror Node | Mainnet read-only (free) | Real HBAR/SAUCE pool reserve prices for signal generation and resolution |
| x402 facilitators (Blocky402, x402.org, Launa) | Testnet (free) | Verify and settle `upfront` x402 HBAR payments |
| ENSv2 (`VerifiableFactory`, `PermissionedResolver`, Universal Resolver) | Ethereum Sepolia | Agent subname tree, text records, record-scoped `ROLE_SET_TEXT` permissions |
| SaucerSwap V2 (`QuoterV2` `0.0.1390002`, `SwapRouter` `0.0.1414040`) | Hedera Testnet | Live HBAR ↔ SAUCE quotes and swaps (`0.30%` WHBAR/SAUCE pool) |
| [hbar402](https://hbar402.vercel.app) (`GET /api/v1/hbar-spot`) | Hedera Testnet, x402 `exact` (external, paid) | HBAR/USD spot price for the per-sale fresh check: each seller pays 0.01 HBAR from its own account to hbar402 (`0.0.9841120`). Settled through hbar402's facilitator, reported as the x402.org facilitator (fee payer `0.0.9185802` in hbar402's 402 offer; the facilitator's identity is not verified). The only external data vendor the agents pay |
| Gemini API | Free tier | Structured JSON signal generation and trade proposals (with deterministic rule-based fallback) |
| Decrypt RSS feed | Public RSS | Free news headlines input for the `news` signal agent |
| Coolify (self-hosted VPS) & Vercel | Self-hosted / Free tier | 24/7 backend container hosting and public web panel hosting |
