import { formatHbar } from "../format";
import { fleets, livePrior, neutralPrior } from "./data";

const W = 732;
const hbar = (n: number) => formatHbar(n, "price", { unit: false });

// Round axis values (a 1, 2 or 5 × 10^n step) inside [min, max].
function ticks(min: number, max: number) {
  const raw = (max - min) / 8;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = pow * ([1, 2, 5].find((m) => m * pow >= raw) ?? 10);
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(v);
  return out;
}

// Vertical grid for the two charts that put HBAR on the x axis.
function XGrid({ min, max, x, bottom }: { min: number; max: number; x: (v: number) => number; bottom: number }) {
  return ticks(min, max).map((v) => (
    <g key={v}>
      <line className={v === 0 ? "zero" : "grid"} x1={x(v)} x2={x(v)} y1={0} y2={bottom} />
      <text x={x(v)} y={bottom + 16} textAnchor="middle">
        {hbar(v)}
      </text>
    </g>
  ));
}

export function LedgerChart() {
  const H = 320;
  const [L, R, T, B] = [52, 72, 8, 24];
  const points = fleets.flatMap((f) => f.series);
  const t0 = Math.min(...points.map((p) => p.t));
  const t1 = Math.max(...points.map((p) => p.t));
  const lo = Math.min(...points.map((p) => p.low));
  const hi = Math.max(...points.map((p) => p.high));
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const at = (t: number, v: number) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`;
  const years = [];
  for (let yr = new Date(t0).getUTCFullYear() + 1; Date.UTC(yr, 0, 1) <= t1; yr++) years.push(yr);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Net ledger over time for the three fleets, mean and 95% band">
      {ticks(lo, hi).map((v) => (
        <g key={v}>
          <line className={v === 0 ? "zero" : "grid"} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text x={L - 8} y={y(v) + 4} textAnchor="end">
            {hbar(v)}
          </text>
        </g>
      ))}
      {years.map((yr) => (
        <text key={yr} x={x(Date.UTC(yr, 0, 1))} y={H - 6} textAnchor="middle">
          {yr}
        </text>
      ))}
      {fleets.map((f) => {
        const last = f.series[f.series.length - 1];
        return (
          <g key={f.kind} className={`is-${f.kind}`}>
            <path
              className="band"
              d={`M${f.series.map((p) => at(p.t, p.low)).join("L")}L${[...f.series].reverse().map((p) => at(p.t, p.high)).join("L")}Z`}
            />
            <path className="line" d={`M${f.series.map((p) => at(p.t, p.mean)).join("L")}`} />
            {last && (
              <text className="name" x={x(last.t) + 8} y={y(last.mean) + 4}>
                {f.fleet}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function SeedChart() {
  const [L, R, ROW] = [72, 16, 44];
  const bottom = fleets.length * ROW;
  const nets = fleets.flatMap((f) => f.seedNets.map((s) => s.net));
  const [lo, hi] = [Math.min(...nets), Math.max(...nets)];
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R);

  return (
    <svg viewBox={`0 -8 ${W} ${bottom + 32}`} role="img" aria-label="Final net ledger of every seed, by fleet">
      <XGrid min={lo} max={hi} x={x} bottom={bottom} />
      {fleets.map((f, i) => {
        const cy = i * ROW + ROW / 2;
        const top = f.seedNets.reduce((a, b) => (b.net > a.net ? b : a));
        return (
          <g key={f.kind} className={`is-${f.kind}`}>
            <text className="name" x={0} y={cy + 4}>
              {f.fleet}
            </text>
            {f.seedNets.map((s) => (
              <circle key={s.seed} className="dot" cx={x(s.net)} cy={cy} r={5}>
                <title>{`${f.fleet}, seed ${s.seed}: ${formatHbar(s.net, "amount", { signed: true })}`}</title>
              </circle>
            ))}
            <line className="mean" x1={x(f.netMean)} x2={x(f.netMean)} y1={cy - 12} y2={cy + 12} />
            {f.kind === "evolved" && (
              <text x={x(top.net)} y={cy - 12} textAnchor="end">
                seed {top.seed}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function PriorChart() {
  const [L, R, ROW, GROUP] = [150, 16, 24, 62];
  const bottom = fleets.length * GROUP;
  const rows = fleets.flatMap((f, i) => [
    { f, label: livePrior, mean: f.netMean, low: f.ciLow, high: f.ciHigh, cy: i * GROUP + 16, hollow: false },
    ...(f.neutral ? [{ f, label: neutralPrior, ...f.neutral, cy: i * GROUP + 16 + ROW, hollow: true }] : []),
  ]);
  const lo = Math.min(...rows.map((r) => r.low));
  const hi = Math.max(...rows.map((r) => r.high));
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R);

  return (
    <svg viewBox={`0 -8 ${W} ${bottom + 32}`} role="img" aria-label="Net ledger of each fleet under the live and the neutral buyer prior">
      <XGrid min={lo} max={hi} x={x} bottom={bottom} />
      {rows.map((r) => (
        <g key={r.f.kind + r.label} className={`is-${r.f.kind}`}>
          {!r.hollow && (
            <text className="name" x={0} y={r.cy + 4}>
              {r.f.fleet}
            </text>
          )}
          <text x={L - 12} y={r.cy + 4} textAnchor="end">
            {r.label}
          </text>
          <line className="line" x1={x(r.low)} x2={x(r.high)} y1={r.cy} y2={r.cy} />
          <circle className={r.hollow ? "dot is-hollow" : "dot"} cx={x(r.mean)} cy={r.cy} r={5} />
          <title>{`${r.f.fleet}, ${r.label}: ${hbar(r.mean)} [${hbar(r.low)}; ${hbar(r.high)}] HBAR`}</title>
        </g>
      ))}
    </svg>
  );
}
