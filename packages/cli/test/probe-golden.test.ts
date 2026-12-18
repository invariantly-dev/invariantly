import { describe, expect, it } from "vitest";
import {
  CART_TESTS, CASE_1, cli, FAILED, PRICE, PROBE, put, REPORT_ROOT, repository, scratch, SLOW, vitestReport, type Output, type Repository,
} from "./probe-fixture.js";

// Characterization for .ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b (`probe record`). Recorded on the
// code before `probe` existed: the help text, the usage errors of the other commands, `stamp` (with and without
// `--probe`) and `check --report` (advisory and strict, text and `--json`) on the spec's minimal example. Phase 1b
// must keep every one of these outputs byte for byte. The only addition `--help` may carry is the `probe record`
// entry and its exit-code line, which `withoutProbe` removes before comparing (on the old code it removes nothing).
// Never update this file or its snapshot for the probe work.

/** `--help` without the `probe record` entry and its exit-code paragraph. */
export function withoutProbe(help: string): string {
  const out: string[] = [];
  let skipping: "entry" | "exit" | undefined;
  for (const line of help.split("\n")) {
    if (skipping === "entry" && /^ {2}invariantly /.test(line)) skipping = undefined;
    if (skipping === "exit" && !/^ {12}/.test(line)) skipping = undefined;
    if (line.startsWith("  invariantly probe record")) skipping = "entry";
    if (line.startsWith("  probe     ")) skipping = "exit";
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

const outputs = (r: Repository, output: Output, commits: Record<string, string> = {}) =>
  ({ status: output.status, stdout: r.clean(output.stdout, commits), stderr: r.clean(output.stderr, commits) });

describe("characterization before probe record (phase 1b)", () => {
  it("[INV-04] --help without the probe record entry, and the help that usage errors print", () => {
    const dir = scratch();
    const help = cli(dir, "--help");
    expect(help.status).toBe(0);
    expect(withoutProbe(help.stdout)).toMatchSnapshot("--help");
    expect(cli(dir)).toMatchSnapshot("no arguments");
  }, SLOW);

  it("[INV-04] usage errors of the existing commands", () => {
    const dir = scratch();
    const calls = [
      ["frobnicate"], ["validate", "a.yaml", "b.yaml"], ["check", "--frobnicate"], ["validate", "--report", "r.json"],
      ["check", "--report-root", "/w"], ["check", "--require-execution"], ["stamp"], ["stamp", "--help"],
      ["stamp", "r.json", "--probe", "no spaces"], ["stamp", "r.json", "--probe", "a", "--probe", "b"], ["stamp", "--frobnicate"],
      ["doctor", "x"], ["apply", "a", "b"], ["record"],
    ];
    expect(Object.fromEntries(calls.map((args) => [args.join(" "), cli(dir, ...args)]))).toMatchSnapshot();
  }, SLOW);

  it("[INV-28] [INV-29] [INV-36] stamp and check --report on the minimal example: correct run, planted run", () => {
    const r = repository(CASE_1);
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport("passed", "passed"));
    const stampOk = cli(r.dir, "stamp", ok);
    const planted = r.commit({ "src/price.ts": PRICE.violation }, "probe");
    const bad = r.report("planted.json", vitestReport(FAILED.price, FAILED.cart));
    const stampBad = cli(r.dir, "stamp", bad, "--probe", PROBE);
    const unmarked = r.report("unmarked.json", vitestReport(FAILED.price, FAILED.cart));
    const stampUnmarked = cli(r.dir, "stamp", unmarked);
    r.tree(correct);
    const commits = { correct, planted };
    const check = (...args: string[]) => outputs(r, cli(r.dir, "check", ...args), commits);
    expect({
      stamp: [stampOk, stampBad, stampUnmarked].map((o) => outputs(r, o, commits)),
      check: check(),
      checkJson: check("--json"),
      ok: check("--report", ok, ...REPORT_ROOT),
      okRequired: check("--report", ok, ...REPORT_ROOT, "--require-execution"),
      okStrict: check("--report", ok, ...REPORT_ROOT, "--require-provenance"),
      okJson: check("--report", ok, ...REPORT_ROOT, "--json"),
      planted: check("--report", bad, ...REPORT_ROOT, "--require-execution"),
      plantedStrict: check("--report", bad, ...REPORT_ROOT, "--require-provenance"),
      plantedJson: check("--report", bad, ...REPORT_ROOT, "--json"),
      unmarked: check("--report", unmarked, ...REPORT_ROOT),
      both: check("--report", ok, "--report", bad, ...REPORT_ROOT, "--json"),
    }).toMatchSnapshot();
  }, SLOW);

  it("[INV-08] [INV-39] check on the minimal example with an invalid probe file and record file beside the registry: one warning, nothing else changes", () => {
    // Phase 1b: check read neither file. Phase 1c (probe states): an invalid probe file gives one `probe-file-invalid`
    // warning and no state; the exit code and every other line stay as recorded with neither file present.
    const r = repository({ ...CASE_1, "test/cart.test.ts": CART_TESTS.weak });
    const ok = r.report("ok.json", vitestReport("passed", "passed"));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    const runs = () => [[], ["--json"], ["--report", ok, ...REPORT_ROOT], ["--report", ok, ...REPORT_ROOT, "--json", "--require-provenance"]]
      .map((args) => outputs(r, cli(r.dir, "check", ...args)));
    const before = runs();
    expect(before).toMatchSnapshot();
    // Not committed, so HEAD and every compared identity stay the same.
    put(r.dir, {
      "invariants.probes.yaml": "version: 0\nprobes: [not, valid\n",
      "invariants.probes.record.json": "{ not json",
    });
    const after = runs();
    const warning = "⚠ invariants.probes.yaml: not understood, no probe states shown: YAML: Flow sequence in block collection must be sufficiently indented and end with a ] at line 3, column 1\n";
    const expected = before.map((run, index) => {
      if (index % 2 === 0) return { ...run, stderr: run.stderr + warning };
      const doc = JSON.parse(run.stdout) as { warnings: unknown[] };
      const { warnings, ...rest } = doc;
      return {
        ...run,
        stdout: `${JSON.stringify({
          ...rest,
          probes: {
            file: "invariants.probes.yaml", recordFile: "invariants.probes.record.json",
            // D45 B added the two confirmed counts to the summary; nothing else in the document changed.
            summary: {
              confirmed: 0, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 0, staleEntries: 0,
              confirmedAssertionCompared: 0, confirmedFailureNotCompared: 0,
            }, tests: [],
          },
          warnings: [...warnings, { code: "probe-file-invalid", path: "invariants.probes.yaml", message: warning.slice(2, -1) }],
        }, null, 2)}\n`,
      };
    });
    expect(after).toEqual(expected);
  }, SLOW);
});
