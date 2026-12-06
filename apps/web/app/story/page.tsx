import { Buy } from "./Buy";
import { loadLatestSale, loadStats } from "./data";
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
  const [sale, stats] = await Promise.all([loadLatestSale(), loadStats()]);

  return (
    <>
      <Header />
      <main className="dd-wrap">
        <div className="dd-col">
          <Hero sale={sale} />
          <Earn sale={sale} />
          <Verify />
          <Evolve />
          <Proof stats={stats} />
          <Buy />
        </div>
        <aside className="dd-side" aria-label="Fleet stage">
          <Stage />
        </aside>
      </main>
      <Footer />
    </>
  );
}
