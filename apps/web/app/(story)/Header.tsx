import { Agent } from "./Agent";
import { ThemeToggle } from "./Theme";

// `live` is the number of agents alive while the trader is still writing to HCS; 0 hides the label.
export function Header({ live = 0 }: { live?: number }) {
  return (
    <header className="dd-header">
      <div className="dd-bar">
        <a className="dd-logo" href="/">
          <Agent kind="scout" size={30} />
          Darwin Desk
        </a>
        <nav aria-label="Story chapters">
          <a href="/#step-1">Earn</a>
          <a href="/#step-2">Verify</a>
          <a href="/#step-3">Evolve</a>
          <a href="/#step-4">Proof</a>
          <a href="/#step-5">Buy</a>
          <a href="/guide">Guide</a>
        </nav>
        <div className="dd-right">
          {live > 0 && <span className="dd-live">{live} agents live</span>}
          <ThemeToggle />
          <a className="dd-btn" href="/guide">
            Verify it yourself
          </a>
        </div>
      </div>
    </header>
  );
}
