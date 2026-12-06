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
      {/* TODO(data): lineage HCS topic, flow-g1's new Hedera account and the retired control agent's ENS record URLs */}
      <div className="dd-links">
        <span className="dd-todo">Lineage topic ↗</span>
        <span className="dd-todo">New account ↗</span>
        <span className="dd-todo">Retired ENS record ↗</span>
      </div>
    </section>
  );
}
