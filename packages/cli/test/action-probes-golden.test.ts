import { describe, expect, it } from "vitest";
import { cliOutputs, fixtureOutputs, minimalExample } from "./action-render-fixture.js";
import { cli, PRICE_TESTS, SLOW, vitestReport } from "./probe-fixture.js";

// Characterization for .ai/specs/2026-12-18-recorded-violation-probe.md, phase 2 (step 12: the Action's *Probes*
// line). Recorded with the Action's renderer as it was before it read `probes`: its summary, log and exit code for
// `check --json` documents WITHOUT a `probes` object, from every Action fixture and from the built CLI on the spec's
// minimal example (no `invariants.probes.yaml`). The Probes line must keep every one of these outputs byte for byte.
// Never update this file or its snapshot for the probe work.

describe("characterization before the Action's Probes line (phase 2): documents without probes", () => {
  it("[INV-10] every Action fixture, with and without a base and with every input combination", () => {
    const out = fixtureOutputs();
    expect(Object.keys(out).length).toBeGreaterThan(20);
    expect(out).toMatchSnapshot();
  });

  it("[INV-10] the built CLI's check --json on the minimal example, every mode, rendered by the Action", () => {
    const { r, reports, commits } = minimalExample();
    const before = cliOutputs(r, reports, commits);
    // Case 3's tree on top: a test edited since the base (a contract change is still none; a different tree).
    r.commit({ "test/price.test.ts": PRICE_TESTS.weak }, "case 3");
    const ok3 = r.report("ok3.json", vitestReport("passed", "passed"));
    expect(cli(r.dir, "stamp", ok3).status).toBe(0);
    const after = cliOutputs(r, { ok: ok3 }, commits);
    expect({ before, after }).toMatchSnapshot();
  }, SLOW);
});
