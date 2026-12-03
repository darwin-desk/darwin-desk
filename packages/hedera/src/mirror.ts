export function toMirrorTxId(sdkTxId: string): string {
  // Mirror REST uses "0.0.x-seconds-nanos"; the SDK prints "0.0.x@seconds.nanos".
  return sdkTxId.includes("@") ? sdkTxId.replace("@", "-").replace(/\.(\d+)$/, "-$1") : sdkTxId;
}

export interface MirrorTransfer {
  account: string;
  amountTinybar: number;
}

export interface MirrorTransaction {
  id: string;
  result: string;
  chargedFeeTinybar: number;
  consensusTimestamp: string;
  transfers: MirrorTransfer[];
}

interface MirrorTransactionsResponse {
  transactions?: {
    transaction_id?: unknown;
    result?: unknown;
    charged_tx_fee?: unknown;
    consensus_timestamp?: unknown;
    transfers?: { account?: unknown; amount?: unknown }[];
  }[];
}

export async function getTransaction(mirrorUrl: string, txId: string): Promise<MirrorTransaction | null> {
  const res = await fetch(`${mirrorUrl}/api/v1/transactions/${toMirrorTxId(txId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror query for transaction ${txId} failed: HTTP ${res.status}`);
  const body = (await res.json()) as MirrorTransactionsResponse;
  const tx = body.transactions?.[0];
  if (!tx) return null;
  return {
    id: String(tx.transaction_id),
    result: String(tx.result),
    chargedFeeTinybar: Number(tx.charged_tx_fee ?? 0),
    consensusTimestamp: String(tx.consensus_timestamp),
    transfers: (tx.transfers ?? []).map((t) => ({ account: String(t.account), amountTinybar: Number(t.amount ?? 0) })),
  };
}

export function hbarReceivedBy(tx: MirrorTransaction, accountId: string): number {
  let tinybar = 0;
  for (const transfer of tx.transfers) if (transfer.account === accountId) tinybar += transfer.amountTinybar;
  return tinybar / 1e8;
}
