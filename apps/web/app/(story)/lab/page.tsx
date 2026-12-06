import type { Metadata } from "next";
import { Footer } from "../Footer";
import { formatHbar } from "../format";
import { Header } from "../Header";
import { LedgerChart, PriorChart, SeedChart } from "./charts";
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
          <h2>Three fleets</h2>
          <p>All three start from the live founders. They differ in one thing only: a newborn&apos;s genome.</p>
          <ul className="dd-legend">
            {fleets.map((f) => (
              <li key={f.kind} className={`is-${f.kind}`}>
                {f.fleet}: {f.newborn}.
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>Results</h2>
          <figure>
            <div className="dd-chart">
              <LedgerChart />
            </div>
            <figcaption>
              Net ledger in HBAR, external revenue minus costs. Line: mean of {seeds} seeds. Band: 95% CI.
            </figcaption>
          </figure>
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
          <h2>Seed by seed</h2>
          <figure>
            <div className="dd-chart">
              <SeedChart />
            </div>
            <figcaption>
              Net ledger at the end of each run, in HBAR. Dot: one seed. Bar: the fleet mean. {negativeSeedsEvolved}/
              {seeds} evolved runs end below zero.
            </figcaption>
          </figure>
        </section>

        <section>
          <h2>Where the profit comes from</h2>
          <ol className="dd-loop">
            <li>
              <b>Birth</b> A new seller has no record.
            </li>
            <li>
              <b>Trust</b> The buyer assumes {livePrior} and buys.
            </li>
            <li>
              <b>Record</b> Signals resolve at {accuracyRange} accuracy. Sales fall.
            </li>
            <li>
              <b>Replace</b> The fleet breeds a child. The record resets.
            </li>
          </ol>
          <p>
            The loop repeats with every birth. Births per run: {fleets.map((f) => `${f.fleet} ${Math.round(f.births)}`).join(" · ")}.
          </p>
          <figure>
            <div className="dd-chart">
              <PriorChart />
            </div>
            <figcaption>
              Same runs, two buyer priors. Net ledger in HBAR, mean and 95% CI. Filled: the live {livePrior}. Hollow:
              a neutral {neutralPrior}.
            </figcaption>
          </figure>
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
