import { describe, expect, it } from "vitest";
import {
  CART_TESTS, CASE_1, cli, FAILED, PRICE, PRICE_TESTS, PROBE, REGISTRY, REPORT_ROOT, repository, SLOW, vitestReport,
  type Output, type Repository,
} from "./probe-fixture.js";

// Characterization for .ai/specs/2026-12-18-recorded-violation-probe.md, phase 1c (probe states in `check`).
// Recorded on the code before `check` read a probe file: `check` without and with `--report` (advisory,
// `--require-execution`, `--require-provenance`), with `--base`, and with `--json`, on the spec's minimal example,
// for a repository WITHOUT `invariants.probes.yaml`. Phase 1c must keep every one of these outputs byte for byte
// (spec, Delta: "Scenario: No probe file"). Never update this file or its snapshot for the probe work.

const outputs = (r: Repository, output: Output, commits: Record<string, string> = {}) =>
  ({ status: output.status, stdout: r.clean(output.stdout, commits), stderr: r.clean(output.stderr, commits) });

/** Every `check` mode on the work tree as it is, each in text and `--json`. */
function everyMode(r: Repository, reports: Record<string, string>, base: string, commits: Record<string, string>) {
  const check = (...args: string[]) => outputs(r, cli(r.dir, "check", ...args), commits);
  const both = (...args: string[]) => ({ text: check(...args), json: check(...args, "--json") });
  const out: Record<string, unknown> = {
    plain: both(),
    base: both("--base", base),
  };
  for (const [name, path] of Object.entries(reports)) {
    out[`${name} advisory`] = both("--report", path, ...REPORT_ROOT);
    out[`${name} require-execution`] = both("--report", path, ...REPORT_ROOT, "--require-execution");
    out[`${name} require-provenance`] = both("--report", path, ...REPORT_ROOT, "--require-provenance");
    out[`${name} both strict, base`] = both("--report", path, ...REPORT_ROOT, "--require-execution", "--require-provenance", "--base", base);
  }
  return out;
}

describe("characterization before probe states in check (phase 1c): no probe file", () => {
  it("[INV-08] [INV-23] check on the minimal example, every mode, correct and planted reports", () => {
    const r = repository(CASE_1);
    r.git("branch", "base");
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport("passed", "passed"));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    const failing = r.report("failing.json", vitestReport(FAILED.price, "passed"));
    expect(cli(r.dir, "stamp", failing).status).toBe(0);
    const unstamped = r.report("unstamped.json", vitestReport("passed", "passed"));
    const planted = r.commit({ "src/price.ts": PRICE.violation }, "probe");
    const bad = r.report("planted.json", vitestReport(FAILED.price, FAILED.cart));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const commits = { correct, planted };
    expect(everyMode(r, { ok, failing, unstamped, planted: bad }, "base", commits)).toMatchSnapshot();
  }, SLOW);

  it("[INV-08] [INV-09] check after a test edit since the base, and with a rule without a test", () => {
    const r = repository(CASE_1);
    r.git("branch", "base");
    // Case 3: the unit test weakened, committed; then a second rule without a test.
    const weakened = r.commit({ "test/price.test.ts": PRICE_TESTS.weak }, "weaken");
    const ok = r.report("ok.json", vitestReport("passed", "passed"));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    const before = everyMode(r, { ok }, "base", { weakened });
    const untested = r.commit({
      "invariants.yaml": `${REGISTRY}  - id: INV-02\n    statement: A cart is never empty.\n    source: Example\n    rationale: An empty cart has no total.\n`,
      "test/cart.test.ts": CART_TESTS.weak,
    }, "second rule");
    const ok2 = r.report("ok2.json", vitestReport("passed", "passed"));
    expect(cli(r.dir, "stamp", ok2).status).toBe(0);
    const after = everyMode(r, { ok: ok2 }, "base", { weakened, untested });
    expect({ before, after }).toMatchSnapshot();
  }, SLOW);

  it("[INV-08] check on an invalid registry and on a registry below the work-tree root", () => {
    const r = repository({
      ...Object.fromEntries(Object.entries(CASE_1).map(([path, text]) => [`pkg/${path}`, text])),
      "invariants.yaml": "version: 0\nrules:\n  - id: INV-01\n",
    });
    r.git("branch", "base");
    const ok = r.report("ok.json", vitestReport("passed", "passed"));
    const pkg = `${r.dir}/pkg`;
    expect(cli(pkg, "stamp", ok).status).toBe(0);
    const check = (cwd: string, ...args: string[]) => outputs(r, cli(cwd, "check", ...args));
    expect({
      invalid: [check(r.dir), check(r.dir, "--json"), check(r.dir, "--report", ok, ...REPORT_ROOT)],
      below: [
        check(pkg), check(pkg, "--json"), check(pkg, "--base", "base"),
        check(pkg, "--report", ok, ...REPORT_ROOT, "--require-provenance"),
        check(pkg, "--report", ok, ...REPORT_ROOT, "--require-provenance", "--json"),
      ],
    }).toMatchSnapshot();
  }, SLOW);
});
