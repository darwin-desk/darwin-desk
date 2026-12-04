import { AgentRecord, type Claim, type LedgerEvent } from "@darwin/shared";
import { darwinDecision, ledgers, naiveDecision, naivePaid } from "./mock.ts";

const HASHSCAN = "https://hashscan.io/testnet";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";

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

function TxLink({ txId }: { txId: string | null }) {
  if (txId === null) return <span className="muted">—</span>;
  return (
    <a href={`${HASHSCAN}/transaction/${txId}`} target="_blank" rel="noreferrer" className="mono">
      {txId.split("@")[0]}…
    </a>
  );
}

const hbar = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)} HBAR`;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const claimText = (c: Claim) => `net ${hbar(c.netPnl)}, accuracy ${pct(c.accuracy)}`;

function Scene() {
  const check = darwinDecision.claimCheck;
  if (check === null) return null;
  return (
    <section>
      <h2>Same seller, same claim</h2>
      <p className="muted">
        The control agent ({darwinDecision.seller}) publishes an inflated claim on ENS. It is deliberately misconfigured.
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
            <dd className="bad">{naivePaid.toFixed(2)} HBAR</dd>
            <dt>Transaction</dt>
            <dd>
              <TxLink txId={naiveDecision.txId} />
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
              <span className="badge bad">{check.status}</span> logged to HCS <code>decisions</code>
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

function Ledger({ name, events }: { name: string; events: LedgerEvent[] }) {
  return (
    <section>
      <h3>
        Ledger · <code>ledger-{name}</code>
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
            {events.map((e) => (
              <tr key={e.intent_id}>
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
  const fleet = await loadFleet();
  return (
    <main>
      <header>
        <h1>Darwin Desk</h1>
        <p className="muted">Hedera testnet · fleet from the API; scene and ledgers are mock data</p>
      </header>
      <Scene />
      <Fleet fleet={fleet} />
      {Object.entries(ledgers).map(([name, events]) => (
        <Ledger key={name} name={name} events={events} />
      ))}
    </main>
  );
}
