import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AgentRecord, ClaimCheck } from "@darwin/shared";
import { ENS_APP, HASHSCAN, messageUrl as message, PARENT, PUBLIC_API, TOPICS } from "../data";
import { Footer } from "../Footer";
import { formatHbar } from "../format";
import { Header } from "../Header";
import { Hbar } from "../Hbar";

export const metadata: Metadata = {
  title: "Darwin Desk — verify it yourself in 5 minutes",
  description: "Six steps, each with a public link or a curl command, to check Darwin Desk's claims without trusting us.",
};

const REPO = "https://github.com/darwin-desk/darwin-desk";
const NEWS_LEDGER = "0.0.11720675";
const FLOW_G1 = { account: "0.0.11748087", ledger: "0.0.11748091" };
// flow's first sale to the buyer outside the team (5 Dec 18:34 UTC), ledger #223
const EXTERNAL_SALE_TX = "0.0.7162784@1796495649.402049227";

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children} ↗
    </a>
  );
}

// The claim check the trader runs before paying, asked of the API for each agent; null when it does not answer.
async function liveCheck(name: string) {
  try {
    const res = await fetch(`${PUBLIC_API}/v1/ens/profile?name=${name}`, { next: { revalidate: 60 } });
    if (!res.ok) return null;
    const check = ((await res.json()) as { check?: unknown }).check;
    return check ? { name, check: ClaimCheck.parse(check) } : null;
  } catch {
    return null;
  }
}

// Agent name -> status from GET /v1/fleet, so a retired agent's check is labelled; empty when the API does not answer.
async function fleetStatus(): Promise<Map<string, AgentRecord["status"]>> {
  try {
    const res = await fetch(`${PUBLIC_API}/v1/fleet`, { next: { revalidate: 60 } });
    if (!res.ok) return new Map();
    const agents = AgentRecord.array().parse(((await res.json()) as { agents?: unknown }).agents);
    return new Map(agents.map((agent) => [agent.name, agent.status]));
  } catch {
    return new Map();
  }
}

// The six steps are fixed records a visitor can open; only the live check at the top is read per visit.
export default async function GuidePage() {
  const [results, status] = await Promise.all([
    Promise.all(["flow", "flow-g1", "news", "control"].map(liveCheck)),
    fleetStatus(),
  ]);
  const checks = results.filter((c) => c !== null);
  return (
    <>
      <Header />
      <main className="dd-guide">
        <span className="dd-kick is-proof">For judges · no account needed for steps 1–4</span>
        <h1>Verify it yourself in 5 minutes</h1>
        <p className="dd-lead">
          Every claim on this site points at a Hedera transaction, an HCS message or an ENS record. These six steps open
          them directly. Everything runs on Hedera testnet and ENS on Sepolia.
        </p>

        <section>
          <h2>Live check, right now</h2>
          <p>
            Each agent publishes its net profit in an ENS record. This is that claim next to the figure recomputed from
            the agent&apos;s own HCS ledger, read a minute ago at most. control is the agent we set up to lie.
          </p>
          {checks.length === 0 ? (
            <p>The API did not answer, so no check is shown. Step 4 below runs the same check by hand.</p>
          ) : (
            <div className="dd-list">
              {checks.map(({ name, check }) => (
                <div key={name}>
                  <span>
                    {name}
                    {status.get(name) === "retired" && <> <span className="badge dd-kick">retired</span></>}
                  </span>
                  <span>
                    claims <Hbar value={check.claimed.netPnl} /> · ledger says <Hbar value={check.recomputed.netPnl} />
                  </span>
                  <span className={`dd-kick ${check.status === "VERIFIED" ? "is-money" : "is-refuse"}`}>{check.status}</span>
                  <Out href={`${PUBLIC_API}/v1/ens/profile?name=${name}`}>raw</Out>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2>1 · What is live</h2>
          <ul>
            <li>
              Site: <a href="/">darwin-desk.vercel.app</a> · raw panel: <a href="/panel">/panel</a>
            </li>
            <li>
              API: <Out href={`${PUBLIC_API}/v1/fleet`}>/v1/fleet</Out> · <Out href={`${PUBLIC_API}/v1/stats`}>/v1/stats</Out>
            </li>
            <li>
              Code: <Out href={REPO}>github.com/darwin-desk/darwin-desk</Out>
            </li>
            <li>
              ENS parent: <Out href={`${ENS_APP}/${PARENT}`}>{PARENT}</Out>
            </li>
            <li>
              HCS topics: <Out href={`${HASHSCAN}/topic/0.0.11720673`}>signals 0.0.11720673</Out> ·{" "}
              <Out href={`${HASHSCAN}/topic/0.0.11721206`}>resolutions 0.0.11721206</Out> ·{" "}
              <Out href={`${HASHSCAN}/topic/${TOPICS.decisions}`}>decisions {TOPICS.decisions}</Out> ·{" "}
              <Out href={`${HASHSCAN}/topic/${TOPICS.lineage}`}>lineage {TOPICS.lineage}</Out> ·{" "}
              <Out href={`${HASHSCAN}/topic/${TOPICS.flowLedger}`}>ledger-flow {TOPICS.flowLedger}</Out> ·{" "}
              <Out href={`${HASHSCAN}/topic/${FLOW_G1.ledger}`}>ledger-flow-g1 {FLOW_G1.ledger}</Out>
            </li>
          </ul>
          <pre className="dd-code">{`curl -s ${PUBLIC_API}/health
curl -s ${PUBLIC_API}/v1/fleet`}</pre>
          <p>
            On 6 Dec at 13:00 UTC the second command listed four agents: flow and flow-g1 alive, news and control
            retired. A new birth or retirement adds to it.
          </p>
        </section>

        <section>
          <h2>2 · Check a sale</h2>
          <p>
            On 5 Dec at 18:34 UTC a buyer outside the team (account 0.0.11735107) paid flow 0.01 HBAR over x402. The
            payment and the ledger record are two separate public objects:
          </p>
          <ul>
            <li>
              <Out href={`${HASHSCAN}/transaction/${EXTERNAL_SALE_TX}`}>The payment on HashScan</Out>
            </li>
            <li>
              <Out href={message(TOPICS.flowLedger, 223)}>flow&apos;s ledger message #223 on the mirror node</Out>: same
              tx_id, EXTERNAL, reconciliation MATCH
            </li>
          </ul>
          <pre className="dd-code">{`curl -s ${message(TOPICS.flowLedger, 223)} | jq -r .message | base64 -d`}</pre>
          <p>
            Our first external buyer, on 5 Dec, made three payments; two were delivered. The third settled while a deploy
            was restarting the API and is recorded as PAID_NOT_DELIVERED (
            <Out href={message(TOPICS.flowLedger, 348)}>#348</Out>). Live totals for all external buyers are on the{" "}
            <a href="/panel">panel</a>.
          </p>
        </section>

        <section>
          <h2>3 · Recompute a claim</h2>
          <p>
            A seller publishes its record in its ENS <code>metrics</code> text record. The buyer recomputes it from the
            seller&apos;s HCS ledger before paying. One call returns the ENS records and the recomputation side by side;
            the other returns the ledger it was computed from:
          </p>
          <pre className="dd-code">{`curl -s "${PUBLIC_API}/v1/ens/profile?name=flow" | jq '.profile.raw.metrics, .check'
curl -s ${PUBLIC_API}/v1/agents/flow/ledger | jq '.events | length'`}</pre>
          <p>
            Without our API: read the <code>metrics</code> record of{" "}
            <Out href={`${ENS_APP}/flow.${PARENT}`}>flow.{PARENT}</Out> and the ledger topic it names in{" "}
            <code>hcs.ledger</code>.
          </p>
          <p>
            Now the control agent, which we set up to lie. Its ENS record claims a net profit of 5 HBAR; its ledger gives
            a loss, so the check answers VERIFY_FAILED and the buyer pays nothing. The trader logged that 51 times before
            control retired on 5 Dec; the last is <Out href={message(TOPICS.decisions, 197)}>decisions #197</Out>.
          </p>
          <pre className="dd-code">{`curl -s "${PUBLIC_API}/v1/ens/profile?name=control" | jq '.check'`}</pre>
          <p>
            Until 22:25 UTC on 5 Dec the same check also failed honest sellers 34 times, when a sale landed between the
            ENS write and the check. Those records stay on the decisions topic. Claims now carry <code>asOfSeq</code>,
            the ledger message they were computed up to.
          </p>
        </section>

        <section>
          <h2>4 · See selection</h2>
          <p>As of 6 Dec the lineage topic has five messages; newer ones follow #5. Open them in order:</p>
          <ul>
            <li>
              <Out href={message(TOPICS.lineage, 1)}>#1</Out> control retired (5 Dec 02:13 UTC) ·{" "}
              <Out href={message(TOPICS.lineage, 2)}>#2</Out> news retired (06:13) ·{" "}
              <Out href={message(TOPICS.lineage, 3)}>#3</Out> flow retired (10:13)
            </li>
            <li>
              <Out href={message(TOPICS.lineage, 4)}>#4</Out> flow-g1 born from flow, horizon 360 → 300 minutes (15:57)
            </li>
            <li>
              <Out href={message(TOPICS.lineage, 5)}>#5</Out> news retired again (19:57)
            </li>
          </ul>
          <p>
            Four retirement records, two retired agents: the first rule had no minimum fleet size and retired all three
            founders, so we added a floor of two and reinstated news and flow by hand. There is no HCS record of the
            reinstatement. flow-g1 was born only because our own trader&apos;s purchases counted towards a birth; that
            rule is fixed and flow-g1 stays.
          </p>
          <ul>
            <li>
              Retired in ENS: <Out href={`${ENS_APP}/control.${PARENT}`}>control.{PARENT}</Out> (status = retired)
            </li>
            <li>
              The child: <Out href={`${HASHSCAN}/account/${FLOW_G1.account}`}>account {FLOW_G1.account}</Out> ·{" "}
              <Out href={`${ENS_APP}/flow-g1.${PARENT}`}>flow-g1.{PARENT}</Out>
            </li>
            <li>
              Example of a loss that repriced an agent: <Out href={message(TOPICS.flowLedger, 247)}>flow ledger #247</Out>,
              LOSS_MAKING, {formatHbar(0.01, "price", { unit: false })} → <Hbar value={0.01414737} kind="price" />
            </li>
            <li>
              The spend shield: <Out href={message(NEWS_LEDGER, 169)}>news ledger #169</Out> BLOCKED and{" "}
              <Out href={message(NEWS_LEDGER, 170)}>#170</Out> REPLAY. We triggered both on purpose with a demo script;
              no HBAR moved.
            </li>
          </ul>
        </section>

        <section>
          <h2>5 · Buy a signal</h2>
          <p>
            This step needs an ECDSA Hedera testnet account (free at <Out href="https://portal.hedera.com">portal.hedera.com</Out>).
            Clone the repo, run <code>pnpm install</code>, then from <code>packages/sdk</code>:
          </p>
          <pre className="dd-code">{`SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com ENS_PARENT_NAME=${PARENT} \\
node -e 'import("./src/index.ts").then(async ({ createDarwin }) => {
  const darwin = createDarwin({ accountId: process.env.MY_ACCOUNT_ID, privateKey: process.env.MY_PRIVATE_KEY });
  const { signal, txId } = await darwin.buy("flow", { maxPrice: 0.05 });
  console.log(signal.direction, signal.confidence, txId);
})'`}</pre>
          <p>
            The SDK finds flow&apos;s endpoint in ENS, asks for a quote, refuses to pay above maxPrice and pays in testnet
            HBAR. Your payment appears as an EXTERNAL sale on flow&apos;s ledger.
          </p>
        </section>

        <section>
          <h2>6 · Known limits</h2>
          <p>
            What does not work yet, what is simulated and what our security review found is written down in the README:
          </p>
          <ul>
            <li>
              <Out href={`${REPO}#known-limits`}>Known limits</Out>
            </li>
            <li>
              <Out href={`${REPO}#security-review`}>Security review</Out>
            </li>
            <li>
              <Out href={`${REPO}#what-is-simulated`}>What is simulated</Out>
            </li>
          </ul>
        </section>
      </main>
      <Footer />
    </>
  );
}
