import { createEnsPublicClient, listLiveAgents, readEnsEnv } from "@darwin/ens";
import { decodeTopicMessage } from "@darwin/hedera";
import { AgentRecord, LedgerEvent, TraderDecision, type Claim } from "@darwin/shared";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";
const MIRROR_URL = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const LEDGER_ROWS = 25;

// Rendered per request: the fleet changes as agents are born and retired.
export const dynamic = "force-dynamic";

async function loadFleet(): Promise<AgentRecord[] | string> {
  try {
    const res = await fetch(`${API_URL}/v1/fleet`, { cache: "no-store" });
    if (!res.ok) return `GET /v1/fleet answered HTTP ${res.status}`;
    const body = (await res.json()) as { agents?: unknown };
    return AgentRecord.array().parse(body.agents);
  } catch (error) {
    return `API unreachable at ${API_URL}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function loadDecisions(): Promise<TraderDecision[] | string> {
  try {
    const res = await fetch(`${API_URL}/v1/trader/decisions`, { cache: "no-store" });
    if (!res.ok) return `GET /v1/trader/decisions answered HTTP ${res.status}`;
    const body = (await res.json()) as { decisions?: unknown };
    return TraderDecision.array().parse(body.decisions);
  } catch (error) {
    return `API unreachable at ${API_URL}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

interface AgentLedger {
  ensName: string;
  topicId: string | null;
  events: LedgerEvent[];
}

// Agents are discovered from the ENS `agents` index and each ledger topic comes from the
// agent's `hcs.ledger` record (SPEC.md §6), so the panel needs nothing from the API here.
async function loadLedgers(): Promise<AgentLedger[] | string> {
  try {
    const ens = readEnsEnv();
    const agents = await listLiveAgents(createEnsPublicClient(ens.rpcUrl), ens.parentName);
    return await Promise.all(
      agents.map(async (agent) => {
        if (agent.ledgerTopicId === null) return { ensName: agent.ensName, topicId: null, events: [] };
        // Newest first; the shared reader pages oldest first, and reconciliation writes every minute.
        const res = await fetch(
          `${MIRROR_URL}/api/v1/topics/${agent.ledgerTopicId}/messages?order=desc&limit=${LEDGER_ROWS}`,
          { cache: "no-store" },
        );
        if (res.status === 404) return { ensName: agent.ensName, topicId: agent.ledgerTopicId, events: [] };
        if (!res.ok) throw new Error(`mirror HTTP ${res.status} for topic ${agent.ledgerTopicId}`);
        const body = (await res.json()) as { messages?: { message?: unknown }[] };
        const events = (body.messages ?? []).flatMap((m) => {
          try {
            return [decodeTopicMessage(String(m.message), LedgerEvent.parse)];
          } catch {
            return [];
          }
        });
        return { ensName: agent.ensName, topicId: agent.ledgerTopicId, events };
      }),
    );
  } catch (error) {
    return `Ledgers unavailable: ${error instanceof Error ? error.message : String(error)}`;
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
        <p className="muted">No VERIFY_FAILED decision on HCS yet.</p>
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
      <table>
        <thead>
          <tr>
            <th>Agent</th>
            <th>Role</th>
            <th>Mode</th>
            <th>Price</th>
            <th>Generation</th>
            <th>Account</th>
          </tr>
        </thead>
        <tbody>
          {fleet.map((agent) => (
            <tr key={agent.name}>
              <td>{agent.ensName}</td>
              <td>{agent.role === "control" ? <span className="badge bad">control (misconfigured)</span> : agent.role}</td>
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
      )}
    </section>
  );
}

export default async function Home() {
  const [fleet, ledgers, decisions] = await Promise.all([loadFleet(), loadLedgers(), loadDecisions()]);
  return (
    <main>
      <header>
        <h1>Darwin Desk</h1>
        <p className="muted">Hedera testnet · fleet and decisions from the API, ledgers from ENS and HCS</p>
      </header>
      <Scene decisions={decisions} ledgers={ledgers} />
      <Fleet fleet={fleet} />
      {typeof ledgers === "string" ? (
        <section>
          <h2>Ledgers</h2>
          <p className="bad">{ledgers}</p>
        </section>
      ) : (
        ledgers.map((ledger) => <Ledger key={ledger.ensName} {...ledger} />)
      )}
    </main>
  );
}
