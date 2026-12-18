import { describe, expect, it } from "vitest";
import { cli, put, repository, SLOW } from "./report-directory-fixture.js";
import { checks, FILES, manifestText, normalized, reportArgs, REPORTS, RUN } from "./planted-report-fixture.js";

// Characterization for .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1a, Implementation Plan step 1):
// `stamp` and `check --report` (advisory and strict, text and `--json`) for a report of a correct run and a
// report of a violation run, neither stamped with `--probe`. The snapshot was recorded on 0.0.20 code, before
// `--probe` existed: a report stamped without `--probe` must keep this output byte for byte. Never update this
// file or its snapshot for the probe work.

describe("characterization: reports of a correct run and a violation run, stamped without --probe", () => {
  it.each(["ok", "violation"] as const)("[INV-28] [INV-29] stamp of the %s run: output and manifest", (run) => {
    const r = repository(FILES);
    put(r.dir, REPORTS(run));
    expect({
      stamp: normalized(r, cli(r.dir, "stamp", `reports/${run}.json`, `reports/${run}.xml`, ...RUN)),
      json: manifestText(r, `reports/${run}.json`),
      xml: manifestText(r, `reports/${run}.xml`),
      again: normalized(r, cli(r.dir, "stamp", `reports/${run}.json`, ...RUN)),
      relabel: normalized(r, cli(r.dir, "stamp", `reports/${run}.json`, "--run-id", "124")),
    }).toMatchSnapshot();
  }, SLOW);

  it.each(["ok", "violation"] as const)("[INV-08] [INV-23] check --report with the %s run's pytest JUnit and Vitest JSON reports", (run) => {
    const r = repository(FILES);
    put(r.dir, REPORTS(run));
    expect(cli(r.dir, "stamp", `reports/${run}.json`, `reports/${run}.xml`, ...RUN).status).toBe(0);
    expect(checks(r, reportArgs(run))).toMatchSnapshot();
  }, SLOW);

  it.each([
    { name: "pytest JUnit", report: "reports/violation.xml", roots: [] as string[] },
    { name: "Vitest JSON", report: "reports/violation.json", roots: ["--report-root", "/w"] },
  ])("[INV-08] check --report with only the violation run's $name report", ({ report, roots }) => {
    const r = repository(FILES);
    put(r.dir, REPORTS("violation"));
    expect(cli(r.dir, "stamp", report, ...RUN).status).toBe(0);
    expect(checks(r, ["--report", report, ...roots])).toMatchSnapshot();
  }, SLOW);
});
