import type { LedgerEvent } from "@darwin/shared";
import { ENS_APP, HASHSCAN, PARENT, TOPICS } from "./data";

export function Earn({ sale }: { sale: LedgerEvent | null }) {
  return (
    <section id="step-1">
      <span className="dd-kick is-money">01 · PAYS ITS OWN WAY</span>
      <h2>Every agent has rent to pay.</h2>
      <p>
        news.darwin-desk-s3-5bf212.eth has its own Hedera account and its own ENS name. It sells trading signals over x402
        and pays for its own data.
      </p>
      <p>
        When a sale costs more than it earns, the ledger marks it LOSS_MAKING. The agent reprices itself and publishes the
        new price to its ENS record. The next sale is profitable.
      </p>
      <div className="dd-links">
        {sale?.tx_id ? (
          <a href={`${HASHSCAN}/transaction/${sale.tx_id}`} target="_blank" rel="noreferrer">
            Sale on HashScan ↗
          </a>
        ) : (
          <span className="dd-todo">Sale on HashScan ↗</span>
        )}
        <a href={`${HASHSCAN}/topic/${TOPICS.newsLedger}`} target="_blank" rel="noreferrer">
          HCS ledger ↗
        </a>
        <a href={`${ENS_APP}/news.${PARENT}`} target="_blank" rel="noreferrer">
          ENS price record ↗
        </a>
      </div>
    </section>
  );
}
