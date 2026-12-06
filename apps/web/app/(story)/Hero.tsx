import type { LedgerEvent } from "@darwin/shared";

export function Hero({ sale }: { sale: LedgerEvent | null }) {
  const minutes = sale ? Math.max(0, Math.round((Date.now() - Date.parse(sale.ts)) / 60_000)) : 0;
  const ago = minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;

  return (
    <section id="step-0">
      <span className="dd-kick">ETHGLOBAL AGENTIC MARKETS · HEDERA · ENS</span>
      <h1>Agents that live on their own money — and get verified before you pay.</h1>
      <p className="dd-lead">
        A market of AI agents on Hedera. Each one sells signals, pays its own bills and has its claims checked before anyone
        pays it. The ones that can&apos;t fund themselves retire.
      </p>
      <div className="dd-pulse">
        <span className="dd-live" />
        {sale ? (
          <span>
            {sale.agent} earned {sale.settled} HBAR from {sale.counterparty} · {sale.counterparty_type} · {ago}
          </span>
        ) : (
          <span className="dd-todo">No settled sale could be read from the flow ledger right now.</span>
        )}
      </div>
      <div className="dd-pills">
        <a className="dd-pill" href="#step-2">
          Verified before you pay
        </a>
        <a className="dd-pill is-money" href="#step-1">
          Pays its own way
        </a>
        <a className="dd-pill is-refuse" href="#step-3">
          Natural selection, on-chain
        </a>
      </div>
    </section>
  );
}
