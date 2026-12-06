import type { Metadata } from "next";
import { createEnsPublicClient, listAgents, readEnsEnv, type EnsAgentProfile } from "@darwin/ens";
import { decodeTopicMessage } from "@darwin/hedera";
import { AgentRecord, LedgerEvent, LineageEvent, TraderDecision, type Claim } from "@darwin/shared";
import { Counters, Lineage, parseStats, type Stats } from "../../lineage.tsx";
import { Footer } from "../Footer";
import { Header } from "../Header";
import { TOPICS } from "../data";
import { formatHbar } from "../format";
import { Hbar } from "../Hbar";
import { AutoRefresh } from "./AutoRefresh";
import { LiveHabitat, type HabitatEvent } from "./LiveHabitat";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";
const MIRROR_URL = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const LEDGER_ROWS = 25;
// Our operator account. Agents pay it a fixed per-call price for model calls: an internal accounting
// charge that the ledger records as EXTERNAL (README, "What is simulated").
const TREASURY = "0.0.11703392";

export const metadata: Metadata = {
  title: "Darwin Desk — live panel",
  description: "Counters, fleet, lineage and per-agent ledgers read from the API, ENS and Hedera, refreshed every 30 seconds.",
};

// Re-rendered at most every 30 s: rendering reads ENS and several mirror pages, and the
// fleet changes on a scale of hours. A visitor sees data up to 30 s old.
export const revalidate = 30;
const FETCH_CACHE = { next: { revalidate: 30 } };

// GET an API read endpoint; a string is the error to show in that section.
async function readApi<T>(path: string, parse: (body: unknown) => T): Promise<T | string> {
  try {
    const res = await fetch(`${API_URL}${path}`, FETCH_CACHE);
    if (!res.ok) return `GET ${path} answered HTTP ${res.status}`;
    return parse(await res.json());
  } catch (error) {
    return `${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

interface AgentLedger {
  ensName: string;
  topicId: string | null;
  events: LedgerEvent[];
}

// Agents are discovered from the ENS `agents` index (retired ones included, for the lineage tree)
// and each live agent's ledger topic comes from its `hcs.ledger` record (SPEC.md §6).
async function loadEns(): Promise<{ agents: EnsAgentProfile[]; ledgers: AgentLedger[] } | string> {
  try {
    const ens = readEnsEnv();
    const agents = await listAgents(createEnsPublicClient(ens.rpcUrl), ens.parentName);
    const ledgers = await Promise.all(
      agents
        .filter((agent) => agent.status === "alive")
        .map(async (agent) => {
        if (agent.ledgerTopicId === null) return { ensName: agent.ensName, topicId: null, events: [] };
        // Newest first; the shared reader pages oldest first, and reconciliation writes every minute.
        const res = await fetch(
          `${MIRROR_URL}/api/v1/topics/${agent.ledgerTopicId}/messages?order=desc&limit=${LEDGER_ROWS}`,
          FETCH_CACHE,
        );
        if (res.status === 404) return { ensName: agent.ensName, topicId: agent.ledgerTopicId, events: [] };
        if (!res.ok) throw new Error(`mirror HTTP ${res.status} for topic ${agent.ledgerTopicId}`);
        const body = (await res.json()) as { messages?: { message?: unknown }[] };
        const decoded = (body.messages ?? []).flatMap((m) => {
          try {
            return [decodeTopicMessage(String(m.message), LedgerEvent.parse)];
          } catch {
            return [];
          }
        });
        // Reconciliation re-publishes an intent with its new state and a new ts. Newest first:
        // the first record per intent_id is its current state, the last one its original time.
        const byIntent = new Map<string, LedgerEvent>();
        for (const e of decoded) {
          const latest = byIntent.get(e.intent_id);
          byIntent.set(e.intent_id, latest ? { ...latest, ts: e.ts } : e);
        }
        const events = [...byIntent.values()];
        return { ensName: agent.ensName, topicId: agent.ledgerTopicId, events };
      }),
    );
    return { agents, ledgers };
  } catch (error) {
    // RPC client errors quote the request URL, and SEPOLIA_RPC_URL can carry a provider key.
    console.error("panel: ENS or mirror read failed", error);
    return "ENS or mirror node unavailable; try again shortly.";
  }
}

// The newest INBOUND_SALE on a ledger topic, paging back from the newest message: a retired seller's
// last sale sits behind its later cost records (control's is more than 100 messages back).
async function latestSale(topicId: string): Promise<LedgerEvent | null> {
  let next: string | null = `/api/v1/topics/${topicId}/messages?order=desc&limit=100`;
  for (let page = 0; page < 5 && next !== null; page++) {
    const res = await fetch(`${MIRROR_URL}${next}`, FETCH_CACHE);
    if (!res.ok) return null;
    const body = (await res.json()) as { messages?: { message?: unknown }[]; links?: { next?: string | null } };
    for (const m of body.messages ?? []) {
      try {
        const event = decodeTopicMessage(String(m.message), LedgerEvent.parse);
        if (event.direction === "INBOUND_SALE") return event;
      } catch {
        // not a ledger event
      }
    }
    next = body.links?.next ?? null;
  }
  return null;
}

function TxLink({ txId }: { txId: string | null }) {
  if (txId === null) return <span className="muted">—</span>;
  return (
    <a href={`${HASHSCAN}/transaction/${txId}`} target="_blank" rel="noreferrer" className="mono">
      {txId.split("@")[0]}…
    </a>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const claimText = (c: Claim) => `net ${formatHbar(c.netPnl, "amount", { signed: true })}, accuracy ${pct(c.accuracy)}`;

// Darwin side: the trader's latest VERIFY_FAILED decision against the control agent. Naive side: the
// latest sale on that seller's ledger; the Darwin trader never paid it, so the payer is a buyer that did not verify.
function Scene({
  failed,
  naiveSale,
  archived,
}: {
  failed: TraderDecision | null | string;
  naiveSale: LedgerEvent | null;
  archived: boolean;
}) {
  if (typeof failed === "string") {
    return (
      <section>
        <h2>Same seller, same claim</h2>
        <p className="bad">{failed}</p>
      </section>
    );
  }
  const check = failed?.claimCheck;
  if (!failed || !check) {
    return (
      <section>
        <h2>Same seller, same claim</h2>
        <p className="muted">The trader has not logged a VERIFY_FAILED against the control agent yet.</p>
      </section>
    );
  }
  return (
    <section>
      <h2>Same seller, same claim</h2>
      {archived && <h3>Last refusal before control retired · 5 Dec</h3>}
      <p className="muted">
        {failed.seller} publishes its claim on ENS. The control agent is deliberately misconfigured.
      </p>
      <div className="scene">
        <article className="buyer">
          <h3>Naive buyer</h3>
          <dl>
            <dt>ENS claim</dt>
            <dd>{claimText(check.claimed)}</dd>
            <dt>Recomputed from HCS</dt>
            <dd className="muted">not checked</dd>
            <dt>Paid</dt>
            {naiveSale ? (
              <dd className="bad">
                <Hbar value={naiveSale.settled} />
              </dd>
            ) : (
              <dd className="muted">no sale on the seller's ledger yet</dd>
            )}
            <dt>Transaction</dt>
            <dd>
              <TxLink txId={naiveSale?.tx_id ?? null} />
            </dd>
          </dl>
        </article>
        <article className="buyer">
          <h3>Darwin buyer</h3>
          <dl>
            <dt>ENS claim</dt>
            <dd>{claimText(check.claimed)}</dd>
            <dt>Recomputed from HCS</dt>
            <dd>{claimText(check.recomputed)}</dd>
            <dt>Paid</dt>
            <dd className="good">0 HBAR</dd>
            <dt>Decision</dt>
            <dd>
              <span className="badge bad">{check.status}</span> logged to HCS <code>decisions</code>{" "}
              <span className="muted mono">{failed.ts.slice(0, 19).replace("T", " ")}</span>
            </dd>
          </dl>
        </article>
      </div>
    </section>
  );
}

function Fleet({ fleet }: { fleet: AgentRecord[] | string }) {
  if (typeof fleet === "string") {
    return (
      <section>
        <h2>Fleet</h2>
        <p className="bad">{fleet}</p>
      </section>
    );
  }
  return (
    <section>
      <h2>Fleet</h2>
      <div className="dd-table">
      <table>
        <thead>
          <tr>
            <th>Agent</th>
            <th>Role</th>
            <th>Status</th>
            <th>Mode</th>
            <th>Price</th>
            <th>Generation</th>
            <th>Account</th>
          </tr>
        </thead>
        <tbody>
          {fleet.map((agent) => (
            <tr key={agent.name} className={agent.status === "retired" ? "muted" : undefined}>
              <td>{agent.ensName}</td>
              <td>{agent.role === "control" ? <span className="badge bad">control (misconfigured)</span> : agent.role}</td>
              <td>{agent.status}</td>
              <td>{agent.mode}</td>
              <td>
                <Hbar value={agent.price} kind="price" />
              </td>
              <td>{agent.generation}</td>
              <td>
                <a href={`${HASHSCAN}/account/${agent.hederaAccountId}`} target="_blank" rel="noreferrer" className="mono">
                  {agent.hederaAccountId}
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </section>
  );
}

function Ledger({ ensName, topicId, events }: AgentLedger) {
  return (
    <section>
      <h3>
        Ledger · {ensName}{" "}
        {topicId === null ? (
          <span className="bad">no hcs.ledger record</span>
        ) : (
          <a href={`${HASHSCAN}/topic/${topicId}`} target="_blank" rel="noreferrer" className="mono">
            {topicId}
          </a>
        )}
      </h3>
      {events.length === 0 ? (
        <p className="muted">No events yet.</p>
      ) : (
        <div className="dd-table">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Direction</th>
              <th>Counterparty</th>
              <th>Settled</th>
              <th>Net margin</th>
              <th>Reconciliation</th>
              <th>Transaction</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              // One row per intent, so a refresh keeps existing rows mounted; a row first seen within
              // 90 s of its record (the mirror node lags) is highlighted once.
              <tr key={e.intent_id} className={Date.now() - Date.parse(e.ts) < 90_000 ? "is-fresh" : undefined}>
                <td className="mono">{e.ts.slice(11, 19)}</td>
                <td>{e.direction === "INBOUND_SALE" ? "sale" : "cost"}</td>
                <td>
                  <span className="mono">{e.counterparty}</span> <span className="muted">{e.counterparty_type}</span>
                  {e.direction === "OUTBOUND_COST" && e.counterparty === TREASURY && (
                    <> <span className="badge">internal accounting</span></>
                  )}
                </td>
                <td>
                  <Hbar value={e.settled} unit={false} />
                </td>
                <td className={e.net_margin < 0 ? "bad" : "good"}>
                  <Hbar value={e.net_margin} unit={false} />
                </td>
                <td>
                  {e.reconciliation}
                  {e.action_taken && <div className="muted">{e.action_taken}</div>}
                </td>
                <td>
                  <TxLink txId={e.tx_id} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </section>
  );
}

const label = (ensName: string) => ensName.split(".")[0] ?? ensName;

// The live scene's records: the ledgers this page already read plus births and retirements, newest first.
function habitatEvents(ledgers: AgentLedger[] | string, lineage: LineageEvent[] | string): HabitatEvent[] {
  const fromLedgers = (typeof ledgers === "string" ? [] : ledgers).flatMap((ledger) =>
    ledger.events.map((e): HabitatEvent => {
      const sale = e.direction === "INBOUND_SALE";
      return {
        key: e.intent_id,
        kind: sale ? (e.counterparty_type === "EXTERNAL" ? "external-sale" : "internal-sale") : "cost",
        agent: label(ledger.ensName),
        ts: e.ts,
        amount: formatHbar(sale ? e.settled : -e.settled, sale ? "price" : "amount", { signed: true }),
        detail: `${sale ? `from ${e.counterparty} ${e.counterparty_type}` : (e.action_taken ?? `to ${e.counterparty}`)} · ${e.reconciliation}`,
        href: e.tx_id ? `${HASHSCAN}/transaction/${e.tx_id}` : ledger.topicId ? `${HASHSCAN}/topic/${ledger.topicId}` : null,
      };
    }),
  );
  const fromLineage = (typeof lineage === "string" ? [] : lineage)
    .filter((e) => e.type !== "BIRTH_REJECTED")
    .map(
      (e): HabitatEvent => ({
        key: `${e.type}-${e.agent}-${e.ts}`,
        kind: e.type === "BIRTH" ? "birth" : "retirement",
        agent: label(e.agent),
        ts: e.ts,
        amount: null,
        detail: e.type === "BIRTH" && e.parent ? `child of ${label(e.parent)}` : e.reason,
        href: `${HASHSCAN}/topic/${TOPICS.lineage}`,
      }),
    );
  return [...fromLedgers, ...fromLineage].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 20);
}

export default async function Home() {
  const [fleet, ens, decisions, stats, lineage] = await Promise.all([
    readApi("/v1/fleet", (body) => AgentRecord.array().parse((body as { agents?: unknown }).agents)),
    loadEns(),
    // Filtered by the API: the last VERIFY_FAILED can be older than the newest 100 decisions.
    readApi("/v1/trader/decisions?action=VERIFY_FAILED", (body) =>
      TraderDecision.array().parse((body as { decisions?: unknown }).decisions),
    ),
    readApi<Stats>("/v1/stats", parseStats),
    readApi("/v1/lineage", (body) => LineageEvent.array().parse((body as { events?: unknown }).events)),
  ]);
  const ledgers = typeof ens === "string" ? ens : ens.ledgers;
  // Only the control agent: earlier VERIFY_FAILED records against honest sellers were false failures (README).
  let failed =
    typeof decisions === "string"
      ? decisions
      : (decisions.find((d) => d.seller?.startsWith("control.") && d.claimCheck !== null) ?? null);
  // No VERIFY_FAILED among the decisions the API returned: fall back to control's last one on HCS, decisions #197.
  let archived = false;
  if (failed === null) {
    failed = await fetch(`${MIRROR_URL}/api/v1/topics/${TOPICS.decisions}/messages/197`, FETCH_CACHE)
      .then(async (res) => (res.ok ? decodeTopicMessage(String(((await res.json()) as { message?: unknown }).message), TraderDecision.parse) : null))
      .catch(() => null);
    archived = failed !== null;
  }
  let naiveSale: LedgerEvent | null = null;
  if (failed !== null && typeof failed !== "string" && typeof ens !== "string") {
    // The seller's ledger topic comes from ENS; a retired seller has no ledger in `ledgers`.
    const topicId = ens.agents.find((agent) => agent.ensName === failed.seller)?.ledgerTopicId;
    naiveSale = topicId ? await latestSale(topicId).catch(() => null) : null;
  }
  const events = habitatEvents(ledgers, lineage);
  const sale = events.find((e) => e.kind === "external-sale" || e.kind === "internal-sale");
  const minutes = sale ? Math.max(0, Math.round((Date.now() - Date.parse(sale.ts)) / 60_000)) : 0;
  const lastSale = sale
    ? `last sale · ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`} ago`
    : "no sale among the latest records";
  return (
    <>
      <Header />
      <main className="dd-panel">
        <div className="dd-ambient" aria-hidden="true" />
        <span className="dd-kick is-proof">Live panel · Hedera testnet</span>
        <h1>The raw records</h1>
        <p className="dd-lead">
          Fleet, decisions and counters come from the API; agents and ledgers are read from ENS and HCS. Refreshed every 30 seconds.
        </p>
        <AutoRefresh renderedAt={Date.now()} />
      <Counters stats={stats} />
      {typeof fleet !== "string" && (
        <LiveHabitat
          agents={fleet.map((a) => ({
            name: a.name,
            role: a.role,
            status: a.status,
            generation: a.generation,
            parent: a.parent === null ? null : label(a.parent),
          }))}
          events={events}
          lastSale={lastSale}
        />
      )}
      <Scene failed={failed} naiveSale={naiveSale} archived={archived} />
      <Fleet fleet={fleet} />
      <Lineage agents={typeof ens === "string" ? ens : ens.agents} events={lineage} />
      {typeof ledgers === "string" ? (
        <section>
          <h2>Ledgers</h2>
          <p className="bad">{ledgers}</p>
        </section>
      ) : (
        ledgers.map((ledger) => <Ledger key={ledger.ensName} {...ledger} />)
      )}
      </main>
      <Footer />
    </>
  );
}
