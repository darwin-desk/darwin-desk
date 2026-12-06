# Darwin Lab (imitation mode)

The live evolution engine replayed offline over recorded mainnet HBAR/SAUCE prices,
with no LLM and no network. Code: `apps/lab/src/lab.ts` (pure simulation),
`run.ts` (runner), `chart.ts` (hand-built SVG). Run: `node apps/lab/src/run.ts`.

## What is replayed

- Engine: `planEvolutionGeneration` from `@darwin/runway` unchanged: fitness
  `F = (G_external + G_reciprocal_net) − T_cost + λ·(1 − Brier)` (internal revenue excluded),
  single-gene bounded mutation, fleet cap 5, minimum fleet 2, retirement on balance
  below 0.05 HBAR or two lowest-fitness periods after the minimum sample
  (2 periods, 20 resolved signals). A generation every 2 hours, as live.
- Signal: `ruleSignal` from `@darwin/fleet` on a 3-hour window; resolution with the
  resolver's `isCorrect` / `brierScore`.
- Costs: `MODEL_COST_HBAR` per tick, and the hbar402 fresh check (0.01 HBAR) on every
  sale outside SURVIVAL, capped by the 2 HBAR/day spend shield.
- Data: `apps/lab/snapshots/prices-2026-12-05.json`, mainnet SaucerSwap V1 SAUCE/WHBAR
  pool, hourly, 2023-04-20 to 2026-12-04 (31 776 points). Source, range and step are in
  the file. The lab never touches the network; `fetch-prices.ts` is the one-off fetch.

Three fleets start from the live founders (news, flow, control) and differ only in a
newborn's genome: **evolved** (engine's mutation), **static** (parent's genome, never
changes), **random** (uniform random genome, ignores the parent). 10 seeds; bands are
95 % t-intervals of the mean.

The full assumption list is in `ASSUMPTIONS` at the top of `lab.ts` and in the
result file (`assumptions`). The key ones: external demand is 10 buyers/hour, each
buying with probability `max(0, 2a − 1) · max(0, 1 − price / 0.05)` where `a` is the
seller's accuracy under the live trader's Beta(2, 1) prior; the live trader is an
INTERNAL buyer (0.5 HBAR/day, 4 cycles/hour, never buys control-role agents); net
ledger is external revenue − costs, because internal purchases are our own money.

Unlike the live fleet, the Lab still counts INTERNAL revenue when it picks an agent's
mode, so the trader's purchases can make a parent SURPLUS and allow a birth; live mode
selection now counts only external and reciprocal revenue (`apps/fleet/src/mode.ts`).

## Result (2026-12-05 snapshot, 10 seeds)

| Fleet | Net ledger, HBAR (95 % CI) | Survival % | Alive at end | Births (mean) | Accuracy % |
|---|---|---|---|---|---|
| Evolved | 47.9 [−327.0, 422.9] | 98.5 [96.3, 100] | 1.7 [0.6, 2.8] | 768.6 | 44.0 |
| Static | 330.1 [219.4, 440.9] | 100.0 | 3.4 [2.5, 4.3] | 3245.2 | 43.3 |
| Random | −481.7 [−542.3, −421.2] | 91.7 [84.7, 98.7] | 1.9 [1.7, 2.1] | 10.7 | 41.6 |

Chart: `apps/lab/results/lab-2026-12-05.svg`.

Reading it honestly:

- **Evolution does not beat the static fleet here.** Static is positive in 10/10 seeds;
  evolved is negative in 7/10, and its mean is carried by one seed (+1466 HBAR).
  Random loses in every seed. Evolution beats random, not static.
- **No fleet learns to predict.** Accuracy stays at 42–44 % (below a coin flip, as the
  0.02 % HOLD band makes HOLD almost always wrong), so signal quality is not what
  separates the fleets.
- **The profit comes from churn, not from skill.** Buyers start every unknown seller at
  the Beta(2, 1) prior, so a newborn sells well until its first ~8 signals resolve. The
  static fleet breeds the most (3245 births) and harvests that prior most often.
  In several evolved seeds mutation raised `surplusThreshold` (0.2 → 3–4 HBAR), which
  slows breeding and so loses that harvest.
- **Sensitivity:** with a neutral Beta(1, 1) buyer prior, everything else unchanged,
  every fleet loses money: evolved −228.4 [−306.3, −150.6], static −345.4
  [−351.6, −339.2], random −526.5 [−572.0, −481.0]. In the result file under `sensitivity`.
- Survival is diluted by churn (thousands of agents ever lived), so "alive at end"
  is the more telling count.

Implication for the live design: a child starts with a clean reputation, so the
engine can profit by replacing sellers whose record is known with unknown ones. That
is a reputation reset, and it is worth saying in the demo rather than hiding.

## `GET /v1/lab`

Returns the newest `apps/lab/results/lab-*.json` as written:

```
{
  generatedAt, seeds: number[],
  snapshot: { file, source, from, to, stepMinutes, count },
  constants: { ...LAB },          // every number the model uses
  assumptions: string[],
  aggregates: [{                  // one per fleet: evolved, static, random
    kind,
    series: [{ ts, netLedger: {mean, low, high}, survivalRate: {mean, low, high} }],  // weekly
    summary: { netLedger, survivalRate, internalRevenue, alive: {mean, low, high}, births, accuracy }
  }],
  sensitivity: { label, prior: {wins, losses}, summaries: [{ kind, ...summary }] },
  runs: [{                        // 30 = 3 fleets x 10 seeds
    kind, seed,
    series: [{ ts, netLedger, alive, ever, survivalRate }],
    summary: { netLedger, externalRevenue, internalRevenue, costs, freshChecks, survivalRate,
               alive, ever, births, retiredForBalance, retiredForFitness, generations,
               resolvedSignals, accuracy },
    agentsTotal,
    agentsKept: [{ name, parent, generation, genome, bornAt, retiredAt, retiredFor,
                   externalRevenue, internalRevenue, costs }]   // founders + alive at end
  }]
}
```
