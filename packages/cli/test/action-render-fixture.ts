import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { render } from "../../../action/run.mjs";
import { CASE_1, cli, FAILED, PRICE, PROBE, REPORT_ROOT, repository, vitestReport, type Repository } from "./probe-fixture.js";

// Shared by the Action's probe tests (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 2): `check --json`
// documents rendered by the Action's renderer, from the Action's fixtures and from the built CLI on the spec's
// minimal example (probe-fixture.ts; every temporary directory is removed after each test).

const fixtureDir = fileURLToPath(new URL("./fixtures/action/", import.meta.url));
export const BASE = "1111111111111111111111111111111111111111";
export const VERSION = "0.0.0-golden";

export interface Flags { reports?: boolean; requireProvenance?: boolean; requireExecution?: boolean }
export type Rendered = { summary: string; log: string; exit: number };

/** The renderer's output for a document, its exit code taken from `ok` as the CLI gives it. */
export function show(stdout: string, base: string | undefined, flags: Flags = {}): Rendered {
  const exit = (JSON.parse(stdout) as { ok: boolean }).ok ? 0 : 1;
  return render({ stdout, stderr: "", exit, base, version: VERSION, ...flags });
}

export const FLAGS: Record<string, Flags> = {
  "no reports": {},
  reports: { reports: true },
  "require-execution": { reports: true, requireExecution: true },
  "require-provenance": { reports: true, requireProvenance: true },
  "both required": { reports: true, requireExecution: true, requireProvenance: true },
};

export const ACTION_FIXTURES = readdirSync(fixtureDir).filter((name) => name.endsWith(".json") && name !== "render-golden.json").sort();

/** Every Action fixture, with and without a base, and the reports fixture with every input combination. */
export function fixtureOutputs(change: (doc: Record<string, unknown>) => void = () => {}): Record<string, Rendered> {
  const out: Record<string, Rendered> = {};
  for (const name of ACTION_FIXTURES) {
    const doc = JSON.parse(readFileSync(join(fixtureDir, name), "utf8")) as Record<string, unknown>;
    change(doc);
    const stdout = JSON.stringify(doc);
    const withReports = "reports" in doc;
    for (const [label, flags] of Object.entries(withReports ? FLAGS : { "no reports": {} })) {
      out[`${name}, base, ${label}`] = show(stdout, BASE, flags);
      out[`${name}, no base, ${label}`] = show(stdout, undefined, flags);
    }
  }
  return out;
}

/**
 * The built CLI's `check --json` on the minimal example in every mode the Action starts it in, rendered with the
 * matching inputs. `change` edits each document before it is rendered (the identity for the characterization).
 */
export function cliOutputs(r: Repository, reports: Record<string, string>, commits: Record<string, string>,
  change: (doc: Record<string, unknown>) => void = () => {}): Record<string, Rendered> {
  const out: Record<string, Rendered> = {};
  const run = (label: string, args: string[], flags: Flags, base: string | undefined) => {
    const output = cli(r.dir, "check", "--json", ...(base ? ["--base", base] : []), ...args);
    if (output.status !== 0 && output.status !== 1) {
      out[label] = { summary: r.clean(output.stderr, commits), log: "", exit: output.status ?? -1 };
      return;
    }
    const doc = JSON.parse(output.stdout) as Record<string, unknown>;
    change(doc);
    const rendered = render({ stdout: JSON.stringify(doc), stderr: output.stderr, exit: output.status, base, version: VERSION, ...flags }) as Rendered;
    out[label] = { summary: r.clean(rendered.summary, commits), log: r.clean(rendered.log, commits), exit: rendered.exit };
  };
  for (const base of [undefined, "base"]) {
    const at = base ? "base" : "no base";
    run(`plain, ${at}`, [], {}, base);
    for (const [name, path] of Object.entries(reports)) {
      const args = ["--report", path, ...REPORT_ROOT];
      run(`${name}, advisory, ${at}`, args, { reports: true }, base);
      run(`${name}, require-execution, ${at}`, [...args, "--require-execution"], { reports: true, requireExecution: true }, base);
      run(`${name}, require-provenance, ${at}`, [...args, "--require-provenance"], { reports: true, requireProvenance: true }, base);
    }
  }
  return out;
}

/** The minimal example on case 1's tree with a correct, a failing and a planted report, all stamped; HEAD is case 1. */
export function minimalExample(): { r: Repository; reports: Record<string, string>; commits: Record<string, string> } {
  const r = repository(CASE_1);
  r.git("branch", "base");
  const correct = r.git("rev-parse", "HEAD");
  const ok = r.report("ok.json", vitestReport("passed", "passed"));
  expect(cli(r.dir, "stamp", ok).status).toBe(0);
  const failing = r.report("failing.json", vitestReport(FAILED.price, "passed"));
  expect(cli(r.dir, "stamp", failing).status).toBe(0);
  const planted = r.commit({ "src/price.ts": PRICE.violation }, "probe (planted)");
  const bad = r.report("planted.json", vitestReport(FAILED.price, FAILED.cart));
  expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
  r.tree(correct);
  return { r, reports: { ok, failing, planted: bad }, commits: { correct, planted } };
}

