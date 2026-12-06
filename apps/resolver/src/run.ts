// Resolver entry point: after a signal's horizon ends, scores it against the
// realized mainnet HBAR/SAUCE price and publishes the result with its Brier
// score to the HCS resolutions topic. `--once` runs a single pass and exits;
// otherwise one pass every 60 s. Signals come from the fleet's
// data/signals/*.history.jsonl files, which this runner never writes.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  MAINNET_MIRROR,
  createHederaClient,
  createTopic,
  fromAllowedPayers,
  getSaucePrice,
  publishJson,
  readHederaEnv,
  readTopicJson,
  type TopicMessage,
} from "@darwin/hedera";
import {
  Resolution,
  Signal,
  SignalCommitment,
  type Signal as SignalType,
  type SignalCommitment as SignalCommitmentType,
} from "@darwin/shared";
import { buildResolution, expiresAt, isDue, isPreCommitted, signalHash } from "./resolve.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PASS_INTERVAL_MS = 60_000;
const once = process.argv.includes("--once");

const env = readHederaEnv();
const client = createHederaClient(env);
// Commitments and topics are testnet; realized prices are mainnet (SPEC.md §3 data principle).
const mainnetMirror = (process.env.HEDERA_MIRROR_MAINNET ?? MAINNET_MIRROR).replace(/\/+$/, "");

// A topic id stored in a data file; null when the file is missing.
async function readTopicId(path: string, field: string): Promise<string | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const value = (JSON.parse(raw) as Record<string, unknown>)[field];
  if (typeof value !== "string" || value === "") throw new Error(`${path}: ${field} must be a non-empty string`);
  return value;
}

const signalsTopicId = await readTopicId(join(ROOT, "data", "fleet.json"), "signalsTopicId");
if (signalsTopicId === null) {
  console.error("data/fleet.json is missing; run `pnpm --filter @darwin/api run setup` first");
  process.exit(1);
}

// data/resolver.json holds the resolutions topic id and follows the same
// 0o600 mode convention as the other data files.
const statePath = join(ROOT, "data", "resolver.json");
let resolutionsTopicId: string;
const existingTopicId = await readTopicId(statePath, "resolutionsTopicId");
if (existingTopicId === null) {
  resolutionsTopicId = await createTopic(client, "darwin resolutions");
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, `${JSON.stringify({ resolutionsTopicId }, null, 2)}\n`, { mode: 0o600 });
  console.log(`created resolutions topic ${resolutionsTopicId}`);
} else {
  resolutionsTopicId = existingTopicId;
}

// Every message of a topic, paging with afterSequence until the mirror node has no more.
async function readAllMessages<T>(
  mirrorUrl: string,
  topicId: string,
  parse: (input: unknown) => T,
): Promise<TopicMessage<T>[]> {
  const messages: TopicMessage<T>[] = [];
  let afterSequence: number | undefined;
  for (;;) {
    const page = await readTopicJson(mirrorUrl, topicId, parse, { afterSequence });
    if (page.length === 0) return messages;
    messages.push(...fromAllowedPayers(topicId, page));
    afterSequence = page[page.length - 1].sequenceNumber;
  }
}

// One Signal JSON per line in every data/signals/*.history.jsonl; lines that do
// not parse are skipped and counted. The fleet appends to these files.
async function readHistorySignals(): Promise<SignalType[]> {
  let files: string[];
  try {
    files = await readdir(join(ROOT, "data", "signals"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const signals: SignalType[] = [];
  let malformed = 0;
  for (const file of files.filter((name) => name.endsWith(".history.jsonl")).sort()) {
    const raw = await readFile(join(ROOT, "data", "signals", file), "utf8");
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        malformed += 1;
        continue;
      }
      const parsed = Signal.safeParse(value);
      if (parsed.success) signals.push(parsed.data);
      else malformed += 1;
    }
  }
  if (malformed > 0) console.log(`skipped ${malformed} malformed signal line(s)`);
  return signals;
}

async function pass(signalsTopicId: string): Promise<void> {
  const now = new Date();
  // One entry per signal hash: the same line in more than one file resolves once.
  const due = new Map<string, SignalType>();
  for (const signal of await readHistorySignals()) {
    if (isDue(signal, now)) due.set(signalHash(signal), signal);
  }
  let published = 0;
  if (due.size > 0) {
    const resolved = new Set(
      (await readAllMessages(env.mirrorUrl, resolutionsTopicId, Resolution.parse)).map((m) => m.value.hash),
    );
    // hash -> the commitment message; the earliest occurrence wins.
    const commitments = new Map<string, TopicMessage<SignalCommitmentType>>();
    for (const message of await readAllMessages(env.mirrorUrl, signalsTopicId, SignalCommitment.parse)) {
      if (!commitments.has(message.value.hash)) commitments.set(message.value.hash, message);
    }
    for (const [hash, signal] of due) {
      if (resolved.has(hash)) continue;
      const commitment = commitments.get(hash);
      const committed = isPreCommitted(commitment?.value, commitment?.consensusTimestamp, signal);
      let priceAtSignal: number;
      let priceAtExpiry: number;
      try {
        priceAtSignal = (await getSaucePrice(mainnetMirror, new Date(signal.createdAt))).saucePerHbar;
        priceAtExpiry = (await getSaucePrice(mainnetMirror, expiresAt(signal))).saucePerHbar;
      } catch (error) {
        console.error(`price lookup failed for ${hash}: ${(error as Error).message}`);
        continue;
      }
      const resolution = buildResolution({
        signal,
        hash,
        priceAtSignal,
        priceAtExpiry,
        committed,
        resolvedAt: new Date(),
      });
      await publishJson(client, resolutionsTopicId, resolution);
      published += 1;
      const changePercent = `${resolution.change >= 0 ? "+" : ""}${(resolution.change * 100).toFixed(2)}%`;
      console.log(
        `resolved ${resolution.agent} ${resolution.direction} confidence ${resolution.confidence} ` +
          `change ${changePercent} correct ${resolution.correct} brier ${resolution.brier.toFixed(4)} committed ${resolution.committed}`,
      );
    }
  }
  console.log(`pass: ${due.size} due, ${published} resolved`);
}

if (once) {
  await pass(signalsTopicId);
  client.close();
} else {
  console.log(`resolver running; one pass every ${PASS_INTERVAL_MS / 1000} s; resolutions topic ${resolutionsTopicId}`);
  for (;;) {
    try {
      await pass(signalsTopicId);
    } catch (error) {
      // A transient mirror or network failure must not kill the loop; the next pass retries.
      console.error(`pass failed: ${(error as Error).message}`);
    }
    await new Promise((done) => setTimeout(done, PASS_INTERVAL_MS));
  }
}
