# Darwin Desk — design system

Derived from the Darwin Desk design package (tokens, style guide, site template and character SVGs).
The package itself is kept outside the repo; this file is the in-repo reference.

Palette P6 "Clinical Mint" · type F5 (Syne / DM Sans / DM Mono) · background B4 (contour rings).
The `/story` page ships the light theme only; dark values are listed for later.

## 1. Color tokens

Each color has one meaning. Character colors are identity only and carry no UI meaning.
Small text in the refuse color uses `--dd-refuse-text`; `--dd-refuse` is for borders, lines and large figures.

| Role | Variable | Light | Dark |
| :-- | :-- | :-- | :-- |
| Page ground | `--dd-bg` | #EAF1EE | #0B1614 |
| Card, stage | `--dd-card` | #FFFFFF | #12211E |
| Border, divider, idle edge | `--dd-line` | #CFDDD7 | #22382F |
| Primary text | `--dd-text` | #0F2623 | #E3F0EC |
| Secondary text | `--dd-muted` | #4D6762 | #8FAAA3 |
| Money · earning · healthy | `--dd-money` | #0B7A68 | #3FC9AA |
| Verify · proof · external buyer · links | `--dd-proof` | #3B5BDB | #8AA2FF |
| Loss · refusal · control agent | `--dd-refuse` | #C93F33 | #FF7A6B |
| VERIFY_FAILED box background | `--dd-refuse-bg` | #FBEDEB | #2A1514 |
| VERIFY_FAILED box text | `--dd-refuse-text` | #A8392F | #FF9A8E |
| Sticky header | `--dd-header` | rgba(234,241,238,.92) | rgba(11,22,20,.92) |
| Event card (pill) | `--dd-pill` | rgba(255,255,255,.94) | rgba(18,33,30,.94) |
| Code block bg / fg | `--dd-code-bg` / `--dd-code-fg` | #0F2623 / #EAF1EE | #06100E / #E3F0EC |
| Visitor label | `--dd-violet` | #6550B8 | #B8A8F2 |
| Tracker label | `--dd-ochre` | #9A6A12 | #E9B95C |
| Ring money / proof / refuse (`r,g,b`) | `--dd-ring-money` / `-proof` / `-refuse` | 11,122,104 / 59,91,219 / 201,63,51 | 63,201,170 / 138,162,255 / 255,122,107 |

### Character colors (identity only)

| Character | Body | Dark part |
| :-- | :-- | :-- |
| Scout | #2FB39A | #13715F |
| Tracker | #E0A43A | #9A6A12 |
| Control | #E5645A | #A8392F |
| Inspector | #4F6FE0 | #2C47A8 |
| Visitor | #9B87E8 | #6550B8 |
| Retired (ghost) | #B9C4C0 | #8A9893 |
| Newborn | Tracker + `hue-rotate(35deg) saturate(1.15)`, plus a "G1" badge | — |

Shared: eyes/mouth #0F2623, eye glint and body highlight #FFFFFF (highlight at 25 % opacity).

## 2. Typography

Loaded with `next/font/google`, exposed as `--font-syne`, `--font-dm-sans`, `--font-dm-mono`, consumed via
`--dd-font-head`, `--dd-font-body`, `--dd-font-mono`.

| Role | Font | Size / line-height | Extra |
| :-- | :-- | :-- | :-- |
| H1 | Syne 800 | 56px / 1.02 | letter-spacing −0.02em |
| H2 | Syne 700 | 40px / 1.08 | |
| Logo | Syne 800 | 20px | |
| Lead paragraph | DM Sans 400 | 18px / 1.6 | `--dd-muted` |
| Body | DM Sans 400 | 17px / 1.6 | `--dd-muted` |
| Nav link | DM Sans 500 | 14px | `--dd-muted` |
| Small note | DM Sans 400 | 14px | |
| Kicker (section label) | DM Mono 500 | 12px | letter-spacing 0.12em, uppercase text, section color |
| Data, status codes, pulse, buttons | DM Mono 400/500 | 13px | |
| Stage caption, event card | DM Mono 400/500 | 12px | |
| Agent role | DM Mono 500 | 10px | letter-spacing 0.12em, uppercase |
| Agent ENS name | DM Mono 400 | 12px | no wrap |
| Metric value | DM Mono 500 | 26px | |

Copy tone: English, lab notebook — short, present tense, numbers with units, no hype.

## 3. Layout and spacing

- Max page width `--dd-max-width` 1320px, side padding 24px, column gap 40px.
- Two columns: story (left, `flex: 1 1 440px`) and side (right, `flex: 1 1 540px`), wrapping on narrow screens.
- Story sections: `min-height: 680px`, vertically centered, inner gap 18px.
- Header bar padding 12px 24px, gap 12px. Nav link padding 10px 12px.
- Common gaps: 4 / 6 / 8 / 10 / 12 / 16 / 18 / 24 / 40px.
- Section ids: `step-0` (Hero) … `step-5` (Buy).

## 4. Radii

`--dd-radius-s` 8px (caption, tab buttons, badge) · `--dd-radius-m` 12px (cards, pulse, code, list) ·
`--dd-radius-l` 24px (stage). Buttons and event cards 10px. Pills 999px.

## 5. Components

### Header (sticky)
`position: sticky; top: 0`, `--dd-header` background, 6px backdrop blur, bottom border `--dd-line`.
Left: Scout 30px + "Darwin Desk". Center: Earn · Verify · Evolve · Proof · Buy → `#step-1…5`.
Right: blinking money dot + "Fleet live", dark button "Skip to live" → `#step-5`.
Below 640px the nav links are hidden; logo and "Skip to live" stay.
Buttons: padding 10px 14px, radius 10px, `--dd-text` background, `--dd-bg` text, DM Mono 500 13px.
Ghost variant: transparent, 1px `--dd-line` border.

### Hero (`step-0`)
Kicker (muted) → H1 → lead paragraph → pulse line → three pills.
Pulse: card background, 1px border, radius 12px, padding 12px 14px, DM Mono 13px, blinking money dot.
Pills: radius 999px, 1px `currentColor` border, padding 10px 14px, 14px text; colors proof / money / refuse (refuse pill: `--dd-refuse-text` text, `--dd-refuse` border).

### Agent
`<Agent kind size />`, kinds `scout | tracker | control | inspector | visitor | ghost | newborn`.
SVG `viewBox 0 0 64 64`, `overflow: visible`. Shared body: two legs, hexagonal body, highlight, eyes, mouth.

| Kind | ENS / role | Motion |
| :-- | :-- | :-- |
| scout | news · SCOUT | breathe; antenna tilts; signal diamond ripples |
| tracker | flow · TRACKER | breathe; belly zigzag sways |
| control | control · CONTROL | wobbles; flask bubbles; sweat drop |
| inspector | trader (buyer) · INSPECTOR | breathe; eyes look left/right |
| visitor | external buyer · VISITOR | breathe; arm waves |
| ghost | retired control · RETIRED | floats; X eyes; no breathe |
| newborn | flow-g1, born from Tracker · NEWBORN | hops; Tracker body with hue shift and G1 badge |

Every kind blinks with its own delay (0 / 0.7 / 1.3 / 2.1s). Below the figure: role (10px, uppercase,
role color) and ENS name (12px).
Stage sizes: visitor 76 · scout 88 · tracker 80 · inspector 92 · control 74 · newborn 78. Header: scout 30.

### Stage (fixed right-side habitat)
White card, 620px high, radius 24px, 1px border, `overflow: hidden`, `position: sticky; top: 84px` (side
column padding 24px 0). Background `.dd-rings` with `--dd-ring` set per section.
- Top row (16px inset): caption chip (bg `--dd-bg`, radius 8px, 6px 10px, DM Mono 500 12px, section color)
  and tabs `· 1 2 3 4 5` (36×36, radius 8px, active = `--dd-text` bg).
- Agent positions (% of stage): visitor 50,14 · scout 24,34 · tracker 24,74 · inspector 76,48 ·
  control 52,72 · newborn 44,52 (control moved up from 80 so event cards do not cover its label).
- Edges: SVG `viewBox 0 0 100 100`, `preserveAspectRatio="none"`, 1.25px non-scaling stroke, dashed "5 4".
- Unfocused agents `opacity: 0.28`, 0.5s transition.
- Events stack at the bottom (16px inset, gap 6px).

### Event card
Pill bg, 1px border, radius 10px, padding 8px 12px, DM Mono 12px. Bold code in its meaning color + muted
text. Slides in, 0.6s apart.

### Metric card (box)
Card bg, 1px border, radius 12px, padding 14px, gap 4px. Value DM Mono 500 26px, label 13px muted.
Two-column grid, gap 10px.

### VERIFY_FAILED box / badge
`--dd-refuse-bg` bg, 1px `--dd-refuse` border, `--dd-refuse-text` text, DM Mono 500 (box 14px, radius 10px;
stage badge 12px, radius 8px at 64 %, 64 %).

### Code block and seller list
Code: `--dd-code-bg` / `--dd-code-fg`, radius 12px, padding 16px, DM Mono 13px / 1.7.
Seller list: card, rows 12px 14px, DM Mono 13px, row dividers `--dd-line`.

## 6. Motion

- CSS keyframes only (`dd-*` from `design-tokens.css`), active section via IntersectionObserver
  (section top passes 55 % of the viewport). No animation library.
- Native scrolling; no scroll-jacking or step locking. "Skip to live" jumps to `#step-5`.
- Durations 0.4–3s (ring pan 14s); calm. Blink, sway and slide stay within 2px.
- Motion never hides proof: event cards and links stay readable.
- `prefers-reduced-motion: reduce` stops every animation and transition.

## 7. Content rules that affect design

- Real ENS names: `*.darwin-desk-s3-5bf212.eth` (template's `*.darwin.eth` are placeholders).
- Numbers, tx ids and prices only from real data; otherwise a visible placeholder + `TODO(data)`.
  Rows with no real data behind them (e.g. 0 external buyers, an event type that has not happened) are hidden.
- Public site is read-only: no Approve or Emergency Stop button.
- No generic AI look: no neon purple-blue gradients, glow or decorative icons.
