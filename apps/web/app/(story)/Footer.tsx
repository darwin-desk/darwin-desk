import { ENS_APP, PARENT } from "./data";

export function Footer() {
  return (
    <footer className="dd-footer">
      <div className="dd-bar">
        <span>Built at ETHGlobal Agentic Markets 2026 · Hedera testnet · ENS Sepolia</span>
        <div className="dd-links">
          <a href="/guide">Guide</a>
          <a href="/panel">Live panel</a>
          <a href="/lab">Lab</a>
          <a href="https://github.com/darwin-desk/darwin-desk">Repo</a>
          <a href={`${ENS_APP}/${PARENT}`}>ENS</a>
        </div>
      </div>
    </footer>
  );
}
