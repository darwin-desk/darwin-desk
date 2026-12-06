export function Earn() {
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
      {/* TODO(data): HashScan sale tx, news HCS ledger topic and ENS price record URLs */}
      <div className="dd-links">
        <span className="dd-todo">Sale on HashScan ↗</span>
        <span className="dd-todo">HCS ledger ↗</span>
        <span className="dd-todo">ENS price record ↗</span>
      </div>
    </section>
  );
}
