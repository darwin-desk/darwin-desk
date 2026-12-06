import { Buy } from "./Buy";
import { loadStats, loadStory, loadTraderControl } from "./data";
import { Earn } from "./Earn";
import { Evolve } from "./Evolve";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { Hero } from "./Hero";
import { Proof } from "./Proof";
import { Stage } from "./Stage";
import { Verify } from "./Verify";

// Rendered per request so the pulse line and counters show the current ledger.
export const dynamic = "force-dynamic";

// The trader writes to HCS `decisions` every 15 minutes; two missed cycles and the fleet is not called live.
const LIVE_WINDOW_MS = 45 * 60_000;

export default async function StoryPage() {
  const [story, stats, control] = await Promise.all([loadStory(), loadStats(), loadTraderControl()]);
  const alive = story.fleet?.filter((agent) => agent.status === "alive") ?? [];
  const live =
    story.lastDecisionTs !== null && Date.now() - Date.parse(story.lastDecisionTs) < LIVE_WINDOW_MS ? alive.length : 0;

  return (
    <>
      <Header live={live} />
      <main className="dd-wrap">
        <div className="dd-col">
          <Hero sale={story.sale} />
          <Earn sale={story.sale} />
          <Verify check={story.controlCheck} naiveSale={story.naiveSale} />
          <Evolve newborn={story.fleet?.find((agent) => agent.name === "flow-g1") ?? null} stats={stats} />
          <Proof stats={stats} trader={story.trader} control={control} />
          <Buy sellers={alive} />
        </div>
        <aside className="dd-side" aria-label="Fleet stage">
          <Stage
            events={story.events}
            retired={story.fleet?.filter((agent) => agent.status === "retired").map((agent) => agent.name) ?? []}
          />
        </aside>
      </main>
      <Footer />
    </>
  );
}
