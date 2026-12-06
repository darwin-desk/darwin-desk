import { Status, TopicCreateTransaction, TopicMessageSubmitTransaction, type Client } from "@hiero-ledger/sdk";
import { readAllowedPayers } from "./client.ts";

export async function createTopic(client: Client, memo: string): Promise<string> {
  const created = await new TopicCreateTransaction().setTopicMemo(memo).execute(client);
  const receipt = await created.getReceipt(client);
  if (receipt.status !== Status.Success || !receipt.topicId) {
    throw new Error(`topic creation failed: ${receipt.status.toString()}`);
  }
  return receipt.topicId.toString();
}

export async function publishJson(
  client: Client,
  topicId: string,
  value: unknown,
): Promise<{ sequenceNumber: number; txId: string }> {
  const submitted = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(JSON.stringify(value))
    .execute(client);
  const receipt = await submitted.getReceipt(client);
  if (receipt.status !== Status.Success || receipt.topicSequenceNumber === null) {
    throw new Error(`topic submit failed: ${receipt.status.toString()}`);
  }
  return { sequenceNumber: receipt.topicSequenceNumber.toNumber(), txId: submitted.transactionId.toString() };
}

export interface TopicMessage<T> {
  sequenceNumber: number;
  consensusTimestamp: string;
  /** The account that paid for the message; it is the only proof of who wrote it. */
  payerAccountId?: string;
  value: T;
}

export function decodeTopicMessage<T>(base64: string, parse: (input: unknown) => T): T {
  return parse(JSON.parse(Buffer.from(base64, "base64").toString("utf8")));
}

interface MirrorMessagesResponse {
  messages?: { sequence_number?: unknown; message?: unknown; consensus_timestamp?: unknown; payer_account_id?: unknown }[];
}

export async function readTopicJson<T>(
  mirrorUrl: string,
  topicId: string,
  parse: (input: unknown) => T,
  options?: { afterSequence?: number; limit?: number },
): Promise<TopicMessage<T>[]> {
  const query = `order=asc&limit=${options?.limit ?? 100}${
    options?.afterSequence !== undefined ? `&sequencenumber=gt:${options.afterSequence}` : ""
  }`;
  const res = await fetch(`${mirrorUrl}/api/v1/topics/${topicId}/messages?${query}`);
  // A just-created topic is not on the mirror node yet; that means "no messages", not an error.
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`mirror query for topic ${topicId} failed: HTTP ${res.status}`);
  const body = (await res.json()) as MirrorMessagesResponse;
  const messages: TopicMessage<T>[] = [];
  for (const message of body.messages ?? []) {
    try {
      messages.push({
        sequenceNumber: Number(message.sequence_number),
        consensusTimestamp: String(message.consensus_timestamp),
        payerAccountId: String(message.payer_account_id),
        value: decodeTopicMessage(String(message.message), parse),
      });
    } catch (error) {
      // One malformed or unparsable message must not block the whole reader,
      // but a schema drift must show up in the logs instead of as an empty list.
      console.warn(`topic ${topicId} seq ${String(message.sequence_number)} skipped: ${String(error)}`);
    }
  }
  return messages;
}

let warnedNoFilter = false;

// Drops messages from payers outside DARWIN_ALLOWED_PAYERS. Readers apply it to
// each page after paging on the raw page: filtering inside readTopicJson would
// shorten pages, and loops that stop on a short page would stop early.
export function fromAllowedPayers<T>(
  topicId: string,
  messages: readonly TopicMessage<T>[],
  allowed: ReadonlySet<string> | null = readAllowedPayers(),
): TopicMessage<T>[] {
  if (allowed === null) {
    if (!warnedNoFilter) {
      warnedNoFilter = true;
      console.warn("DARWIN_ALLOWED_PAYERS is not set: topic messages from any payer are accepted");
    }
    return [...messages];
  }
  const kept = messages.filter((message) => message.payerAccountId !== undefined && allowed.has(message.payerAccountId));
  if (kept.length < messages.length) {
    console.warn(`topic ${topicId}: dropped ${messages.length - kept.length} message(s) from payers outside DARWIN_ALLOWED_PAYERS`);
  }
  return kept;
}
