import type { ReactNode } from "react";
import type { EnsAgentProfile } from "@darwin/ens";
import type { LineageEvent } from "@darwin/shared";
import { Count } from "./(story)/Count";
import { Hbar } from "./(story)/Hbar";

// GET /v1/stats; a field is null when the API could not read its source.
export interface Stats {
  sales: number | null;
  externalRevenue: number | null;
  internalRevenue: number | null;
  externalCounterparties: number | null;
  accountsCreated: number | null;
  verifyFailed: number | null;
  verifyFailedControl: number | null;
  resolutions: number | null;
  births: number | null;
  retirements: number | null;
  hcsMessages: number | null;
  agents: { alive: number; retired: number };
}

const STAT_FIELDS = [
  "sales",
  "externalRevenue",
  "internalRevenue",
  "externalCounterparties",
  "accountsCreated",
  "verifyFailed",
  "verifyFailedControl",
  "resolutions",
  "births",
  "retirements",
  "hcsMessages",
] as const;

export function parseStats(value: unknown): Stats {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  for (const field of STAT_FIELDS) {
    if (body[field] !== null && typeof body[field] !== "number") throw new Error(`stats.${field} must be a number or null`);
  }
  const agents = body["agents"] as Record<string, unknown> | undefined;
  if (typeof agents?.["alive"] !== "number" || typeof agents["retired"] !== "number") {
    throw new Error("stats.agents must have numeric alive and retired");
  }
  return body as unknown as Stats;
}


export function Counters({ stats }: { stats: Stats | string }) {
  if (typeof stats === "string") {
    return (
      <section>
        <h2>Proof counters</h2>
        <p className="bad">{stats}</p>
      </section>
    );
  }
  // Whole numbers count to their new value after a refresh; HBAR amounts and pairs stay plain text.
  const counters: [string, number | string | null | ReactNode][] = [
    ["Sales", stats.sales],
    ["External revenue", stats.externalRevenue === null ? null : <Hbar key="ext" value={stats.externalRevenue} />],
    ["Internal revenue", stats.internalRevenue === null ? null : <Hbar key="int" value={stats.internalRevenue} />],
    ["External counterparties", stats.externalCounterparties],
    ["VERIFY_FAILED · control", stats.verifyFailedControl],
    [
      "VERIFY_FAILED · other sellers",
      stats.verifyFailed === null || stats.verifyFailedControl === null ? null : stats.verifyFailed - stats.verifyFailedControl,
    ],
    ["Resolved signals", stats.resolutions],
    ["Births", stats.births],
    ["Retirements", stats.retirements],
    ["Agents alive / retired", `${stats.agents.alive} / ${stats.agents.retired}`],
    ["Accounts created", stats.accountsCreated],
    ["HCS messages", stats.hcsMessages],
  ];
  return (
    <section>
      <h2>Proof counters</h2>
      <div className="counters">
        {counters.map(([label, value]) => (
          <div key={label} className="counter">
            <div className="counter-value">{typeof value === "number" ? <Count value={value} /> : (value ?? "—")}</div>
            <div className="muted">{label}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Node({ agent, all }: { agent: EnsAgentProfile; all: EnsAgentProfile[] }) {
  const children = all.filter((a) => a.parent === agent.ensName);
  return (
    <li>
      <span className={agent.status === "retired" ? "muted" : undefined}>{agent.ensName}</span>{" "}
      <span className="muted">
        gen {agent.generation ?? "?"} · {agent.role ?? "?"} · {agent.status ?? "unknown"}
      </span>
      {children.length > 0 && (
        <ul>
          {children.map((child) => (
            <Node key={child.ensName} agent={child} all={all} />
          ))}
        </ul>
      )}
    </li>
  );
}

// Tree from ENS `parent` records (a child stores its parent's full name); events from HCS `lineage`.
export function Lineage({ agents, events }: { agents: EnsAgentProfile[] | string; events: LineageEvent[] | string }) {
  const names = typeof agents === "string" ? new Set<string>() : new Set(agents.map((a) => a.ensName));
  return (
    <section>
      <h2>Lineage</h2>
      {typeof agents === "string" ? (
        <p className="bad">{agents}</p>
      ) : (
        <ul className="tree">
          {/* A parent missing from the ENS index would orphan its child, so treat it as a root. */}
          {agents
            .filter((a) => a.parent === null || !names.has(a.parent))
            .map((root) => (
              <Node key={root.ensName} agent={root} all={agents} />
            ))}
        </ul>
      )}
      <h3>Births and retirements</h3>
      {typeof events === "string" ? (
        <p className="bad">{events}</p>
      ) : events.length === 0 ? (
        <p className="muted">No evolution events on HCS yet.</p>
      ) : (
        <div className="dd-table">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Event</th>
              <th>Agent</th>
              <th>Parent</th>
              <th>Generation</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e, i) => (
              <tr key={`${e.agent}-${e.ts}-${i}`}>
                <td className="mono">{e.ts.slice(0, 19).replace("T", " ")}</td>
                <td>{e.type}</td>
                <td>{e.agent}</td>
                <td>{e.parent ?? <span className="muted">—</span>}</td>
                <td>{e.generation}</td>
                <td className="wrap">{e.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </section>
  );
}
