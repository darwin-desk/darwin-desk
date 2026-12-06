import type { TraderControl } from "@darwin/shared";
import type { Stats } from "../lineage.tsx";
import { Count } from "./Count";
import { formatHbar } from "./format";
import { HASHSCAN, messageUrl, MIRROR, PUBLIC_API, TOPICS, type StoryData } from "./data";

type Metric = { label: string; value: number | string | null | undefined; source: { href: string; text: string } };

// Values come from /v1/stats; without it each box keeps a visible placeholder.
export function Proof({
  stats,
  trader,
  control,
}: {
  stats: Stats | null;
  trader: StoryData["trader"];
  control: TraderControl | null;
}) {
  const flowLedger = { href: `${HASHSCAN}/topic/${TOPICS.flowLedger}`, text: "flow ledger ↗" };
  const statsApi = { href: `${PUBLIC_API}/v1/stats`, text: "/v1/stats ↗" };
  const metrics: Metric[] = [
    { label: "sales", value: stats?.sales, source: statsApi },
    { label: "external buyers", value: stats?.externalCounterparties, source: flowLedger },
    // No single explorer page counts sales across ledgers, lists every account or sums every topic; these link to the API's own count.
    { label: "new Hedera accounts", value: stats?.accountsCreated, source: statsApi },
    { label: "HCS messages", value: stats?.hcsMessages, source: statsApi },
    {
      label: "VERIFY_FAILED on the control agent",
      value: stats?.verifyFailedControl,
      source: { href: `${HASHSCAN}/topic/${TOPICS.decisions}`, text: "decisions topic ↗" },
    },
    {
      label: "births / retirement records",
      value: stats?.births != null && stats.retirements != null ? `${stats.births} / ${stats.retirements}` : null,
      source: { href: `${HASHSCAN}/topic/${TOPICS.lineage}`, text: "lineage topic ↗" },
    },
  ];

  // Built from the live counters, so the sentence cannot disagree with the boxes above it.
  const ext = stats?.externalRevenue;
  const int = stats?.internalRevenue;
  const buyers = stats?.externalCounterparties;
  let revenue: string | null = null;
  if (ext != null && buyers != null) {
    const outside =
      buyers === 0
        ? "External revenue is 0 HBAR so far; every sale is internal."
        : `${formatHbar(ext)} from ${buyers} external ${buyers === 1 ? "buyer" : "buyers"} we do not run`;
    if (int == null || buyers === 0) revenue = outside;
    else
      revenue = `${int > ext ? "Most sales are our own buyers paying our own sellers:" : "Most revenue now comes from buyers outside the team:"} ${formatHbar(int)} from our own buyers, ${outside}.`;
  }

  return (
    <section id="step-4">
      <span className="dd-kick is-proof">04 · Don&apos;t trust us, check</span>
      <h2>Every claim has a receipt</h2>
      <div className="dd-two">
        {metrics
          // a counter the API could not read is left out, and so is a row with nothing behind it (0 external buyers)
          .filter((m) => m.value != null && !(m.label === "external buyers" && m.value === 0))
          .map((m) => (
            <div className="dd-box" key={m.label}>
              {typeof m.value === "number" ? <Count value={m.value} /> : <b>{m.value}</b>}
              <small>{m.label}</small>
              <a href={m.source.href} target="_blank" rel="noreferrer">
                {m.source.text}
              </a>
            </div>
          ))}
      </div>
      {revenue && <p className="dd-note">{revenue}</p>}
      {stats === null && <p className="dd-note">The API did not answer, so the counters are not shown.</p>}
      {/* Read only on the public site: no approve or emergency-stop control here. */}
      <div className="dd-box">
        <small>Trader agent · last decision</small>
        {trader.decision ? (
          <span className="dd-keys">
            <span>
              {trader.decision.value.action}
              {trader.decision.value.reason ? ` · ${trader.decision.value.reason}` : ""}
            </span>
            <a href={messageUrl(TOPICS.decisions, trader.decision.seq)} target="_blank" rel="noreferrer">
              decision on the mirror node ↗
            </a>
          </span>
        ) : (
          <span className="dd-todo">No trade decision could be read from the mirror node right now.</span>
        )}
        {trader.swap && (
          <a href={`${HASHSCAN}/transaction/${trader.swap.value.txId}`} target="_blank" rel="noreferrer">
            Last SaucerSwap swap on HashScan ({trader.swap.value.ts.slice(0, 10)}) ↗
          </a>
        )}
        {control && (
          <span>
            Control: emergency stop {control.emergencyStop ? "on" : "off"} · {control.pending.length} pending approvals · read
            only
          </span>
        )}
      </div>
      <span className="dd-links">
        <a href={`${MIRROR}/api/v1/topics/${TOPICS.flowLedger}/messages`} target="_blank" rel="noreferrer">
          Raw records on Hedera&apos;s public mirror node ↗
        </a>
      </span>
    </section>
  );
}
