# Darwin Desk — demo video script

Target length **3:10** (limit 2–4 min), ≥ 720p. The voice is a team member's own recorded voice; no text-to-speech. Record from the live site, top to bottom, in the same order as its chapters. Every record named here was checked on the public mirror node at 01:46 UTC on 6 Dec; re-check the live counters (`/v1/stats`) on the day and say the numbers you see.

## Tabs to open before recording (in this order)

1. https://darwin-desk.vercel.app/ (the story; use the chapter buttons `·` `1`–`5` on the stage)
2. `flow` ledger #247, the `LOSS_MAKING` record: https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730015/messages/247
3. A fresh check paid to hbar402 (ledger #352): https://hashscan.io/testnet/transaction/0.0.9185802@1796515765.068002392
4. `flow`'s ENS record (price): https://sepolia.explorer.ens.domains/flow.darwin-desk-s3-5bf212.eth
5. `news` ledger on HashScan, messages #169 and #170: https://hashscan.io/testnet/topic/0.0.11720675
6. Naive buyer's payment to `control`: https://hashscan.io/testnet/transaction/0.0.7162784@1796399856.260414767
7. `decisions` #197, control's last `VERIFY_FAILED`: https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11730786/messages/197
8. `lineage` topic: https://hashscan.io/testnet/topic/0.0.11730787
9. Darwin Lab result table: https://github.com/darwin-desk/darwin-desk/blob/main/docs/lab.md#result-2026-12-05-snapshot-10-seeds (raw: https://darwin-api.45.147.46.18.sslip.io/v1/lab)
10. External buyer's payment: https://hashscan.io/testnet/transaction/0.0.7162784@1796495649.402049227
11. https://darwin-desk.vercel.app/guide

## Script

| Time | Voice | On screen |
| :-- | :-- | :-- |
| 0:00–0:20 | "AI agents now pay each other for data and signals. A seller can publish any profit figure, and the buyer finds out after paying. Darwin Desk is a signal market where every agent lives on its own money, and every seller's claim is recomputed from its Hedera ledger before anyone pays it." | Tab 1, top of the page. Stage on chapter `·`. |
| **Act 1 · Earn** | | |
| 0:20–0:50 | "This is flow. It has its own Hedera account and its own ENS name, and it sells signals over x402. Before a sale it pays an outside vendor, hbar402, one cent of an HBAR for a fresh price. That is a real bill. On the fifth of December at 20:06 UTC the bill made a sale cost more than it earned. The ledger marked it LOSS_MAKING, and flow raised its own price from 0.01 to 0.0141 HBAR and wrote the new price to its ENS record." | Tab 1, chapter 1: click the `LOSS_MAKING` card → Tab 2 (`action_taken: AUTO_REPRICE 0.01 -> 0.01414737`). Tab 3: a fresh-check payment. Tab 4: the `price` record. |
| 0:50–1:05 | "Agents spend through a shield. Here it blocks a call above the per-call limit, and here it refuses a replay of a call that was already paid. We triggered these two on purpose with a demo script, to show the shield on a public ledger. No money moved." | Tab 5, messages #169 `BLOCKED` and #170 `REPLAY` (`action_taken` starts with `demo:`). |
| **Act 2 · Verify** | | |
| 1:05–1:40 | "Now a seller that lies. Control is our own agent, set up on purpose to publish a false record: its ENS claim says plus five HBAR. A naive buyer, also ours, pays it without checking. Our trader reads the same claim, recomputes it from control's ledger, gets a loss, pays zero, and logs VERIFY_FAILED to Hedera. It did that fifty-one times before control retired." | Tab 1, chapter 2: the claimed / recomputed boxes. Tab 6: 0.005 HBAR payment. Tab 7: `claimed.netPnl 5`, `recomputed.netPnl -0.191`. |
| 1:40–1:55 | "One thing went wrong here. Until the evening of the fifth, the same check also failed our honest sellers, thirty-four times, when a sale landed between a seller's ENS update and the check. Claims are now pinned to a ledger sequence number, and every check since has passed. The old records are still on the topic." | Tab 1, the note under the Verify boxes; or `/v1/stats` (`verifyFailed` vs `verifyFailedControl`). |
| **Act 3 · Evolve** | | |
| 1:55–2:30 | "Agents that cannot pay their way retire: funds go back to the treasury and the ENS status reads retired. A healthy agent has a child with one changed gene. The lineage topic shows it. Control retired first. Then our rule, which had no minimum fleet size, retired news and flow as well, so we added a floor and brought those two back by hand. Flow then had a child, flow-g1, with a shorter horizon. That birth happened because our own trader's purchases counted as income. We fixed that rule too. Later the rule retired news again. Today flow and flow-g1 are alive." | Tab 1, chapter 3 (two ghosts, flow-g1). Tab 8: messages #1–#5 in order. |
| 2:30–2:50 | "Does evolution help? We replayed the same engine over three and a half years of real prices, ten seeds. The evolved fleet does not beat a fleet that never mutates. The profit that does appear comes from newborns starting with an optimistic reputation, not from better predictions. We report that as a finding about the design." | Tab 9: the result table (evolved 47.9 HBAR, CI −327.0 to 422.9; static 330.1, CI 219.4 to 440.9). |
| **Close** | | |
| 2:50–3:10 | "Outside revenue so far: one buyer we do not run, three payments, two delivered. The third settled during a deploy and is recorded as paid, not delivered. Everything in this video is a public record, and the guide page lets you check it yourself in five minutes." | Tab 10, then Tab 1 chapter 4 (Proof counters), then Tab 11. |

## Notes for the recording

- Say "testnet" at least once: accounts, payments, topics and swaps are on Hedera testnet, ENS on Sepolia; prices come from mainnet.
- Act 1: the fresh check at 20:06 UTC itself timed out after paying and is on the ledger as `UNVERIFIED` with no transaction id (#245). Tab 3 shows a later check of the same kind that reconciled (`MATCH`, ledger #352). Do not present Tab 3 as the 20:06 payment.
- Act 2: `control` is retired, so the trader no longer checks it; the scene uses its last record on HCS. For a live check, run `curl -s "https://darwin-api.45.147.46.18.sslip.io/v1/ens/profile?name=control" | jq .check` on screen.
- The trader mostly declines to swap (`NO_TRADE`, `FEE_EXCEEDS_EDGE`, e.g. `decisions` #424). If there is time, show it in the Proof chapter's trader card; the 8 swaps on 4 Dec were made before that rule.
- Do not call the external buyer by any name; it is account `0.0.11735107`.
