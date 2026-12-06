import { Earn } from "./Earn";
import { Header } from "./Header";
import { Hero } from "./Hero";
import { Stage } from "./Stage";

export default function StoryPage() {
  return (
    <>
      <Header />
      <main className="dd-wrap">
        <div className="dd-col">
          <Hero />
          <Earn />
        </div>
        <aside className="dd-side" aria-label="Fleet stage">
          <Stage />
        </aside>
      </main>
    </>
  );
}
