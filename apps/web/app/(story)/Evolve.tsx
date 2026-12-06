import type { AgentRecord } from "@darwin/shared";
import { ENS_APP, HASHSCAN, PARENT, TOPICS } from "./data";

export function Evolve({ newborn }: { newborn: AgentRecord | null }) {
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
      <p className="dd-note">
        The lineage topic holds four retirement records for two retired agents. On 5 Dec the rule had no minimum fleet size
        and retired all three founders; we added the floor and reinstated news and flow by hand. The rule retired news again
        at 19:57 UTC. flow-g1 was born while our own trader&apos;s purchases still counted towards a birth; that rule is fixed
        too. The next birth needs a parent that profits from buyers outside the team; at today&apos;s prices that is more
        than a hundred external sales, so for now the live fleet only retires.
      </p>
      <div className="dd-links">
        <a href={`${HASHSCAN}/topic/${TOPICS.lineage}`} target="_blank" rel="noreferrer">
          Lineage topic ↗
        </a>
        {newborn && (
          <a href={`${HASHSCAN}/account/${newborn.hederaAccountId}`} target="_blank" rel="noreferrer">
            flow-g1&apos;s account ↗
          </a>
        )}
        <a href={`${ENS_APP}/flow-g1.${PARENT}`} target="_blank" rel="noreferrer">
          flow-g1 in ENS ↗
        </a>
        <a href={`${ENS_APP}/control.${PARENT}`} target="_blank" rel="noreferrer">
          Retired ENS record ↗
        </a>
      </div>
    </section>
  );
}
