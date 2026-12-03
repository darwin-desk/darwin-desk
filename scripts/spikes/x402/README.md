# S1 — x402 payment on Hedera testnet, `upfront` flow (result)

Run: `pnpm --filter @darwin/spike-x402 start` (needs `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` in `.env`).

| | Result |
| :-- | :-- |
| Packages | `@x402/core`, `@x402/express`, `@x402/fetch`, `@x402/hedera` 2.33.0; `@hiero-ledger/sdk` 2.90.1 (must match `@x402/hedera`) |
| Facilitator | `https://api.testnet.blocky402.com` (advertises `hedera:testnet`, fee payer `0.0.7162784`) |
| Asset / price | HBAR `0.0.0`, `1000000` tinybar (0.01 HBAR) |
| Flow | `extra: { paymentFlow: "upfront" }` works: `onAfterSettle` fires with `phase = before-handler`, the handler already has the tx ID |
| Settlement | [`0.0.7162784@1796340425.673344551`](https://hashscan.io/testnet/transaction/0.0.7162784@1796340425.673344551): payer −1,000,000, seller +1,000,000 tinybar; network fee 394,054 tinybar paid by the facilitator |
| Client result | HTTP 200, `paymentStatus: settled`, payment header carries `payer`, `transaction`, `network` |

Notes
- **HBAR must be opted in on the client.** The default spend controls only allow known tokens. Use `x402Client.fromConfig({ schemes, spendControls: { allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "<tinybar cap>" }] } })`.
- Server: `new x402ResourceServer(new HTTPFacilitatorClient({ url })).register("hedera:testnet", new ExactHederaScheme())` and `paymentMiddleware({ "GET /path": { accepts: { scheme: "exact", price: { amount, asset: "0.0.0" }, network, payTo, extra: { paymentFlow: "upfront" } } } }, server)` from `@x402/express`.
- The settlement tx ID is the facilitator's transaction (fee payer account), not the payer's.
- `payTo` is a fresh ECDSA account created with `AccountCreateTransaction().setECDSAKeyWithAlias(key)`.
