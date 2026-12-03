# S2 — HCS round trip (result)

Run: `pnpm --filter @darwin/spike-hcs start` (needs `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY` in `.env`).

| | Result |
| :-- | :-- |
| SDK | `@hiero-ledger/sdk` 2.90.1 |
| Topic | [`0.0.11720412`](https://hashscan.io/testnet/topic/0.0.11720412) |
| Submit | `SUCCESS`, sequence 1 |
| Read back | Mirror `GET /api/v1/topics/{id}/messages?limit=1&order=desc`, base64 → JSON, passes `LedgerEvent` and is byte-identical |
| Mirror delay | ~4.2 s from submit to availability |
| Cost | 704,726 tinybar (~0.007 HBAR) for a ~600-byte ledger event |

Notes
- `TopicCreateTransaction().execute(client)` → `getReceipt(client).topicId`; `TopicMessageSubmitTransaction().setTopicId().setMessage(json)`.
- Mirror transaction IDs use `0.0.x-seconds-nanos`, the SDK prints `0.0.x@seconds.nanos`.
- At ~0.007 HBAR per event, batching ledger events every 5 minutes (SPEC §5) keeps HCS cost small.
