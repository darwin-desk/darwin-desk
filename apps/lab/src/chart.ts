// Hand-built SVG of the lab result: mean over seeds with its 95 % band, one panel
// for the cumulative net ledger and one for the survival rate, on a shared time axis.

import type { FleetAggregate, FleetKind } from "./lab.ts";

const WIDTH = 880;
const PANEL_HEIGHT = 230;
const MARGIN = { top: 104, right: 120, bottom: 36, left: 64 };
const GAP = 52;
const LABELS: Record<FleetKind, string> = { evolved: "Evolved", static: "Static", random: "Random" };
// Categorical slots 1-3 of the reference palette (light / dark), valid for every pair.
const COLORS: Record<FleetKind, [string, string]> = {
  evolved: ["#257de0", "#338ced"],
  static: ["#f47230", "#e76624"],
  random: ["#00b894", "#00a888"],
};

function niceTicks(min: number, max: number, count = 5): { ticks: number[]; decimals: number } {
  const raw = (max - min) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  return { ticks, decimals: Math.max(0, -Math.floor(Math.log10(step))) };
}

const fmt = (v: number, decimals: number): string => (Object.is(v, -0) ? 0 : v).toFixed(decimals);

export function renderChart(aggregates: readonly FleetAggregate[], subtitle: string): string {
  const plotWidth = WIDTH - MARGIN.left - MARGIN.right;
  const height = MARGIN.top + PANEL_HEIGHT * 2 + GAP + MARGIN.bottom;
  const times = aggregates[0]!.series.map((p) => Date.parse(p.ts));
  const t0 = times[0]!;
  const t1 = times.at(-1)!;
  const x = (t: number): number => MARGIN.left + ((t - t0) / (t1 - t0 || 1)) * plotWidth;

  const panel = (
    top: number,
    title: string,
    pick: (p: FleetAggregate["series"][number]) => { mean: number; low: number; high: number },
    scale: number,
  ): string => {
    const values = aggregates.flatMap((a) => a.series.flatMap((p) => [pick(p).low, pick(p).high].map((v) => v * scale)));
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    if (min === max) max = min + 1;
    const { ticks, decimals } = niceTicks(min, max);
    min = Math.min(min, ticks[0]!);
    max = Math.max(max, ticks.at(-1)!);
    const y = (v: number): number => top + PANEL_HEIGHT - ((v * scale - min) / (max - min)) * PANEL_HEIGHT;
    const parts: string[] = [`<text class="title" x="${MARGIN.left}" y="${top - 12}">${title}</text>`];
    for (const tick of ticks) {
      const ty = top + PANEL_HEIGHT - ((tick - min) / (max - min)) * PANEL_HEIGHT;
      parts.push(
        `<line class="${tick === 0 ? "zero" : "grid"}" x1="${MARGIN.left}" x2="${WIDTH - MARGIN.right}" y1="${ty.toFixed(1)}" y2="${ty.toFixed(1)}"/>`,
        `<text class="tick" x="${MARGIN.left - 8}" y="${(ty + 4).toFixed(1)}" text-anchor="end">${fmt(tick, decimals)}</text>`,
      );
    }
    const ends: { kind: FleetKind; y: number }[] = [];
    for (const a of aggregates) {
      const pts = a.series.map((p, i) => ({ x: x(times[i]!), ...pick(p) }));
      const upper = pts.map((p) => `${p.x.toFixed(1)},${y(p.high).toFixed(1)}`);
      const lower = pts.map((p) => `${p.x.toFixed(1)},${y(p.low).toFixed(1)}`).reverse();
      parts.push(
        `<polygon class="band ${a.kind}" points="${[...upper, ...lower].join(" ")}"/>`,
        `<polyline class="line ${a.kind}" points="${pts.map((p) => `${p.x.toFixed(1)},${y(p.mean).toFixed(1)}`).join(" ")}"/>`,
      );
      ends.push({ kind: a.kind, y: y(pts.at(-1)!.mean) });
    }
    // Direct labels at the line ends, nudged apart so they never overlap.
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i]!.y = Math.max(ends[i]!.y, ends[i - 1]!.y + 14);
    for (const end of ends) {
      parts.push(`<text class="label" x="${WIDTH - MARGIN.right + 8}" y="${(end.y + 4).toFixed(1)}">${LABELS[end.kind]}</text>`);
    }
    return parts.join("\n");
  };

  const top1 = MARGIN.top;
  const top2 = MARGIN.top + PANEL_HEIGHT + GAP;
  const axisY = top2 + PANEL_HEIGHT + 20;
  const years: string[] = [
    `<text class="tick" x="${MARGIN.left}" y="${axisY}">${new Date(t0).toISOString().slice(0, 10)}</text>`,
    `<text class="tick" x="${WIDTH - MARGIN.right}" y="${axisY}" text-anchor="end">${new Date(t1).toISOString().slice(0, 10)}</text>`,
  ];
  // Year starts, unless too close to the end dates to read.
  for (let year = new Date(t0).getUTCFullYear() + 1; Date.UTC(year, 0, 1) <= t1; year++) {
    const tx = x(Date.UTC(year, 0, 1));
    if (tx - MARGIN.left < 90 || WIDTH - MARGIN.right - tx < 90) continue;
    years.push(`<text class="tick" x="${tx.toFixed(1)}" y="${axisY}" text-anchor="middle">${year}</text>`);
  }
  const legend = aggregates
    .map((a, i) => {
      const lx = MARGIN.left + i * 110;
      return `<line class="line ${a.kind}" x1="${lx}" x2="${lx + 18}" y1="62" y2="62"/><text class="label" x="${lx + 24}" y="66">${LABELS[a.kind]}</text>`;
    })
    .join("");
  const colorRules = (dark: 0 | 1): string =>
    aggregates
      .map((a) => `.line.${a.kind}{stroke:${COLORS[a.kind][dark]}}.band.${a.kind}{fill:${COLORS[a.kind][dark]}}`)
      .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" font-family="system-ui, sans-serif" role="img" aria-label="Darwin Lab: evolved, static and random fleets, mean and 95% band over seeds">
<style>
svg{background:#ffffff}
.title{font-size:14px;font-weight:600;fill:#191919}
.sub,.tick{font-size:11px;fill:#666666}
.label{font-size:12px;fill:#191919}
.grid{stroke:#e6e6e6;stroke-width:1}
.zero{stroke:#9c9c9c;stroke-width:1}
.line{fill:none;stroke-width:2;stroke-linejoin:round}
.band{opacity:.16;stroke:none}
${colorRules(0)}
@media (prefers-color-scheme: dark){
svg{background:#191919}
.title,.label{fill:#efefef}
.sub,.tick{fill:#9c9c9c}
.grid{stroke:#333333}
.zero{stroke:#666666}
.band{opacity:.22}
${colorRules(1)}
}
</style>
<text class="title" x="${MARGIN.left}" y="26">Darwin Lab</text>
<text class="sub" x="${MARGIN.left}" y="42">${subtitle}</text>
${legend}
${panel(top1, "Cumulative net ledger (HBAR)", (p) => p.netLedger, 1)}
${panel(top2, "Survival rate (%)", (p) => p.survivalRate, 100)}
${years.join("\n")}
</svg>
`;
}
