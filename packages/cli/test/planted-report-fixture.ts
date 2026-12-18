import { readFileSync } from "node:fs";
import { cli, sidecar, type Output, type Repository } from "./report-directory-fixture.js";

// Shared setup for the planted-report tests (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1a): the
// spec's minimal example (one rule, linked tests in two layers) as Vitest JSON and pytest JUnit reports of a
// correct run and of a run with a planted violation. Written by hand in the runners' shapes; no runner is started.

/** One rule, two linked tests in two layers, as in the spec's minimal example. */
export const REGISTRY = `version: 0
rules:
  - id: INV-01
    statement: A discount never makes a price negative.
    source: Example
    rationale: Customers would be paid to buy.
    status: approved
    tests:
      - "price.test.ts::discount never goes below zero"
      - "cart.test.ts::cart total stays non-negative"
      - "test_price.py::test_discount_never_below_zero"
      - "test_cart.py::test_cart_total_non_negative"
`;

export const FILES = {
  "invariants.yaml": REGISTRY,
  "price.test.ts": 'import { it } from "vitest";\nit("discount never goes below zero", () => {});\n',
  "cart.test.ts": 'import { it } from "vitest";\nit("cart total stays non-negative", () => {});\n',
  "test_price.py": "def test_discount_never_below_zero():\n    assert True\n",
  "test_cart.py": "def test_cart_total_non_negative():\n    assert True\n",
};

/** A Vitest JSON report of both TypeScript tests; `violation`: both failed on their assertion. */
export const vitestRun = (violation: boolean) => JSON.stringify({
  startTime: Date.parse("2026-12-17T11:00:00Z"),
  success: !violation,
  testResults: [
    ["/w/price.test.ts", "discount never goes below zero", "expected -4 to be +0"],
    ["/w/cart.test.ts", "cart total stays non-negative", "expected -2 to be 2"],
  ].map(([name, title, message]) => ({
    name, status: violation ? "failed" : "passed",
    assertionResults: [{
      ancestorTitles: [], title, fullName: title, status: violation ? "failed" : "passed",
      failureMessages: violation ? [`AssertionError: ${message}`] : [],
    }],
  })),
});

/** A pytest JUnit report of both Python tests; `violation`: both failed on their assertion. */
export const pytestRun = (violation: boolean) => {
  const testcase = (module: string, name: string, message: string) => violation
    ? `  <testcase classname="${module}" name="${name}" time="0.001"><failure message="${message}">def ${name}():
&gt;       ${message}
E       AssertionError</failure></testcase>`
    : `  <testcase classname="${module}" name="${name}" time="0.001"/>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="0" failures="${violation ? 2 : 0}" skipped="0" tests="2" time="0.01" timestamp="2026-12-17T11:00:00.000000+00:00" hostname="h">
${testcase("test_price", "test_discount_never_below_zero", "assert -4 &gt;= 0")}
${testcase("test_cart", "test_cart_total_non_negative", "assert -2 == 2")}
</testsuite></testsuites>
`;
};

export const RUN = ["--run-id", "123", "--run-attempt", "1"];

/** Both CLI streams and the exit code, with the temporary directory and the commit id replaced. */
export const normalized = (r: Repository, output: Output) => {
  const clean = (text: string) => text.replaceAll(r.dir, "<repo>").replaceAll(r.head, "<commit>").replaceAll(r.head.slice(0, 7), "<commit7>");
  return { status: output.status, stdout: clean(output.stdout), stderr: clean(output.stderr) };
};

/** A manifest as written, with the time of stamping and the tool version replaced. */
export const manifestText = (r: Repository, report: string) => readFileSync(sidecar(r.dir, report), "utf8")
  .replaceAll(r.head, "<commit>").replace(/"stampedAt": "[^"]*"/, '"stampedAt": "<time>"').replace(/"tool": "[^"]*"/, '"tool": "<tool>"');

/** `check` advisory and strict (with and without `--require-execution`), text and `--json`. */
export function checks(r: Repository, args: string[]) {
  const modes: Record<string, string[]> = {
    advisory: RUN,
    "advisory, --require-execution": [...RUN, "--require-execution"],
    strict: [...RUN, "--require-provenance"],
    "strict, --require-execution": [...RUN, "--require-provenance", "--require-execution"],
  };
  return Object.fromEntries(Object.entries(modes).flatMap(([name, flags]) => [[], ["--json"]].map((json) =>
    [`${name}${json.length ? ", --json" : ""}`, normalized(r, cli(r.dir, "check", ...args, ...flags, ...json))])));
}

/** Both report kinds of one run: the Vitest JSON report (with its report root) and the pytest JUnit report. */
export const REPORTS = (run: "ok" | "violation") => ({
  [`reports/${run}.json`]: vitestRun(run === "violation"),
  [`reports/${run}.xml`]: pytestRun(run === "violation"),
});
export const reportArgs = (run: "ok" | "violation") => ["--report", `reports/${run}.json`, "--report", `reports/${run}.xml`, "--report-root", "/w"];

