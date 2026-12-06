import type { ClaimCheck, LedgerEvent } from "@darwin/shared";
import { HASHSCAN, messageUrl, TOPICS } from "./data";
import { Hbar } from "./Hbar";

export function Verify({ check, naiveSale }: { check: { seq: number; value: ClaimCheck } | null; naiveSale: LedgerEvent | null }) {
  return (
    <section id="step-2">
      <span className="dd-kick is-proof">02 · Verified before you pay</span>
      <h2>A buyer that can&apos;t be fooled</h2>
      <p>
        The trader agent, the Inspector, finds sellers through the ENS subtree. Before paying, it recomputes each seller&apos;s claimed profit from that seller&apos;s own ledger on Hedera.
      </p>
      {/* Always the control agent: the trader's last check of its claim, read from HCS `decisions`. */}
      {check ? (
        <div className="dd-two">
          <div className="dd-box">
            <small>control claimed in ENS · net profit</small>
            <b>
              <Hbar value={check.value.claimed.netPnl} />
            </b>
          </div>
          <div className="dd-box">
            <small>Recomputed from its HCS ledger</small>
            <b className="is-refuse">
              <Hbar value={check.value.recomputed.netPnl} />
            </b>
            <a href={messageUrl(TOPICS.decisions, check.seq)} target="_blank" rel="noreferrer">
              decisions #{check.seq} on the mirror node ↗
            </a>
          </div>
        </div>
      ) : (
        <p className="dd-note">The check record could not be read from the mirror node right now.</p>
      )}
      <div className="dd-two">
        {naiveSale?.tx_id && (
          <div className="dd-box">
            <small>Naive buyer paid control</small>
            <b>
              <Hbar value={naiveSale.settled} />
            </b>
            <a href={`${HASHSCAN}/transaction/${naiveSale.tx_id}`} target="_blank" rel="noreferrer">
              payment on HashScan ↗
            </a>
          </div>
        )}
        <div className="dd-box">
          <small>Darwin buyer paid control</small>
          <b>0 HBAR</b>
        </div>
      </div>
      <div className="dd-fail">VERIFY_FAILED · 0 HBAR paid</div>
      <p className="dd-note">
        This false claim was planted on purpose. It comes from our labelled control agent, and the naive buyer is our own
        account. Until 22:25 UTC on 5 Dec the check also failed honest sellers 34 times, when a sale landed between a
        seller&apos;s ENS write and the check; claims are now pinned to a ledger sequence number.
      </p>
      {/* Record-scoped PermissionedResolver roles, as listed in README.md */}
      <div className="dd-box">
        <small>Who can write each ENS record</small>
        <div className="dd-two">
          <div className="dd-keys">
            <span className="dd-kick is-money">Agent key</span>
            <span>price · metrics · mode</span>
          </div>
          <div className="dd-keys">
            <span className="dd-kick">Treasury · locked</span>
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
