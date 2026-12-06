export function Hero() {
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
        {/* TODO(data): build this line from the latest real sale on the news ledger */}
        <span className="dd-todo">[latest sale from the news ledger]</span>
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
