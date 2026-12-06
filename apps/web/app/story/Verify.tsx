export function Verify() {
  return (
    <section id="step-2">
      <span className="dd-kick is-proof">02 · VERIFIED BEFORE YOU PAY</span>
      <h2>A buyer that can&apos;t be fooled.</h2>
      <p>
        The trader agent, the Inspector, finds sellers through the ENS subtree. Before paying, it recomputes each seller&apos;s claimed profit from that seller&apos;s own ledger on Hedera.
      </p>
      {/* TODO(data): control agent's ENS claim vs the value recomputed from its HCS ledger; always the control agent, read from its ledger even when retired. Blocked until sale and reprice events stop writing runwayCalls: 0 (#7). */}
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
      {/* Record-scoped PermissionedResolver roles, as listed in README.md */}
      <div className="dd-box">
        <small>Who can write each ENS record</small>
        <div className="dd-two">
          <div className="dd-keys">
            <span className="dd-kick is-money">AGENT KEY</span>
            <span>price · metrics · mode</span>
          </div>
          <div className="dd-keys">
            <span className="dd-kick">TREASURY · LOCKED</span>
            <span>status · hcs.ledger · agent-endpoint[web]</span>
          </div>
        </div>
        <p className="dd-note">
          An agent can reprice itself and publish its own metrics. It cannot change its status, its ledger topic or its
          endpoint.
        </p>
        <div className="dd-links">
          <a href="https://sepolia.etherscan.io/address/0xBF3a11F5152004AD3eBeD067fD9E0d30D47F4092" target="_blank" rel="noreferrer">
            PermissionedResolver on Etherscan ↗
          </a>
          <a href="https://github.com/darwin-desk/darwin-desk/blob/main/scripts/spikes/ens/README.md" target="_blank" rel="noreferrer">
            Role check ↗
          </a>
        </div>
      </div>
    </section>
  );
}
