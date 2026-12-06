"use client";

import { useEffect, useState } from "react";
import { Agent, type AgentKind } from "./Agent";
import type { StoryEvent, StoryTone } from "./data";

type Slot = "visitor" | "scout" | "tracker" | "inspector" | "control" | "newborn";
type Dot = "visitor-tracker" | "inspector-scout" | "inspector-tracker" | "inspector-newborn" | "refused";

interface Scene {
  ring: "money" | "proof" | "refuse";
  cap: string;
  tone: StoryTone;
  focus: Slot[] | "all";
  dots: Dot[];
  badge?: true;
  // after Evolve: retired agents are ghosts and flow-g1 is born from the tracker
  evolved?: true;
}

const POS: Record<Slot, [number, number]> = {
  visitor: [50, 14],
  // the Tracker (flow) sits next to the visitor: the external buyer bought from flow
  scout: [24, 74],
  tracker: [24, 34],
  inspector: [76, 48],
  // 72 rather than the template's 80 keeps its label clear of the event cards
  control: [52, 72],
  newborn: [44, 52],
};

const DUR: Record<Dot, number> = {
  "visitor-tracker": 2.6,
  "inspector-scout": 2.8,
  "inspector-tracker": 2.2,
  "inspector-newborn": 2.0,
  refused: 2.4,
};

const PARENT = ".darwin-desk-s3-5bf212.eth";

// Event cards are real HCS records passed in from the page; a card whose record was not found is left out.
const HCS_CARD: StoryEvent = {
  code: "HCS",
  tone: "proof",
  text: "every step above is a Hedera transaction or HCS message",
  href: "",
};

// Chapters 0-2 show the fleet as it launched on 4 Dec; from chapter 3 on the stage shows who is retired now.
const SCENES: Scene[] = [
  { ring: "money", cap: "Original fleet · at launch", tone: "money", focus: "all", dots: ["inspector-scout", "inspector-tracker"] },
  {
    ring: "money",
    cap: "01 · Pays its own way",
    tone: "money",
    focus: ["visitor", "tracker"],
    dots: ["visitor-tracker"],
  },
  {
    ring: "proof",
    cap: "02 · Verified before you pay",
    tone: "proof",
    focus: ["inspector", "control"],
    dots: ["refused"],
    badge: true,
  },
  {
    ring: "refuse",
    cap: "03 · Natural selection",
    tone: "refuse",
    focus: ["control", "scout", "tracker", "newborn"],
    dots: ["inspector-newborn"],
    evolved: true,
  },
  {
    ring: "proof",
    cap: "04 · Every event is on Hedera",
    tone: "proof",
    focus: "all",
    dots: ["inspector-tracker", "inspector-newborn"],
    evolved: true,
  },
  {
    ring: "money",
    cap: "05 · Fleet today",
    tone: "money",
    focus: "all",
    dots: ["inspector-tracker", "inspector-newborn"],
    evolved: true,
  },
];

// `retired` holds the labels /v1/fleet reports as retired; without the API nobody is drawn as retired.
export function Stage({ events, retired }: { events: Record<number, StoryEvent[]>; retired: string[] }) {
  const [step, setStep] = useState(0);

  // The active chapter is the last one whose top edge has passed a line across the viewport: 55% down
  // beside the story; when the stage is stacked above the story, 40px below the stuck stage.
  useEffect(() => {
    const stacked = matchMedia("(max-width: 1067px)");
    let observer: IntersectionObserver | null = null;
    const connect = () => {
      observer?.disconnect();
      const side = document.querySelector(".dd-side")?.getBoundingClientRect();
      const line = stacked.matches && side ? Math.min(innerHeight - 1, side.bottom + 40) : innerHeight * 0.55;
      const visible = new Set<number>();
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const index = Number(entry.target.id.slice("step-".length));
            if (entry.isIntersecting) visible.add(index);
            else visible.delete(index);
          }
          if (visible.size > 0) setStep(Math.max(...visible));
        },
        { rootMargin: `0px 0px -${Math.round(innerHeight - line)}px 0px` },
      );
      for (const section of document.querySelectorAll('section[id^="step-"]')) observer.observe(section);
    };
    connect();
    addEventListener("resize", connect);
    return () => {
      removeEventListener("resize", connect);
      observer?.disconnect();
    };
  }, []);

  // The header wraps to one or two rows depending on width, and on narrow screens the stage itself
  // is stuck under it; the sticky offsets and anchor padding read both real heights from CSS variables.
  useEffect(() => {
    const targets: [string, string][] = [
      [".dd-header", "--dd-header-h"],
      [".dd-side", "--dd-side-h"],
    ];
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const name = targets.find(([selector]) => entry.target.matches(selector))?.[1];
        if (name) document.documentElement.style.setProperty(name, `${Math.round(entry.borderBoxSize[0].blockSize)}px`);
      }
    });
    for (const [selector] of targets) {
      const element = document.querySelector(selector);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  const scene = SCENES[step];
  const cards = step === 4 ? [HCS_CARD] : (events[step] ?? []);
  const evolved = scene.evolved === true;
  const seller = (slot: Slot, kind: AgentKind, role: string, tone: string, size: number, ens: string) =>
    evolved && retired.includes(ens) ? { slot, kind: "ghost" as const, role: "Retired", tone: "muted", size: 74, ens } : { slot, kind, role, tone, size, ens };
  const nodes: { slot: Slot; kind: AgentKind; role: string; tone: string; size: number; ens?: string; label?: string }[] = [
    { slot: "visitor", kind: "visitor", role: "Visitor", tone: "violet", size: 76, label: "external buyer" },
    seller("scout", "scout", "Scout", "money", 88, "news"),
    seller("tracker", "tracker", "Tracker", "ochre", 80, "flow"),
    { slot: "inspector", kind: "inspector", role: "Inspector", tone: "proof", size: 92, label: "trader agent" },
    seller("control", "control", "Control", "refuse", 74, "control"),
  ];
  if (evolved) nodes.push({ slot: "newborn", kind: "newborn", role: "Newborn", tone: "money", size: 78, ens: "flow-g1" });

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
      <div className="dd-canvas">
        <div className="dd-rings" />
        <svg className="dd-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {edge("visitor", "tracker", "proof", true)}
          {edge("inspector", "scout", "line")}
          {edge("inspector", "tracker", "line")}
          {edge("inspector", "control", step === 2 ? "refuse" : "line", true)}
          {evolved && edge("tracker", "newborn", "money", true)}
          {evolved && edge("inspector", "newborn", "line")}
        </svg>
        {scene.dots.map((dot, i) => (
          <span
            key={`${step}-${dot}`}
            className={dot === "visitor-tracker" ? "dd-dot is-proof" : "dd-dot"}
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
              <span className="dd-name">{node.label}</span>
            )}
          </div>
        ))}
        {scene.badge && <div className="dd-stage-badge">VERIFY_FAILED · 0 HBAR</div>}
      </div>
      <div className="dd-events" key={step}>
        {cards.map((card, i) => {
          const body = (
            <>
              <b className={`is-${card.tone}`}>{card.code}</b>
              <span>{card.text}</span>
            </>
          );
          const style = { animationDelay: `${i * 0.6}s` };
          return card.href ? (
            <a key={card.code} className="dd-ev" style={style} href={card.href} target="_blank" rel="noreferrer">
              {body}
              <span aria-hidden="true">↗</span>
            </a>
          ) : (
            <div key={card.code} className="dd-ev" style={style}>
              {body}
            </div>
          );
        })}
      </div>
    </div>
  );
}
