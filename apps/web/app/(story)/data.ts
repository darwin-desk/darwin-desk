import { decodeTopicMessage } from "@darwin/hedera";
import { AgentRecord, LedgerEvent, LineageEvent, TraderControl, TraderDecision, type ClaimCheck } from "@darwin/shared";
import { parseStats, type Stats } from "../lineage.tsx";
import { formatHbar } from "./format";

// Copied from config/testnet.json.
export const PARENT = "darwin-desk-s3-5bf212.eth";
export const TOPICS = {
  flowLedger: "0.0.11730015",
  controlLedger: "0.0.11730025",
  decisions: "0.0.11730786",
  lineage: "0.0.11730787",
};

export const HASHSCAN = "https://hashscan.io/testnet";
export const ENS_APP = "https://sepolia.explorer.ens.domains";
export const MIRROR = process.env["HEDERA_MIRROR_TESTNET"] ?? "https://testnet.mirrornode.hedera.com";
const API_URL = process.env["DARWIN_API_URL"] ?? "http://localhost:4021";
// The deployed API, for links a visitor opens; the page itself reads API_URL.
export const PUBLIC_API = "https://darwin-api.45.147.46.18.sslip.io";

// A slow source must not hold the page; a missing value renders as its placeholder or is left out.
const TIMEOUT_MS = 4000;

export const messageUrl = (topicId: string, seq: number) => `${MIRROR}/api/v1/topics/${topicId}/messages/${seq}`;

async function readApi<T>(path: string, parse: (body: unknown) => T): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

export const loadStats = (): Promise<Stats | null> => readApi("/v1/stats", parseStats);
export const loadTraderControl = () => readApi("/v1/trader/control", (body) => TraderControl.parse(body));
const loadFleet = () => readApi("/v1/fleet", (body) => AgentRecord.array().parse((body as { agents?: unknown }).agents));

interface TopicMessage<T> {
  seq: number;
  value: T;
}

// Newest first, up to `pages` x 100 messages; messages that do not parse are skipped.
// History does not change, so a short revalidate window keeps repeat renders fast.
async function readTopic<T>(topicId: string, parse: (input: unknown) => T, pages: number): Promise<TopicMessage<T>[]> {
  const out: TopicMessage<T>[] = [];
  let next: string | null = `/api/v1/topics/${topicId}/messages?order=desc&limit=100`;
  try {
    for (let page = 0; page < pages && next !== null; page++) {
      const res = await fetch(`${MIRROR}${next}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) break;
      const body = (await res.json()) as {
        messages?: { message?: unknown; sequence_number?: unknown }[];
        links?: { next?: string | null };
      };
      for (const m of body.messages ?? []) {
        try {
          out.push({ seq: Number(m.sequence_number), value: decodeTopicMessage(String(m.message), parse) });
        } catch {
          // not a message of this type
        }
      }
      next = body.links?.next ?? null;
    }
  } catch {
    // keep what was read before the failure
  }
  return out;
}

export type StoryTone = "money" | "proof" | "refuse" | "muted";
export interface StoryEvent {
  code: string;
  tone: StoryTone;
  text: string;
  href: string;
}

export interface StoryData {
  sale: LedgerEvent | null;
  // stage event cards per chapter, built only from real HCS records
  events: Record<number, StoryEvent[]>;
  // the trader's last check of the control agent's claim, and the one sale control made to the naive buyer
  controlCheck: TopicMessage<ClaimCheck> | null;
  naiveSale: LedgerEvent | null;
  // GET /v1/fleet: who is alive or retired now, prices and accounts; null when the API did not answer
  fleet: AgentRecord[] | null;
  // newest trader decision of any kind: the fleet counts as live while this is recent
  lastDecisionTs: string | null;
  trader: {
    decision: TopicMessage<TraderDecision> | null;
    swap: TopicMessage<TraderDecision> | null;
  };
}

// Event cards name agents by their label; the stage already shows each full ENS name.
const short = (name: string) => name.replace(`.${PARENT}`, "");

export async function loadStory(): Promise<StoryData> {
  const [ledger, controlLedger, decisions, lineage] = await Promise.all([
    readTopic(TOPICS.flowLedger, LedgerEvent.parse, 5),
    readTopic(TOPICS.controlLedger, LedgerEvent.parse, 2),
    readTopic(TOPICS.decisions, TraderDecision.parse, 6),
    readTopic(TOPICS.lineage, LineageEvent.parse, 1),
  ]);

  // Reconciliation re-publishes an intent; the newest MATCH record is a settled sale.
  const isSale = (m: TopicMessage<LedgerEvent>) => m.value.direction === "INBOUND_SALE" && m.value.reconciliation === "MATCH";
  const sales = ledger.filter(isSale);
  const sale = sales[0] ?? null;
  const externalSale = sales.find((m) => m.value.counterparty_type === "EXTERNAL") ?? null;
  const reprice = ledger.find((m) => m.value.action_taken?.startsWith("AUTO_REPRICE")) ?? null;
  const controlFailed =
    decisions.find((m) => m.value.action === "VERIFY_FAILED" && m.value.seller?.startsWith("control.")) ?? null;
  // oldest first: the lineage topic is the order things happened in
  const retirements = lineage.filter((m) => m.value.type === "RETIREMENT").reverse();
  const born = lineage.find((m) => m.value.type === "BIRTH" && m.value.agent.startsWith("flow-g1.")) ?? null;

  const earn: StoryEvent[] = [];
  const shownSale = externalSale ?? sale;
  if (shownSale?.value.tx_id) {
    const s = shownSale.value;
    earn.push({
      code: "SALE",
      tone: "money",
      text: `${formatHbar(s.settled, "price", { signed: true })} from ${s.counterparty} · ${s.counterparty_type}`,
      href: `${HASHSCAN}/transaction/${s.tx_id}`,
    });
  }
  // action_taken reads "AUTO_REPRICE <old> -> <new>"
  const prices = reprice?.value.action_taken?.match(/AUTO_REPRICE ([\d.]+) -> ([\d.]+)/);
  if (reprice && prices) {
    earn.push({
      code: reprice.value.reconciliation === "LOSS_MAKING" ? "LOSS_MAKING" : "REPRICE",
      tone: "refuse",
      text: `price ${formatHbar(Number(prices[1]), "price", { unit: false })} → ${formatHbar(Number(prices[2]), "price")} · ledger #${reprice.seq}`,
      href: messageUrl(TOPICS.flowLedger, reprice.seq),
    });
  }

  const verify: StoryEvent[] = controlFailed
    ? [
        {
          code: "VERIFY_FAILED",
          tone: "refuse",
          text: `${short(controlFailed.value.seller ?? "")}${controlFailed.value.reason ? ` · ${controlFailed.value.reason}` : ""} · no payment`,
          href: messageUrl(TOPICS.decisions, controlFailed.seq),
        },
      ]
    : [];

  // One card per retired agent, linked to its latest retirement record (news has two, see Evolve).
  const latestRetirement = new Map(retirements.map((m) => [m.value.agent, m]));
  // An agent reinstated by hand has an older RETIREMENT record but is alive: only /v1/fleet knows.
  const fleet = await loadFleet();
  const retired = [...latestRetirement.values()].filter(
    (m) => fleet === null || fleet.some((agent) => agent.ensName === m.value.agent && agent.status === "retired"),
  );
  const evolve: StoryEvent[] = retired.map((m) => ({
    code: "RETIRED",
    tone: "muted",
    text: `${short(m.value.agent)} · ${m.value.reason}`,
    href: messageUrl(TOPICS.lineage, m.seq),
  }));
  if (born) {
    evolve.splice(1, 0, {
      code: "BORN",
      tone: "money",
      text: `${short(born.value.agent)} · generation ${born.value.generation} · parent ${short(born.value.parent ?? "none")}`,
      href: messageUrl(TOPICS.lineage, born.seq),
    });
  }

  return {
    sale: sale?.value ?? null,
    // the stage has room for two cards above the agents' labels: the first retirement and the birth
    events: { 1: earn, 2: verify, 3: evolve.slice(0, 2) },
    controlCheck: controlFailed?.value.claimCheck ? { seq: controlFailed.seq, value: controlFailed.value.claimCheck } : null,
    naiveSale: controlLedger.find((m) => isSale(m) && m.value.tx_id !== null)?.value ?? null,
    fleet,
    lastDecisionTs: decisions[0]?.value.ts ?? null,
    trader: {
      decision: decisions.find((m) => m.value.action === "TRADE" || m.value.action === "NO_TRADE") ?? null,
      swap: decisions.find((m) => m.value.action === "TRADE" && m.value.txId !== null) ?? null,
    },
  };
}
