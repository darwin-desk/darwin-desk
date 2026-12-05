// The local fleet registry: data/fleet.json holds one AgentRecord per agent
// plus the agent's Hedera keys and ledger topic. Never committed (data/ is
// gitignored), never returned to clients — publicFleet strips the keys.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { AgentRecord, type AgentRecord as AgentRecordType, type Signal } from "@darwin/shared";
import type { AgentKeys } from "@darwin/hedera";

export interface FleetAgent {
  record: AgentRecordType;
  keys: AgentKeys;
  ledgerTopicId: string;
}

export interface Fleet {
  signalsTopicId: string;
  agents: FleetAgent[];
  /**
   * Accounts we own that are neither the operator nor agent accounts (e.g.
   * the naive buyer); their sales are INTERNAL, never EXTERNAL. Optional in
   * the type only so hand-written fleet literals can omit it — loadFleet
   * always fills it, defaulting to [] for files written before the field
   * existed.
   */
  internalAccounts?: string[];
  /**
   * Shared HCS topics (SPEC.md §7). Optional so fleet files written before
   * they existed still load; setup.ts creates the missing ones once.
   */
  decisionsTopicId?: string;
  lineageTopicId?: string;
  resolutionsTopicId?: string;
}

// <root>/data/fleet.json; root defaults to the repo root (this file lives in apps/api/src).
export function fleetPath(root?: string): string {
  const base = root ?? resolve(import.meta.dirname, "../../..");
  return join(base, "data", "fleet.json");
}

export async function loadFleet(path: string): Promise<Fleet | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return parseFleet(JSON.parse(raw));
}

// mkdir -p, file mode 0o600: the file carries agent private keys.
export async function saveFleet(path: string, fleet: Fleet): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(fleet, null, 2)}\n`, { mode: 0o600 });
}

// Read-modify-write of one agent's price only, so the fleet process's mode writes
// to the same file survive; write then rename, so no reader sees half a file.
export async function saveAgentPrice(path: string, name: string, price: number): Promise<void> {
  const onDisk = JSON.parse(await readFile(path, "utf8")) as {
    agents: { record: { name: string; status: string; price: number } }[];
  };
  for (const entry of onDisk.agents) {
    if (entry.record.name === name && entry.record.status === "alive") entry.record.price = price;
  }
  await writeFile(`${path}.tmp`, `${JSON.stringify(onDisk, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

export function findAgent(fleet: Fleet, name: string): FleetAgent | undefined {
  return fleet.agents.find((agent) => agent.record.name === name && agent.record.status === "alive");
}

// Records only, never keys.
export function publicFleet(fleet: Fleet): AgentRecordType[] {
  return fleet.agents.map((agent) => agent.record);
}

// data/signals/<agent>.json, written by the fleet (T06); null if missing or invalid.
export async function readLatestSignal(
  root: string,
  agent: string,
  parse: (input: unknown) => Signal,
): Promise<Signal | null> {
  const path = join(root, "data", "signals", `${agent}.json`);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function parseFleet(value: unknown): Fleet {
  if (typeof value !== "object" || value === null) throw new Error("fleet.json: expected an object");
  const {
    signalsTopicId,
    agents,
    internalAccounts,
    decisionsTopicId,
    lineageTopicId,
    resolutionsTopicId,
  } = value as Record<string, unknown>;
  if (typeof signalsTopicId !== "string") throw new Error("fleet.json: signalsTopicId must be a string");
  if (!Array.isArray(agents)) throw new Error("fleet.json: agents must be an array");
  if (
    internalAccounts !== undefined &&
    (!Array.isArray(internalAccounts) || internalAccounts.some((id) => typeof id !== "string"))
  ) {
    throw new Error("fleet.json: internalAccounts must be an array of account id strings");
  }
  const fleet: Fleet = {
    signalsTopicId,
    // Older fleet files have no internalAccounts; they behave as an empty list.
    internalAccounts: internalAccounts === undefined ? [] : internalAccounts,
    agents: agents.map((entry) => {
      if (typeof entry !== "object" || entry === null) throw new Error("fleet.json: agent entry must be an object");
      const { record, keys, ledgerTopicId } = entry as Record<string, unknown>;
      if (typeof ledgerTopicId !== "string" || ledgerTopicId === "") {
        throw new Error("fleet.json: ledgerTopicId must be a non-empty string");
      }
      if (typeof keys !== "object" || keys === null) throw new Error("fleet.json: keys must be an object");
      for (const field of ["accountId", "privateKey", "evmAddress"] as const) {
        if (typeof (keys as Record<string, unknown>)[field] !== "string") {
          throw new Error(`fleet.json: keys.${field} must be a string`);
        }
      }
      return { record: AgentRecord.parse(record), keys: keys as AgentKeys, ledgerTopicId };
    }),
  };
  // Shared topics: absent in older files, kept as-is when present.
  for (const [field, topicId] of [
    ["decisionsTopicId", decisionsTopicId],
    ["lineageTopicId", lineageTopicId],
    ["resolutionsTopicId", resolutionsTopicId],
  ] as const) {
    if (topicId === undefined) continue;
    if (typeof topicId !== "string") throw new Error(`fleet.json: ${field} must be a string`);
    fleet[field] = topicId;
  }
  return fleet;
}
