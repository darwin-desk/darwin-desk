"use client";

import { useEffect, useRef, useState } from "react";
import { Agent, type AgentKind } from "../Agent";
import "./habitat.css";

export interface HabitatAgent {
  name: string;
  role: string;
  status: string;
  generation: number;
  /** Parent's label, null for a founder. */
  parent: string | null;
}

/** One real record from an HCS ledger or the lineage topic; nothing here is invented for the scene. */
export interface HabitatEvent {
  key: string;
  kind: "external-sale" | "internal-sale" | "cost" | "birth" | "retirement";
  /** Agent label, e.g. `flow`. */
  agent: string;
  ts: string;
  amount: string | null;
  detail: string;
  href: string | null;
}

type Point = [number, number];
const VISITOR: Point = [50, 14];
const INSPECTOR: Point = [82, 46];

interface Flight {
  id: string;
  from: Point;
  to: Point;
  tone: string;
  label: string | null;
  at: Point;
}

const TAG: Record<HabitatEvent["kind"], [string, string]> = {
  "external-sale": ["SALE", "proof"],
  "internal-sale": ["SALE", "money"],
  cost: ["COST", "ochre"],
  birth: ["BORN", "money"],
  retirement: ["RETIRED", "muted"],
};

function look(agent: HabitatAgent): [AgentKind, string, string] {
  if (agent.generation > 0) return ["newborn", "Newborn", "money"];
  if (agent.role === "control") return ["control", "Control", "refuse"];
  return agent.name === "news" ? ["scout", "Scout", "money"] : ["tracker", "Tracker", "ochre"];
}

export function LiveHabitat({ agents, events, lastSale }: { agents: HabitatAgent[]; events: HabitatEvent[]; lastSale: string }) {
  const alive = agents.filter((a) => a.status === "alive");
  const retired = agents.filter((a) => a.status !== "alive").slice(-3);
  // Live sellers sit on an arc on the left, evenly spaced top to bottom.
  const spot = new Map<string, Point>();
  alive.forEach((a, i) => {
    const t = (i + 0.5) / alive.length;
    spot.set(a.name, [27 - 9 * Math.sin(Math.PI * t), 18 + 60 * t]);
  });

  const [flights, setFlights] = useState<Flight[]>([]);
  const [ripples, setRipples] = useState<{ id: string; at: Point }[]>([]);
  // Keys already on screen. Only records that arrive after the first render play, plus the newest three once at load.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = seen.current ?? new Set<string>();
    const fresh = (seen.current === null ? events.slice(0, 3) : events.filter((e) => !known.has(e.key))).reverse();
    seen.current = new Set([...known, ...events.map((e) => e.key)]);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timers = fresh.map((e, i) =>
      setTimeout(() => {
        const at = spot.get(e.agent);
        if (!at) return;
        const id = `${e.key}-${Date.now()}`;
        if (e.kind === "birth") {
          setRipples((r) => [...r, { id, at }]);
          setTimeout(() => setRipples((r) => r.filter((x) => x.id !== id)), 5000);
          return;
        }
        if (e.kind === "retirement") return;
        const [from, to]: [Point, Point] =
          e.kind === "cost" ? [at, [3, at[1]]] : [e.kind === "external-sale" ? VISITOR : INSPECTOR, at];
        setFlights((f) => [...f, { id, from, to, tone: TAG[e.kind][1], label: e.amount, at }]);
        setTimeout(() => setFlights((f) => f.filter((x) => x.id !== id)), 3200);
      }, i * 800),
    );
    return () => timers.forEach(clearTimeout);
    // `spot` is rebuilt from `agents` on every render; the effect only needs to run when records change.
  }, [events]);

  // The feed stops moving while the pointer is over it, so a link does not slide away from the cursor.
  const [frozen, setFrozen] = useState<HabitatEvent[] | null>(null);
  const rows = frozen ?? events.slice(0, 8);

  const line = (a: Point, b: Point, tone: string, dashed = false) => (
    <line
      key={`${a.join()}-${b.join()}`}
      className={`dd-edge is-${tone}`}
      x1={a[0]}
      y1={a[1]}
      x2={b[0]}
      y2={b[1]}
      strokeDasharray={dashed ? "4 4" : undefined}
    />
  );

  return (
    <section className="dd-habitat">
      <h2>Live fleet</h2>
      <p className="muted">
        Every dot is a record that reached this page from an HCS ledger; each one is listed below with its link. When
        nothing new is written, nothing moves.
      </p>
      <span className="dd-habitat-note">{lastSale}</span>
      <div className="dd-habitat-canvas">
        <svg className="dd-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {alive.map((a) => line(VISITOR, spot.get(a.name)!, "proof", true))}
          {alive.map((a) => line(INSPECTOR, spot.get(a.name)!, "line"))}
          {alive.flatMap((a) => {
            const parent = a.parent === null ? undefined : spot.get(a.parent);
            return parent ? [line(parent, spot.get(a.name)!, "money", true)] : [];
          })}
        </svg>
        {ripples.map((r) => (
          <span key={r.id} className="dd-ripple" style={{ left: `${r.at[0]}%`, top: `${r.at[1]}%` }} />
        ))}
        {flights.map((f) => (
          <span key={f.id}>
            <span
              className={`dd-dot dd-fly is-${f.tone}`}
              style={{
                left: `${f.from[0]}%`,
                top: `${f.from[1]}%`,
                ["--dx" as string]: f.to[0] - f.from[0],
                ["--dy" as string]: f.to[1] - f.from[1],
              }}
            />
            {f.label && (
              <span
                className={`dd-fly-label is-${f.tone}`}
                // a sale and the fresh check it pays for arrive together: income shows above the seller, the cost beside it
                style={f.tone === "ochre" ? { left: `${f.at[0] - 8}%`, top: `${f.at[1] + 4}%` } : { left: `${f.at[0]}%`, top: `${f.at[1] - 9}%` }}
              >
                {f.label}
              </span>
            )}
          </span>
        ))}
        <div className="dd-node" style={{ left: `${VISITOR[0]}%`, top: `${VISITOR[1]}%` }}>
          <Agent kind="visitor" size={72} />
          <span className="dd-role is-violet">Visitor</span>
          <span className="dd-name">external buyer</span>
        </div>
        <div className="dd-node" style={{ left: `${INSPECTOR[0]}%`, top: `${INSPECTOR[1]}%` }}>
          <Agent kind="inspector" size={84} />
          <span className="dd-role is-proof">Inspector</span>
          <span className="dd-name">trader agent</span>
        </div>
        {alive.map((a) => {
          const [kind, role, tone] = look(a);
          const at = spot.get(a.name)!;
          return (
            <div key={a.name} className="dd-node" style={{ left: `${at[0]}%`, top: `${at[1]}%` }}>
              <Agent kind={kind} size={alive.length > 2 ? 52 : 64} />
              <span className={`dd-role is-${tone}`}>{role}</span>
              <span className="dd-name">{a.name}</span>
            </div>
          );
        })}
        <div className="dd-habitat-retired">
          {retired.map((a) => (
            <div key={a.name}>
              <Agent kind="ghost" size={40} />
              <span className="dd-name">{a.name} · retired</span>
            </div>
          ))}
        </div>
      </div>
      {events.length === 0 ? (
        <p className="muted">No ledger or lineage record could be read right now.</p>
      ) : (
        <ol className="dd-feed" onMouseEnter={() => setFrozen(events.slice(0, 8))} onMouseLeave={() => setFrozen(null)}>
          {rows.map((e) => (
            <li key={e.key}>
              <b className={`is-${TAG[e.kind][1]}`}>{TAG[e.kind][0]}</b>
              <span>
                {e.amount ? `${e.amount} · ` : ""}
                {e.agent} · {e.detail}
              </span>
              <time dateTime={e.ts}>{e.ts.slice(11, 19)} UTC</time>
              {e.href && (
                <a href={e.href} target="_blank" rel="noreferrer">
                  record ↗
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
