import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const preload = fileURLToPath(new URL("./fixtures/report-growth-preload.mjs", import.meta.url));
const reader = new URL("../dist/report.js", import.meta.url).href;
const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let root: string;
let report: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "invariantly-report-growth-"));
  report = join(root, "report.json");
  writeFileSync(report, '{"testResults":[]}');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function runNode(...args: string[]) {
  const run = spawnSync(process.execPath, ["--import", preload, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, INVARIANTLY_GROWING_REPORT: report },
    timeout: 5_000,
  });
  expect(run.error).toBeUndefined();
  return run;
}

it("[INV-23] rejects report growth during reading with a typed size-limit error", () => {
  const run = runNode("--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { readReport, ReportError } from ${JSON.stringify(reader)};
    const path = process.argv[1];
    await assert.rejects(readReport(path), (error) => {
      assert.ok(error instanceof ReportError);
      assert.equal(error.path, path);
      assert.equal(error.message, path + ": report exceeds 64 MiB");
      return true;
    });
  `, report);
  expect(run.status, run.stderr).toBe(0);
});

it("[INV-23] exits 2 when a report grows during reading in the built CLI", () => {
  writeFileSync(join(root, "invariants.yaml"), `version: 0
rules:
  - id: INV-01
    statement: An order is paid before shipment.
    source: Example
    rationale: Prevents unpaid shipments.
`);
  writeFileSync(join(root, "order.test.js"), 'it("[INV-01] covers payment", () => {});');
  const run = runNode(bin, "check", "--json", "--report", report);

  expect(run.status, run.stderr).toBe(2);
  expect(run.stderr).toContain(`${report}: report exceeds 64 MiB`);
  expect(run.stdout).toBe("");
});
