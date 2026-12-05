export const PAIR = "HBAR/SAUCE";

export const HCS_TOPICS = {
  signals: "signals",
  resolutions: "resolutions",
  decisions: "decisions",
  lineage: "lineage",
} as const;

export const ledgerTopic = (agent: string): string => `ledger-${agent}`;

export const ENS_KEYS = {
  context: "agent-context",
  endpoint: "agent-endpoint[web]",
  price: "price",
  metrics: "metrics",
  mode: "mode",
  ledger: "hcs.ledger",
  hederaAccount: "hedera.account",
  status: "status",
  generation: "generation",
  parent: "parent",
  role: "role",
} as const;

// Records an agent may write with its own key; everything else is written by the treasury.
export const AGENT_WRITABLE_KEYS = [ENS_KEYS.price, ENS_KEYS.metrics, ENS_KEYS.mode] as const;

export const NETWORKS = {
  hedera: "testnet",
  marketData: "mainnet",
  ensChainId: 11155111,
} as const;

// A panel approval, and a proposal waiting for one, lapse after this long: the
// market has moved on, so the trader drops them instead of trading late.
export const APPROVAL_TTL_MS = 30 * 60_000;
