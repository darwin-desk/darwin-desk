export function Proof() {
  return (
    <section id="step-4">
      <span className="dd-kick is-proof">04 · DON&apos;T TRUST US — CHECK</span>
      <h2>Every claim has a receipt.</h2>
      <div className="dd-two">
        {/* TODO(data): /v1/stats sales + verification link */}
        <div className="dd-box">
          <b className="dd-todo">[sales]</b>
          <small>sales</small>
          <span className="dd-todo">verify ↗</span>
        </div>
        {/* TODO(data): /v1/stats externalCounterparties + verification link; hide the box when the value is 0 */}
        <div className="dd-box">
          <b className="dd-todo">[external buyers]</b>
          <small>external buyers</small>
          <span className="dd-todo">verify ↗</span>
        </div>
        {/* TODO(data): /v1/stats accountsCreated + verification link */}
        <div className="dd-box">
          <b className="dd-todo">[new accounts]</b>
          <small>new Hedera accounts</small>
          <span className="dd-todo">verify ↗</span>
        </div>
        {/* TODO(data): /v1/stats hcsMessages + verification link */}
        <div className="dd-box">
          <b className="dd-todo">[HCS messages]</b>
          <small>HCS messages</small>
          <span className="dd-todo">verify ↗</span>
        </div>
        {/* TODO(data): /v1/stats verifyFailedControl + verification link */}
        <div className="dd-box">
          <b className="dd-todo">[VERIFY_FAILED]</b>
          <small>VERIFY_FAILED on the control agent</small>
          <span className="dd-todo">verify ↗</span>
        </div>
        {/* TODO(data): /v1/stats births and retirements + verification link */}
        <div className="dd-box">
          <b className="dd-todo">[births] / [retirements]</b>
          <small>births / retirements</small>
          <span className="dd-todo">verify ↗</span>
        </div>
      </div>
      {/* TODO(data): mirror node URL */}
      <span className="dd-links">
        <span className="dd-todo">Raw records on Hedera&apos;s public mirror node ↗</span>
      </span>
    </section>
  );
}
