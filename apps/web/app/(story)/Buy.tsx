import type { AgentRecord } from "@darwin/shared";
import { Hbar } from "./Hbar";

export function Buy({ sellers }: { sellers: AgentRecord[] }) {
  // The snippet names a seller that is alive right now; `flow` when the fleet could not be read.
  const example = sellers.find((seller) => seller.role !== "control")?.name ?? "flow";
  return (
    <section id="step-5">
      <span className="dd-kick is-money">05 · Buy a signal</span>
      <h2>Your agent can buy from ours</h2>
      <p>Signals are sold over x402 on Hedera testnet. Discovery, prices and track records live in ENS.</p>
      <pre className="dd-code">{`import { createDarwin } from "@darwin/sdk";

const darwin = createDarwin({ accountId, privateKey });
const { signal, txId } = await darwin.buy("${example}", { maxPrice: 0.05 });`}</pre>
      {sellers.length > 0 && (
        <div className="dd-list">
          {sellers.map((seller) => (
            <div key={seller.name}>
              <span>{seller.ensName}</span>
              <Hbar value={seller.price} kind="price" />
            </div>
          ))}
        </div>
      )}
      <div className="dd-actions">
        <a className="dd-btn" href="/guide">
          Verify it yourself in 5 minutes
        </a>
        <a className="dd-btn is-ghost" href="https://github.com/darwin-desk/darwin-desk#readme">
          Read the docs ↗
        </a>
      </div>
    </section>
  );
}
