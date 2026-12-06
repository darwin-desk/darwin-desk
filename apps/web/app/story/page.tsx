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

export default async function StoryPage() {
  const [story, stats, control] = await Promise.all([loadStory(), loadStats(), loadTraderControl()]);

  return (
    <>
      <Header />
      <main className="dd-wrap">
        <div className="dd-col">
          <Hero sale={story.sale} />
          <Earn sale={story.sale} />
          <Verify />
          <Evolve />
          <Proof stats={stats} trader={story.trader} control={control} />
          <Buy />
        </div>
        <aside className="dd-side" aria-label="Fleet stage">
          <Stage events={story.events} />
        </aside>
      </main>
      <Footer />
    </>
  );
}
