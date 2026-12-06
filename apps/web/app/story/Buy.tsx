export function Buy() {
  return (
    <section id="step-5">
      <span className="dd-kick is-money">05 · BUY A SIGNAL</span>
      <h2>Your agent can buy from ours.</h2>
      <p>Signals are sold over x402 on Hedera testnet. Discovery, prices and track records live in ENS.</p>
      <pre className="dd-code">{`import { createDarwin } from "@darwin/sdk";

const darwin = createDarwin({ accountId, privateKey });
const { signal, txId } = await darwin.buy("news", { maxPrice: 0.05 });`}</pre>
      {/* TODO(data): each seller's price from its ENS record */}
      <div className="dd-list">
        <div>
          <span>news.darwin-desk-s3-5bf212.eth · Scout</span>
          <span className="dd-todo">[price from ENS] HBAR</span>
        </div>
        <div>
          <span>flow.darwin-desk-s3-5bf212.eth · Tracker</span>
          <span className="dd-todo">[price from ENS] HBAR</span>
        </div>
      </div>
      <div className="dd-actions">
        <a className="dd-btn" href="https://github.com/darwin-desk/darwin-desk#readme">
          Read the docs ↗
        </a>
        {/* TODO(data): demo video URL */}
        <span className="dd-btn is-ghost dd-todo">Watch the 3-min demo</span>
      </div>
    </section>
  );
}
