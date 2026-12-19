import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkFile, isJsTestPath, isPythonTestCandidate } from "../src/check.js";
import {
  caseProblems, classify, compareDeviations, loadCases, loadRunnerData, runnerTests, summarize, summaryText,
  type CaseFile, type Result, type ScannedLink, type Scanner,
} from "./scanner-corpus/harness.js";

// The scanner comparison set of D47 point 3: every case in test/scanner-corpus/ run through the current scanner and
// classified against what the runner collects. A known deviation is recorded in the case's case.yaml with its issue
// number; a recorded deviation that disappears, or an unrecorded one that appears, fails this file. No case is
// skipped. See test/scanner-corpus/README.md.

const corpus = fileURLToPath(new URL("./scanner-corpus/", import.meta.url));
const repoRoot = join(corpus, "..", "..", "..", "..");
const note = join(repoRoot, ".ai", "specs", "research", "2026-12-19-scanner-comparison-set.md");
const schema = JSON.parse(readFileSync(new URL("../../../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;

/**
 * The current scanner, as plain `check` runs it: the case's files in a throwaway work tree with a registry
 * declaring every rule id the files mention, then `checkFile`. Only marker links exist (the registry lists no tests).
 */
const currentScanner: Scanner = async (files: readonly CaseFile[]): Promise<ScannedLink[]> => {
  const root = mkdtempSync(join(tmpdir(), "invariantly-corpus-"));
  try {
    for (const f of files) {
      mkdirSync(dirname(join(root, f.path)), { recursive: true });
      writeFileSync(join(root, f.path), f.source);
    }
    const ids = [...new Set(files.flatMap((f) => f.source.match(/INV-\d{2,}/g) ?? []))].sort();
    const rules = ids.map((id) => `  - id: ${id}\n    statement: Corpus rule ${id}.\n    source: corpus\n    rationale: Corpus.\n`).join("");
    writeFileSync(join(root, "invariants.yaml"), `version: 0\nrules:\n${rules}`);
    const result = await checkFile(join(root, "invariants.yaml"), schema);
    return result.links.map((l) => ({
      file: l.file,
      name: l.ref === undefined ? null : l.ref.slice(l.file.length + 2),
      rule: l.id,
      runs: l.active,
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const cases = loadCases(corpus);

async function run(scanner: Scanner): Promise<Map<string, Result[]>> {
  const results = new Map<string, Result[]>();
  for (const c of cases) results.set(c.id, classify(c, await scanner(c.files)));
  return results;
}

describe("scanner comparison set (D47 point 3)", () => {
  it("holds the cases the brief names and stores every source so that plain check and vitest never read it", () => {
    expect(cases.length).toBeGreaterThanOrEqual(16);
    for (const issue of [225, 228, 229, 230, 232, 237]) expect(cases.some((c) => c.issues.includes(issue)), `#${issue}`).toBe(true);
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
    for (const path of walk(corpus)) {
      const rel = relative(repoRoot, path).split("\\").join("/");
      expect(isJsTestPath(rel), rel).toBe(false);
      expect(isPythonTestCandidate(rel), rel).toBe(false);
      expect(/\.(test|spec)\.[cm]?[jt]sx?$/.test(rel), rel).toBe(false);
    }
  });

  for (const c of cases) {
    it(`case ${c.id}: the case file is complete and agrees with the runner's own list`, () => {
      expect(caseProblems(c)).toEqual([]);
      if (c.runner !== "vitest") return;
      const runner = runnerTests(loadRunnerData(corpus, c.id));
      const stated = c.expected.map((t) => ({ file: t.file, name: t.name, runs: t.runs }));
      const uncertainNames = new Set(c.uncertain.flatMap((u) => u.names.map((n) => `${u.file}::${n}`)));
      const sort = <T extends { file: string; name: string }>(xs: T[]): T[] =>
        [...xs].sort((a, b) => `${a.file}::${a.name}`.localeCompare(`${b.file}::${b.name}`));
      expect(sort(stated), "every expected test must be in vitest's list with the same run state")
        .toEqual(sort(runner.filter((t) => !uncertainNames.has(`${t.file}::${t.name}`))));
    });

    it(`case ${c.id}: the current scanner shows exactly the recorded deviations`, async () => {
      const results = classify(c, await currentScanner(c.files));
      const messages = compareDeviations(c, results);
      expect(messages, messages.join("\n")).toEqual([]);
    });
  }

  it("prints the summary, and the research note holds the same numbers", async () => {
    const results = await run(currentScanner);
    const text = summaryText(summarize(cases, results), cases.length);
    process.stdout.write(`\nScanner comparison set, current scanner:\n${text}\n\n`);
    expect(readFileSync(note, "utf8"), `update ${relative(repoRoot, note)} with the summary printed above`).toContain(text);
  });
});
