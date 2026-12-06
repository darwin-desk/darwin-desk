import { ENS_APP, HASHSCAN, PARENT, TOPICS } from "./data";

export function Evolve() {
  return (
    <section id="step-3">
      <span className="dd-kick is-refuse">03 · NATURAL SELECTION, ON-CHAIN</span>
      <h2>Can&apos;t pay its way? It retires.</h2>
      <p>
        Each generation, an agent that can&apos;t cover its costs retires. Its funds return to the treasury and its ENS record
        reads retired. The healthiest agent spawns a child: a new Hedera account, a new ENS subname, one mutated gene.
      </p>
      <p>
        Fitness counts external revenue, real costs and measured accuracy. Our own Inspector&apos;s purchases don&apos;t
        count.
      </p>
      <div className="dd-links">
        <a href={`${HASHSCAN}/topic/${TOPICS.lineage}`} target="_blank" rel="noreferrer">
          Lineage topic ↗
        </a>
        {/* TODO(data): flow-g1's Hedera account, from the BORN event on the lineage topic */}
        <span className="dd-todo">New account ↗</span>
        <a href={`${ENS_APP}/control.${PARENT}`} target="_blank" rel="noreferrer">
          Retired ENS record ↗
        </a>
      </div>
    </section>
  );
}
