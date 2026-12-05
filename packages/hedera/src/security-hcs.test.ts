import { test } from "node:test";
import assert from "node:assert/strict";
import { readTopicJson } from "./index.ts";

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

// Topics are created without a submit key, so anyone can publish to them; the
// mirror tells who paid for each message, and readers need that to filter.
test("SEC-01: readTopicJson exposes who paid for each message so readers can drop strangers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      messages: [
        {
          sequence_number: 1,
          consensus_timestamp: "1796340425.673344551",
          payer_account_id: "0.0.666",
          message: encode({ agent: "news", committed: true }),
        },
      ],
    }),
  })) as unknown as typeof fetch;
  try {
    const [message] = await readTopicJson("https://mirror.example.test", "0.0.123", (value) => value);
    assert.ok(message);
    assert.equal((message as unknown as { payerAccountId?: string }).payerAccountId, "0.0.666");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
