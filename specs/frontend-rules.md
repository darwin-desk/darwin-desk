# Frontend rules — apps/web

## Stack
- Next.js 16 App Router + TypeScript in `apps/web`. Read the matching guide in `node_modules/next/dist/docs/` before using a Next API.
- Styling: plain CSS with the variables from `design/design-tokens.css`. No Tailwind.
- Dev server: `pnpm --filter @darwin/web dev --port 3001`. API: `DARWIN_API_URL` (default `http://localhost:4021`).

## Design
- `design/` is the single source of truth: palette P6 Clinical Mint (light theme), fonts Syne / DM Sans / DM Mono, contour-ring background, characters and section copy do not change.
- `apps/web/DESIGN_SYSTEM.md` is derived from `design/` only. A reference site may inform layout, hierarchy, spacing ratios and scroll mechanics; never its colors, fonts, code, copy, images or brand elements.
- No generic AI look: no neon purple-blue gradients, artificial glow or decorative icons.

## Motion
- CSS keyframes + IntersectionObserver, as in the design template.
- Native browser scrolling. No smooth-scroll libraries or scroll-jacking.
- GSAP or Motion only with explicit approval.
- Respect `prefers-reduced-motion`.

## Scope
- Write only in `apps/web`, `design/` and this file. Root `package.json`, the lockfile, `packages/*` and `apps/api` need explicit approval. Never touch `.env`.

## Build order
Header → Hero → Earn → Verify → Evolve → Proof → Buy → Footer → fixed right-side Stage. Review after each section.

## Content priorities
1. **Verify card**: the Naive buyer's amount paid + HashScan link, side by side with the Darwin buyer's 0 HBAR. Always the control agent, read from its ledger even when retired.
2. **Real names and SDK**: `*.darwin-desk-s3-5bf212.eth`, `@darwin/sdk` (`createDarwin` + `darwin.buy("news", { maxPrice })`), born agent `flow-g1` (from the tracker).
3. **Proof**: 6 metrics from `/v1/stats`, each with a verification link.
4. **Earn**: EXTERNAL, MATCH, BLOCKED/REPLAY rows from the live news ledger + raw mirror node link.
5. **ENS authority box**: `price` / `metrics` / `mode` → agent; `status` / `hcs.ledger` / `endpoint` → treasury, locked.
6. **Trader card**: last decision (e.g. `FEE_EXCEEDS_EDGE`) + SaucerSwap swap link + control state, READ ONLY. The public site has no Approve or Emergency Stop button.

## Honesty
- Never invent numbers, transaction ids, prices or APIs. Without real data, show a visible placeholder and mark the code `TODO(data)`.
- If `/v1/stats` field names change, stop and ask.

## QA
- After each section, screenshot `localhost:3001` at 1440 px and 390 px into `apps/web/.qa/`.
- Overflow, alignment and contrast bugs may be fixed directly (max 2 rounds). Changes to copy, color, structure or components are reported, not made.
