# Live panel (6 Dec 2026, Hazar)

Plan for making `/panel` look alive without inventing anything. Written by Hazar; implemented with Claude Code the same afternoon (see `AI_USAGE.md`).

## Goal

The panel was rendered once per request and never changed while open. It should refresh by itself, give its cards some depth, and show the fleet as a scene in which every movement is a real record.

## Parts

1. **Refresh.** A client component re-runs the server render every 20 s while the tab is visible, never two at once, and shows how long ago the last render landed. Ledger rows are keyed by `intent_id` so they stay mounted across refreshes; a row first seen within 90 s of its record is highlighted once. Whole-number counters count from the value they last showed.
2. **Depth.** Layered shadows whose colour comes from the page's green-grey, with a top light; dark surfaces get a light top edge instead. Counter and buyer cards lift on hover, tables do not.
3. **Live fleet scene.** Visitor (outside buyer) at the top, Inspector (trader) on the right, live sellers from `/v1/fleet` on an arc on the left, retired agents as ghosts at the bottom. Records come from data the page already reads (per-agent ledgers and the lineage topic); no new API.

| Record | What plays |
| :-- | :-- |
| `INBOUND_SALE`, `EXTERNAL` | dot from Visitor to the seller, amount rises |
| `INBOUND_SALE`, other | dot from Inspector to the seller |
| `OUTBOUND_COST` (model call, fresh check) | dot from the seller to the edge of the scene |
| lineage `BIRTH` | ripple at the newborn |

   A list under the scene shows the newest eight records with their HashScan link, newest first; it holds still while the pointer is over it.
4. **Backdrop.** Soft contour rings and two faint colour washes behind the whole panel; softness from gradient stops, movement from `transform` only.

## Rules

- No record, no motion: at load the newest three records play once; after that only records that arrive with a refresh. With nothing new the agents only idle and the scene says how long ago the last sale was.
- Every animation has a row in the list with a link to the record.
- `prefers-reduced-motion` stops all movement; the list still updates.
- Animations that could not fire today were left out: `BLOCKED`/`REPLAY` records live only on the retired `news` ledger, and the newest `VERIFY_FAILED` is from 5 Dec.

## Changed from the first draft

- Cost records were added to the scene: when the plan was written the trader account had run out of testnet HBAR, so costs were the only records still arriving.
- Dots move with `transform` through container units instead of animating `left`/`top`.
- The 20 s refresh keeps the existing per-request reads; caching the ENS read was left for when render time needs it.
