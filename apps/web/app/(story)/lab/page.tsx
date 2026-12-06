import type { Metadata } from "next";
import { Footer } from "../Footer";
import { formatHbar } from "../format";
import { Header } from "../Header";
import {
  accuracyRange,
  dataRange,
  fleets,
  livePrior,
  negativeSeedsEvolved,
  neutralPrior,
  neutralPriorAllLose,
  seeds,
} from "./data";

export const metadata: Metadata = {
  title: "Darwin Desk — Darwin Lab",
  description: "The evolution engine replayed offline on hourly mainnet prices: three fleets, net ledger and births.",
};

const REPO = "https://github.com/darwin-desk/darwin-desk";
const SOURCE = "apps/lab/results/lab-2026-12-05.json";

const hbar = (n: number) => formatHbar(n, "amount", { unit: false });

export default function LabPage() {
  return (
    <>
      <Header />
      <main className="dd-guide">
        <h1>Darwin Lab</h1>
        <p className="dd-lead">
          The same evolution engine, replayed offline on hourly mainnet HBAR/SAUCE prices, {dataRange}. Rule-based
          signals, no LLM, {seeds} seeds.
        </p>
        <p>
          The Lab does not drive the live fleet. It tests the selection rule over thousands of hours we could not wait
          for.
        </p>

        <section>
          <h2>Results</h2>
          <div className="dd-table">
            <table>
              <thead>
                <tr>
                  <th>Fleet</th>
                  <th>Net ledger (HBAR, 95% CI)</th>
                  <th>Alive at end</th>
                  <th>Births</th>
                </tr>
              </thead>
              <tbody>
                {fleets.map((f) => (
                  <tr key={f.fleet}>
                    <td>{f.fleet}</td>
                    <td>
                      {hbar(f.netMean)} [{hbar(f.ciLow)}; {hbar(f.ciHigh)}]
                    </td>
                    <td>{f.survivors.toFixed(1)}</td>
                    <td>{Math.round(f.births)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h2>Findings</h2>
          <ul>
            <li>Evolved beats random, not fixed.</li>
            <li>
              {negativeSeedsEvolved}/{seeds} evolved runs end negative; one seed carries the mean.
            </li>
            <li>Accuracy is {accuracyRange} in every fleet. Profit does not come from signal quality.</li>
            <li>
              It comes from a reputation reset: the buyer gives a new seller an optimistic {livePrior} prior, and a
              fleet that breeds often harvests it.
              {neutralPriorAllLose && ` With a neutral ${neutralPrior} prior, all three fleets lose.`}
            </li>
            <li>We report this as a design finding, not a win.</li>
          </ul>
        </section>

        <section>
          <p>
            Source: <a href={`${REPO}/blob/main/${SOURCE}`}>{SOURCE}</a> · method and assumptions:{" "}
            <a href={`${REPO}/blob/main/docs/lab.md`}>docs/lab.md</a>
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
