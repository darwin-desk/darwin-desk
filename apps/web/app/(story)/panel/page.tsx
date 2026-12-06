import type { Metadata } from "next";
import { createEnsPublicClient, listAgents, readEnsEnv, type EnsAgentProfile } from "@darwin/ens";
import { decodeTopicMessage } from "@darwin/hedera";
import { AgentRecord, LedgerEvent, LineageEvent, TraderDecision, type Claim } from "@darwin/shared";
import { Counters, Lineage, parseStats, type Stats } from "../../lineage.tsx";
import { Footer } from "../Footer";
import { Header } from "../Header";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";
const MIRROR_URL = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const LEDGER_ROWS = 25;

export const metadata: Metadata = {
  title: "Darwin Desk — live panel",
  description: "Counters, fleet, lineage and per-agent ledgers read from the API, ENS and Hedera on every request.",
};

// Rendered per request: the fleet changes as agents are born and retired.
export const dynamic = "force-dynamic";

// GET an API read endpoint; a string is the error to show in that section.
async function readApi<T>(path: string, parse: (body: unknown) => T): Promise<T | string> {
  try {
    const res = await fetch(`${API_URL}${path}`, { cache: "no-store" });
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
          { cache: "no-store" },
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
    return `ENS or mirror node unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function TxLink({ txId }: { txId: string | null }) {
  if (txId === null) return <span className="muted">—</span>;
  return (
    <a href={`${HASHSCAN}/transaction/${txId}`} target="_blank" rel="noreferrer" className="mono">
      {txId.split("@")[0]}…
    </a>
  );
}

// Three decimals: per-signal prices are thousandths of an HBAR.
const hbar = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(3)} HBAR`;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const claimText = (c: Claim) => `net ${hbar(c.netPnl)}, accuracy ${pct(c.accuracy)}`;

// Darwin side: the trader's latest VERIFY_FAILED decision. Naive side: the latest sale on that
// seller's ledger; the Darwin trader never paid it, so the payer is a buyer that did not verify.
function Scene({ decisions, ledgers }: { decisions: TraderDecision[] | string; ledgers: AgentLedger[] | string }) {
  if (typeof decisions === "string") {
    return (
      <section>
        <h2>Same seller, same claim</h2>
        <p className="bad">{decisions}</p>
      </section>
    );
  }
  const failed = decisions.find((d) => d.action === "VERIFY_FAILED" && d.claimCheck !== null);
  const check = failed?.claimCheck;
  if (!failed || !check) {
    return (
      <section>
        <h2>Same seller, same claim</h2>
        <p className="muted">
          None of the trader&apos;s latest decisions is a VERIFY_FAILED: the control agent is retired. Its last refusal is{" "}
          <a href={`${MIRROR_URL}/api/v1/topics/0.0.11730786/messages/197`} target="_blank" rel="noreferrer">
            decisions #197 ↗
          </a>
        </p>
      </section>
    );
  }
  const sellerLedger = typeof ledgers === "string" ? undefined : ledgers.find((l) => l.ensName === failed.seller);
  const naiveSale = sellerLedger?.events.find((e) => e.direction === "INBOUND_SALE");
  return (
    <section>
      <h2>Same seller, same claim</h2>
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
              <dd className="bad">{naiveSale.settled} HBAR</dd>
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
              <td>{agent.price} HBAR</td>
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
            {events.map((e, i) => (
              <tr key={`${e.intent_id}-${i}`}>
                <td className="mono">{e.ts.slice(11, 19)}</td>
                <td>{e.direction === "INBOUND_SALE" ? "sale" : "cost"}</td>
                <td>
                  <span className="mono">{e.counterparty}</span> <span className="muted">{e.counterparty_type}</span>
                </td>
                <td>{e.settled.toFixed(3)}</td>
                <td className={e.net_margin < 0 ? "bad" : "good"}>{e.net_margin.toFixed(3)}</td>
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

export default async function Home() {
  const [fleet, ens, decisions, stats, lineage] = await Promise.all([
    readApi("/v1/fleet", (body) => AgentRecord.array().parse((body as { agents?: unknown }).agents)),
    loadEns(),
    readApi("/v1/trader/decisions", (body) => TraderDecision.array().parse((body as { decisions?: unknown }).decisions)),
    readApi<Stats>("/v1/stats", parseStats),
    readApi("/v1/lineage", (body) => LineageEvent.array().parse((body as { events?: unknown }).events)),
  ]);
  const ledgers = typeof ens === "string" ? ens : ens.ledgers;
  return (
    <>
      <Header />
      <main className="dd-panel">
        <span className="dd-kick is-proof">LIVE PANEL · HEDERA TESTNET</span>
        <h1>The raw records.</h1>
        <p className="dd-lead">
          Fleet, decisions and counters come from the API; agents and ledgers are read from ENS and HCS on every request.
        </p>
      <Counters stats={stats} />
      <Scene decisions={decisions} ledgers={ledgers} />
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
