import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { render } from "../../../action/run.mjs";
import { ACTION_FIXTURES, BASE, fixtureOutputs, VERSION, type Rendered } from "./action-render-fixture.js";

// The Action's *Probes* line (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 2, step 12), rendered from the
// `probes` object of `check --json`. Advisory: it never changes the Action's result. Without `probes` the output is
// the characterized one (action-probes-golden.test.ts).

const fixtureDir = fileURLToPath(new URL("./fixtures/action/", import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(fixtureDir, name), "utf8")) as Record<string, any>;
const PRICE = "test/price.test.ts::[INV-01] discount never goes below zero";
const CART = "test/cart.test.ts::[INV-01] cart total stays non-negative";

const test = (t: string, state: string, reason: string, extra: object = {}) =>
  ({ probe: "INV-01-no-clamp", rule: "INV-01", test: t, state, reason, changed: [], violationCommit: "e".repeat(40), ...extra });
const probes = (tests: object[], summary: object = {}) => ({
  file: "invariants.probes.yaml", recordFile: "invariants.probes.record.json",
  summary: { confirmed: 0, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 1, staleEntries: 0, ...summary }, tests,
});
const NEEDS = {
  code: "probe-needs-reconfirmation", path: "test/price.test.ts",
  message: `INV-01: ${PRICE} needs re-confirmation for probe INV-01-no-clamp: test/price.test.ts changed since it detected the planted violation at eeeeeee (this says nothing about the product code)`,
};
const NOT = {
  code: "probe-not-detected", path: "test/cart.test.ts",
  message: `INV-01: ${CART} not confirmed for probe INV-01-no-clamp: it did not detect the planted violation at eeeeeee`,
};

const draw = (doc: object, exit = 0, base: string | undefined = BASE, flags: object = {}): Rendered =>
  render({ stdout: JSON.stringify(doc), stderr: "", exit, base, version: VERSION, ...flags });
const probeLines = (text: string) => text.split("\n").filter((line) => line.startsWith("Probes:"));

describe("the Action's Probes line", () => {
  it("[INV-10] [INV-39] shows the CLI's counts in the summary and the log, before the contract change, and lists the probe warnings with the others", () => {
    const doc = fixture("pass-no-change.json");
    doc.probes = probes([test(CART, "not confirmed", "not detected by probe INV-01-no-clamp"), test(PRICE, "needs re-confirmation", "changed", { changed: ["test/price.test.ts"] })]);
    doc.warnings = [NEEDS, NOT];
    const r = draw(doc);
    const LINE = "Probes: 0 of 2 linked tests confirmed by a planted violation; 1 needs re-confirmation; 1 not confirmed (1 of 3 rules probed).";
    expect(r.exit).toBe(0);
    expect(r.summary).toContain(`3 rule(s) in \`invariants.yaml\`\n\n${LINE}\n\nNo contract change since \`${BASE}\`.\n`);
    expect(r.log.split("\n").slice(0, 3)).toEqual([
      "✅ every rule has an active test (3 rule(s) in invariants.yaml)", LINE, `No contract change since ${BASE}.`,
    ]);
    expect(r.summary).toContain("<details><summary>Warnings (2)</summary>");
    expect(r.summary).toContain("- `probe-needs-reconfirmation` `test/price.test.ts` INV-01: test/price.test.ts::\\[INV-01\\] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp:");
    expect(r.log).toContain(`  ⚠ probe-not-detected  test/cart.test.ts  ${NOT.message}`);
  });

  it("[INV-10] [INV-39] follows the Execution section when reports were given, and the same counts with every input", () => {
    const doc = fixture("reports-not-executed.json");
    doc.probes = probes([test(CART, "confirmed", "assertion compared"), test(PRICE, "confirmed", "failure not compared")]);
    for (const flags of [{}, { reports: true }]) {
      const r = draw(doc, doc.ok ? 0 : 1, BASE, flags);
      expect(probeLines(r.summary)).toEqual([`Probes: 2 of 2 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed (1 of ${doc.ruleCount} rules probed).`]);
      expect(probeLines(r.log)).toEqual(probeLines(r.summary));
      expect(r.summary.indexOf("Probes:")).toBeLessThan(r.summary.indexOf("No contract change"));
      expect(r.summary.indexOf("Probes:")).toBeGreaterThan(flags.reports ? r.summary.indexOf("Provenance") : 0);
    }
  });

  it("[INV-10] [INV-39] never changes the result: every fixture and input combination with probes renders as without, plus the line", () => {
    const states = ["confirmed", "needs re-confirmation", "not confirmed", "a future state"];
    const without = fixtureOutputs();
    const withProbes = fixtureOutputs((doc) => {
      doc.probes = probes(states.map((state, i) => test(`t${i}`, state, "a future reason")));
    });
    expect(Object.keys(withProbes)).toEqual(Object.keys(without));
    for (const [label, r] of Object.entries(withProbes)) {
      const o = without[label]!;
      expect(r.exit, label).toBe(o.exit);
      // A document the Action cannot render is still refused for its own reason, with no Probes line.
      if (o.summary.includes("unexpected CLI output")) {
        expect(r, label).toEqual(o);
        continue;
      }
      const [line] = probeLines(r.summary);
      expect(line, label).toBe("Probes: 1 of 4 linked tests confirmed by a planted violation; 1 needs re-confirmation; 1 not confirmed; 1 a future state (1 of 3 rules probed).".replace("of 3", `of ${JSON.parse(readFileSync(join(fixtureDir, label.split(",")[0]!), "utf8")).ruleCount}`));
      expect(r.summary.replace(`\n\n${line}`, ""), label).toBe(o.summary);
      expect(r.log.split("\n").filter((l) => !l.startsWith("Probes:")).join("\n"), label).toBe(o.log);
    }
    expect(ACTION_FIXTURES.length).toBeGreaterThan(5);
  });

  it("[INV-10] renders a document of an older CLI (no probes) with no Probes line", () => {
    for (const name of ACTION_FIXTURES) {
      const doc = fixture(name);
      expect(doc).not.toHaveProperty("probes");
      const r = draw(doc, doc.ok ? 0 : 1);
      expect(r.summary + r.log, name).not.toContain("Probes");
    }
  });

  it("[INV-10] [INV-39] renders unknown states and reasons (open sets) without error, and an empty tests list", () => {
    const doc = fixture("fail-untested.json");
    doc.probes = probes([test(PRICE, "brand-new", "a reason no CLI gives yet"), test(CART, "brand-new", "another"), test("x::y", "not confirmed", "never probed")], { rulesProbed: 2 });
    const r = draw(doc, 1);
    expect(r.exit).toBe(1);
    expect(probeLines(r.summary)).toEqual(["Probes: 0 of 3 linked tests confirmed by a planted violation; 0 need re-confirmation; 1 not confirmed; 2 brand-new (2 of 3 rules probed)."]);
    doc.probes = probes([]);
    expect(probeLines(draw(doc, 1).summary)).toEqual(["Probes: 0 of 0 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed (1 of 3 rules probed)."]);
  });

  it("[INV-10] makes every value taken from the document inert: Markdown and HTML escaped in the summary, one line in the log", () => {
    const doc = fixture("pass-no-change.json");
    const state = "`x`\n## <b>head</b> | *y* [l](u)\u202e\u0007";
    doc.probes = probes([test(PRICE, state, "r")]);
    const r = draw(doc);
    const [md] = probeLines(r.summary);
    expect(md).toBe("Probes: 0 of 1 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed; 1 \\`x\\` \\#\\# &lt;b&gt;head&lt;/b&gt; \\| \\*y\\* \\[l\\](u) (1 of 3 rules probed).");
    expect(r.summary).not.toContain("\n## <b>");
    const [log] = probeLines(r.log);
    expect(log).toBe("Probes: 0 of 1 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed; 1 `x` ## <b>head</b> | *y* [l](u) (1 of 3 rules probed).");
    // A state named like an inherited property is counted as itself.
    doc.probes = probes([test(PRICE, "constructor", "r"), test(CART, "__proto__", "r")]);
    expect(probeLines(draw(doc).log)).toEqual(["Probes: 0 of 2 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed; 1 constructor; 1 __proto__ (1 of 3 rules probed)."]);
  });

  it("[INV-10] [INV-39] shows no Probes line when the probe file is not understood (as the CLI), only its warning", () => {
    const doc = fixture("pass-no-change.json");
    const warning = { code: "probe-file-invalid", path: "invariants.probes.yaml", message: "invariants.probes.yaml: not understood, no probe states shown: YAML: x" };
    doc.probes = probes([], { rulesProbed: 0 });
    doc.warnings = [warning];
    const r = draw(doc);
    expect(r.exit).toBe(0);
    expect(r.summary + r.log).not.toContain("Probes:");
    expect(r.summary).toContain("- `probe-file-invalid` `invariants.probes.yaml` invariants.probes.yaml: not understood, no probe states shown: YAML: x");
    expect(r.log).toContain(`  ⚠ probe-file-invalid  invariants.probes.yaml  ${warning.message}`);
  });

  it("[INV-10] [INV-39] shows the two confirmed counts from probes.summary (D45), and a 0.0.21 document without them as before", () => {
    const tests = [test(CART, "confirmed", "assertion compared"), test(PRICE, "confirmed", "failure not compared"), test("x::y", "not confirmed", "never probed")];
    for (const [file, exit] of [["pass-no-change.json", 0], ["fail-untested.json", 1]] as const) {
      const doc = fixture(file);
      doc.probes = probes(tests, { confirmed: 2, notConfirmed: 1, confirmedAssertionCompared: 1, confirmedFailureNotCompared: 1 });
      const r = draw(doc, exit);
      expect(r.exit).toBe(exit);
      const LINE = "Probes: 2 of 3 linked tests confirmed by a planted violation (1 assertion compared, 1 failure not compared); 0 need re-confirmation; 1 not confirmed (1 of 3 rules probed).";
      expect(probeLines(r.summary)).toEqual([LINE]);
      expect(probeLines(r.log)).toEqual([LINE]);
      // The same document as 0.0.21 writes it (no split fields): the line without the counts, the same result.
      doc.probes = probes(tests, { confirmed: 2, notConfirmed: 1 });
      const old = draw(doc, exit);
      expect(old.exit).toBe(exit);
      expect(probeLines(old.summary)).toEqual([LINE.replace(" (1 assertion compared, 1 failure not compared)", "")]);
      expect(old.summary.replace(probeLines(old.summary)[0]!, LINE)).toBe(r.summary);
    }
  });

  it("[INV-10] [INV-39] lists at most five state names outside the three known states, then and N more", () => {
    const doc = fixture("pass-no-change.json");
    const names = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
    doc.probes = probes([...names.map((state, i) => test(`t${i}`, state, "r")), test("t9", "s1", "r"), test("t10", "confirmed", "assertion compared")]);
    const r = draw(doc);
    expect(r.exit).toBe(0);
    expect(probeLines(r.log)).toEqual([
      "Probes: 1 of 9 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed; 2 s1; 1 s2; 1 s3; 1 s4; 1 s5; and 2 more (1 of 3 rules probed).",
    ]);
    // Exactly five: no "and N more".
    doc.probes = probes(names.slice(0, 5).map((state, i) => test(`t${i}`, state, "r")));
    expect(probeLines(draw(doc).log)[0]).toBe("Probes: 0 of 5 linked tests confirmed by a planted violation; 0 need re-confirmation; 0 not confirmed; 1 s1; 1 s2; 1 s3; 1 s4; 1 s5 (1 of 3 rules probed).");
  });

  const malformed: [string, unknown][] = [
    ["only one confirmed count", { tests: [], summary: { rulesProbed: 1, confirmedAssertionCompared: 0 } }],
    ["a confirmed count that is a string", { tests: [], summary: { rulesProbed: 1, confirmedAssertionCompared: "1", confirmedFailureNotCompared: 0 } }],
    ["null", null], ["an array", []], ["a string", "probes"], ["no tests", { summary: { rulesProbed: 1 } }],
    ["tests an object", { tests: {}, summary: { rulesProbed: 1 } }], ["a test without a state", { tests: [{ test: "a" }], summary: { rulesProbed: 1 } }],
    ["a state that is a number", { tests: [{ state: 1 }], summary: { rulesProbed: 1 } }], ["a null test", { tests: [null], summary: { rulesProbed: 1 } }],
    ["no summary", { tests: [] }], ["rulesProbed negative", { tests: [], summary: { rulesProbed: -1 } }],
    ["rulesProbed a string", { tests: [], summary: { rulesProbed: "1" } }],
  ];
  it.each(malformed)("[INV-10] [INV-39] keeps the result for a malformed probes object (%s): one line, never 'unexpected CLI output'", (_name, value) => {
    for (const [file, exit] of [["pass-no-change.json", 0], ["fail-untested.json", 1]] as const) {
      const doc = fixture(file);
      const before = draw(doc, exit);
      doc.probes = value;
      const r = draw(doc, exit);
      expect(r.exit).toBe(exit);
      expect(r.summary).not.toContain("unexpected CLI output");
      const LINE = "Probes: not shown; the probes object in the CLI output is malformed.";
      expect(probeLines(r.summary)).toEqual([LINE]);
      expect(probeLines(r.log)).toEqual([LINE]);
      expect(r.summary.replace(`\n\n${LINE}`, "")).toBe(before.summary);
    }
  });
});
