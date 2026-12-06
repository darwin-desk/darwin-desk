import type { Stats } from "../lineage.tsx";
import { HASHSCAN, MIRROR, TOPICS } from "./data";

type Metric = { label: string; value: string | null; source?: { href: string; text: string } };

// Values come from /v1/stats; without it each box keeps a visible placeholder.
export function Proof({ stats }: { stats: Stats | null }) {
  const show = (n: number | null | undefined) => (n === null || n === undefined ? null : String(n));
  const newsLedger = { href: `${HASHSCAN}/topic/${TOPICS.newsLedger}`, text: "news ledger ↗" };
  const metrics: Metric[] = [
    { label: "sales", value: show(stats?.sales), source: newsLedger },
    { label: "external buyers", value: show(stats?.externalCounterparties), source: newsLedger },
    // TODO(data): no single page lists every account we created (agents, internal accounts, INTERNAL payers)
    { label: "new Hedera accounts", value: show(stats?.accountsCreated) },
    // TODO(data): the count sums the latest sequence number of every topic; no single page shows it
    { label: "HCS messages", value: show(stats?.hcsMessages) },
    {
      label: "VERIFY_FAILED on the control agent",
      value: show(stats?.verifyFailedControl),
      source: { href: `${HASHSCAN}/topic/${TOPICS.decisions}`, text: "decisions topic ↗" },
    },
    {
      label: "births / retirements",
      value: stats?.births != null && stats.retirements != null ? `${stats.births} / ${stats.retirements}` : null,
      source: { href: `${HASHSCAN}/topic/${TOPICS.lineage}`, text: "lineage topic ↗" },
    },
  ];

  return (
    <section id="step-4">
      <span className="dd-kick is-proof">04 · DON&apos;T TRUST US — CHECK</span>
      <h2>Every claim has a receipt.</h2>
      <div className="dd-two">
        {metrics
          // a row with no real data behind it is not shown (0 external buyers)
          .filter((m) => !(m.label === "external buyers" && m.value === "0"))
          .map((m) => (
            <div className="dd-box" key={m.label}>
              {m.value === null ? <b className="dd-todo">[pending]</b> : <b>{m.value}</b>}
              <small>{m.label}</small>
              {m.source ? (
                <a href={m.source.href} target="_blank" rel="noreferrer">
                  {m.source.text}
                </a>
              ) : (
                <span className="dd-todo">verify ↗</span>
              )}
            </div>
          ))}
      </div>
      <span className="dd-links">
        <a href={`${MIRROR}/api/v1/topics/${TOPICS.newsLedger}/messages`} target="_blank" rel="noreferrer">
          Raw records on Hedera&apos;s public mirror node ↗
        </a>
      </span>
    </section>
  );
}
