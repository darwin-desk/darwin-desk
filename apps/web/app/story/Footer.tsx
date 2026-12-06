export function Footer() {
  return (
    <footer className="dd-footer">
      <div className="dd-bar">
        <span>Built at ETHGlobal Agentic Markets 2026 · Hedera testnet · ENS Sepolia</span>
        <div className="dd-links">
          <a href="https://github.com/darwin-desk/darwin-desk">Repo</a>
          {/* TODO(data): demo video URL and the HashScan page to link (account or topic) */}
          <span className="dd-todo">Video</span>
          <span className="dd-todo">HashScan</span>
          <a href="https://sepolia.app.ens.domains/darwin-desk-s3-5bf212.eth">ENS</a>
        </div>
      </div>
    </footer>
  );
}
