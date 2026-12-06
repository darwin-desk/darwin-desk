"use client";

import { useEffect, useState } from "react";
import { Agent, type AgentKind } from "./Agent";

type Slot = "visitor" | "scout" | "tracker" | "inspector" | "control" | "newborn";
type Tone = "money" | "proof" | "refuse" | "muted";
type Dot = "visitor-scout" | "inspector-scout" | "inspector-tracker" | "inspector-newborn" | "refused";

interface Scene {
  ring: "money" | "proof" | "refuse";
  cap: string;
  tone: Tone;
  focus: Slot[] | "all";
  dots: Dot[];
  events: [code: string, tone: Tone, text: string][];
  badge?: true;
  // after Evolve: control is retired (ghost) and flow-g1 is born from the tracker
  evolved?: true;
}

const POS: Record<Slot, [number, number]> = {
  visitor: [50, 14],
  scout: [24, 34],
  tracker: [24, 74],
  inspector: [76, 48],
  // 72 rather than the template's 80 keeps its label clear of the event cards
  control: [52, 72],
  newborn: [44, 52],
};

const DUR: Record<Dot, number> = {
  "visitor-scout": 2.6,
  "inspector-scout": 2.2,
  "inspector-tracker": 2.8,
  "inspector-newborn": 2.0,
  refused: 2.4,
};

const PARENT = ".darwin-desk-s3-5bf212.eth";

// TODO(data): event texts come from public/story-events.json (real HCS records). LOSS_MAKING has no
// live record yet, so it has no card; an event type that has not happened is not shown.
const PENDING = "[from story-events]";

const SCENES: Scene[] = [
  { ring: "money", cap: "Fleet · live", tone: "money", focus: "all", dots: ["visitor-scout", "inspector-scout", "inspector-tracker"], events: [] },
  {
    ring: "money",
    cap: "01 · Pays its own way",
    tone: "money",
    focus: ["visitor", "scout"],
    dots: ["visitor-scout"],
    events: [
      ["SALE", "money", PENDING],
      ["PRICE_UP", "money", PENDING],
    ],
  },
  {
    ring: "proof",
    cap: "02 · Verified before you pay",
    tone: "proof",
    focus: ["inspector", "control"],
    dots: ["refused"],
    badge: true,
    events: [["VERIFY_FAILED", "refuse", PENDING]],
  },
  {
    ring: "refuse",
    cap: "03 · Natural selection",
    tone: "refuse",
    focus: ["control", "tracker", "newborn"],
    dots: ["inspector-newborn"],
    evolved: true,
    events: [
      ["RETIRED", "muted", PENDING],
      ["BORN", "money", PENDING],
    ],
  },
  {
    ring: "proof",
    cap: "04 · Every event is on Hedera",
    tone: "proof",
    focus: "all",
    dots: ["visitor-scout", "inspector-scout"],
    evolved: true,
    events: [["HCS", "proof", "every step above is a Hedera transaction or HCS message"]],
  },
  // TODO(data): switch to live mirror-node mode here
  {
    ring: "money",
    cap: "05 · Now live",
    tone: "money",
    focus: "all",
    dots: ["visitor-scout", "inspector-scout", "inspector-tracker", "inspector-newborn"],
    evolved: true,
    events: [],
  },
];

export function Stage() {
  const [step, setStep] = useState(0);

  // The active chapter is the last one whose top edge has passed 55% of the viewport.
  useEffect(() => {
    const visible = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = Number(entry.target.id.slice("step-".length));
          if (entry.isIntersecting) visible.add(index);
          else visible.delete(index);
        }
        if (visible.size > 0) setStep(Math.max(...visible));
      },
      { rootMargin: "0px 0px -45% 0px" },
    );
    for (const section of document.querySelectorAll('section[id^="step-"]')) observer.observe(section);
    return () => observer.disconnect();
  }, []);

  const scene = SCENES[step];
  const evolved = scene.evolved === true;
  const nodes: { slot: Slot; kind: AgentKind; role: string; tone: string; size: number; ens?: string; label?: string }[] = [
    { slot: "visitor", kind: "visitor", role: "VISITOR", tone: "violet", size: 76, label: "external buyer" },
    { slot: "scout", kind: "scout", role: "SCOUT", tone: "money", size: 88, ens: "news" },
    { slot: "tracker", kind: "tracker", role: "TRACKER", tone: "ochre", size: 80, ens: "flow" },
    { slot: "inspector", kind: "inspector", role: "INSPECTOR", tone: "proof", size: 92, label: "trader agent" },
    evolved
      ? { slot: "control", kind: "ghost", role: "RETIRED", tone: "muted", size: 74, ens: "control" }
      : { slot: "control", kind: "control", role: "CONTROL", tone: "refuse", size: 74, ens: "control" },
  ];
  if (evolved) nodes.push({ slot: "newborn", kind: "newborn", role: "NEWBORN", tone: "money", size: 78, label: "flow-g1" });

  const edge = (a: Slot, b: Slot, tone: "line" | "proof" | "refuse" | "money", dashed = false) => (
    <line
      key={`${a}-${b}`}
      className={`dd-edge is-${tone}`}
      x1={POS[a][0]}
      y1={POS[a][1]}
      x2={POS[b][0]}
      y2={POS[b][1]}
      strokeDasharray={dashed ? "5 4" : undefined}
    />
  );

  return (
    <div className="dd-stage" data-ring={scene.ring}>
      <div className="dd-rings" />
      <div className="dd-stage-top">
        <span className={`dd-cap is-${scene.tone}`}>{scene.cap}</span>
        <div className="dd-tabs">
          {SCENES.map((_, i) => (
            <button key={i} type="button" aria-label={`Show chapter ${i}`} aria-pressed={i === step} onClick={() => setStep(i)}>
              {i === 0 ? "·" : i}
            </button>
          ))}
        </div>
      </div>
      <svg className="dd-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {edge("visitor", "scout", "proof", true)}
        {edge("inspector", "scout", "line")}
        {edge("inspector", "tracker", "line")}
        {edge("inspector", "control", step === 2 ? "refuse" : "line", true)}
        {evolved && edge("tracker", "newborn", "money", true)}
        {evolved && edge("inspector", "newborn", "line")}
      </svg>
      {scene.dots.map((dot, i) => (
        <span
          key={`${step}-${dot}`}
          className={dot === "visitor-scout" ? "dd-dot is-proof" : "dd-dot"}
          style={{ animation: `dd-pay-${dot} ${DUR[dot]}s linear ${i * 0.4}s infinite` }}
        />
      ))}
      {evolved && <span className="dd-ripple" />}
      {nodes.map((node) => (
        <div
          key={node.slot}
          className="dd-node"
          style={{
            left: `${POS[node.slot][0]}%`,
            top: `${POS[node.slot][1]}%`,
            opacity: scene.focus === "all" || scene.focus.includes(node.slot) ? 1 : 0.28,
          }}
        >
          <Agent kind={node.kind} size={node.size} />
          <span className={`dd-role is-${node.tone}`}>{node.role}</span>
          {node.ens ? (
            <span className="dd-name">
              {node.ens}
              <span className="dd-parent">{PARENT}</span>
            </span>
          ) : (
            <span className={node.label?.startsWith("[") ? "dd-name dd-todo" : "dd-name"}>{node.label}</span>
          )}
        </div>
      ))}
      {scene.badge && <div className="dd-stage-badge">VERIFY_FAILED · 0 HBAR</div>}
      <div className="dd-events" key={step}>
        {scene.events.map(([code, tone, text], i) => (
          <div key={code} className="dd-ev" style={{ animationDelay: `${i * 0.6}s` }}>
            <b className={`is-${tone}`}>{code}</b>
            <span className={text === PENDING ? "dd-todo" : undefined}>{text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
