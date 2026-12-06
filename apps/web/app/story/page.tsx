import { Buy } from "./Buy";
import { Earn } from "./Earn";
import { Evolve } from "./Evolve";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { Hero } from "./Hero";
import { Proof } from "./Proof";
import { Stage } from "./Stage";
import { Verify } from "./Verify";

export default function StoryPage() {
  return (
    <>
      <Header />
      <main className="dd-wrap">
        <div className="dd-col">
          <Hero />
          <Earn />
          <Verify />
          <Evolve />
          <Proof />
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
