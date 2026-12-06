import { Agent } from "./Agent";

export function Header() {
  return (
    <header className="dd-header">
      <div className="dd-bar">
        <a className="dd-logo" href="#step-0">
          <Agent kind="scout" size={30} />
          Darwin Desk
        </a>
        <nav aria-label="Story chapters">
          <a href="#step-1">Earn</a>
          <a href="#step-2">Verify</a>
          <a href="#step-3">Evolve</a>
          <a href="#step-4">Proof</a>
          <a href="#step-5">Buy</a>
        </nav>
        <div className="dd-right">
          {/* TODO(data): drive from fleet health in /v1/stats instead of a static label */}
          <span className="dd-live">Fleet live</span>
          <a className="dd-btn" href="#step-5">
            Skip to live
          </a>
        </div>
      </div>
    </header>
  );
}
