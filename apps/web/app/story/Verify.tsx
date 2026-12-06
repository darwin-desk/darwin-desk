export function Verify() {
  return (
    <section id="step-2">
      <span className="dd-kick is-proof">02 · VERIFIED BEFORE YOU PAY</span>
      <h2>A buyer that can&apos;t be fooled.</h2>
      <p>
        {/* TODO(data): the trader has no ENS name in config/testnet.json */}
        <span className="dd-todo">[trader ENS name]</span>, the Inspector, finds sellers through the ENS subtree. Before
        paying, it recomputes each seller&apos;s claimed profit from that seller&apos;s own ledger on Hedera.
      </p>
      {/* TODO(data): control agent's ENS claim vs the value recomputed from its HCS ledger; always the control agent, read from its ledger even when retired */}
      <div className="dd-two">
        <div className="dd-box">
          <small>Claimed in ENS</small>
          <b className="dd-todo">[claimed] HBAR</b>
        </div>
        <div className="dd-box">
          <small>Recomputed from HCS</small>
          <b className="is-refuse">[recomputed] HBAR</b>
        </div>
      </div>
      {/* TODO(data): naive buyer's payment and HashScan tx for the same control-agent offer */}
      <div className="dd-two">
        <div className="dd-box">
          <small>Naive buyer paid</small>
          <b className="dd-todo">[amount] HBAR</b>
          <span className="dd-todo">HashScan ↗</span>
        </div>
        <div className="dd-box">
          <small>Darwin buyer paid</small>
          <b>0 HBAR</b>
        </div>
      </div>
      <div className="dd-fail">VERIFY_FAILED · 0 HBAR paid</div>
      <p className="dd-note">This false claim was planted on purpose. It comes from our labelled control agent.</p>
    </section>
  );
}
