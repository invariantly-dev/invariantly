// The scanner comparison set of D47 point 3 (.ai/specs/product-brief.md, *Decisions*). See README.md beside this
// file. The harness knows nothing about any scanner: it takes one as a parameter, a function from a case's files
// to the links it finds, and compares those links with what a runner collects from the same files.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "yaml";

/** One source file of a case, at the path it has in the case's work tree (`/` separators). */
export interface CaseFile {
  path: string;
  source: string;
}

/** One link a scanner reports: a rule id tied to a test. */
export interface ScannedLink {
  /** The test file, relative to the case's work tree. */
  file: string;
  /**
   * The test's full name as the scanner names it (vitest: suite titles and the test title joined by ` > `; pytest:
   * the node id after `<file>::`), or `null` when the scanner links the rule without naming a test.
   */
  name: string | null;
  rule: string;
  /** Whether the scanner reads the test as one that runs (not skipped, todo or deselected). */
  runs: boolean;
}

/** A scanner under comparison: every link it finds in the files of one case. */
export type Scanner = (files: readonly CaseFile[]) => Promise<ScannedLink[]>;

/** The result classes. A known deviation is a false, lost or ambiguous result recorded in the case file. */
export type LinkClass = "correct" | "false" | "lost" | "ambiguous" | "uncertain";
export const CLASSES: readonly LinkClass[] = ["correct", "false", "lost", "ambiguous", "uncertain"];

export interface ExpectedTest {
  file: string;
  /** The full name as the runner reports it (see `ScannedLink.name`). */
  name: string;
  rules: string[];
  /** Whether the runner runs it: false for skipped, todo and deselected tests. */
  runs: boolean;
}

export interface UncertainLink {
  file: string;
  rule: string;
  /** The names a scanner may give this link; a scanner link with this rule and one of them counts as uncertain. */
  names: string[];
  reason: string;
}

export interface Deviation {
  class: Exclude<LinkClass, "correct" | "uncertain">;
  file: string;
  name: string | null;
  rule: string;
  issue?: number;
  note?: string;
}

export interface Case {
  id: string;
  summary: string;
  issues: number[];
  /** `vitest` when runner-vitest.json holds vitest's own list; otherwise `not collected`. */
  runner: "vitest" | "not collected";
  runnerNote?: string;
  files: CaseFile[];
  expected: ExpectedTest[];
  uncertain: UncertainLink[];
  deviations: Deviation[];
}

export interface Result {
  class: LinkClass;
  file: string;
  name: string | null;
  rule: string;
  detail: string;
}

export interface RunnerData {
  producedBy: string;
  runner: string;
  files: { file: string; status: string; message?: string }[];
  tests: { file: string; name: string; status: string }[];
}

/** Reads every case directory below `dir`. Sources are stored as `files/<path>.txt` (see README.md). */
export function loadCases(dir: string): Case[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .map((id) => {
      const root = join(dir, id);
      const raw = parse(readFileSync(join(root, "case.yaml"), "utf8")) as Omit<Case, "id" | "files">;
      const stored = join(root, "files");
      const walk = (at: string): string[] => readdirSync(at).sort().flatMap((name) => {
        const path = join(at, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
      const files = walk(stored).map((path) => {
        const rel = relative(stored, path).split("\\").join("/");
        if (!rel.endsWith(".txt")) throw new Error(`${id}: stored file ${rel} must end in .txt`);
        return { path: rel.slice(0, -4), source: readFileSync(path, "utf8") };
      });
      return {
        id,
        summary: raw.summary,
        issues: raw.issues ?? [],
        runner: raw.runner,
        runnerNote: raw.runnerNote,
        files,
        expected: (raw.expected ?? []).map((t) => ({ ...t, rules: t.rules ?? [] })),
        uncertain: raw.uncertain ?? [],
        deviations: (raw.deviations ?? []).map((d) => ({ ...d, name: d.name ?? null })),
      };
    });
}

/** vitest's own data for a case, when collected. */
export function loadRunnerData(dir: string, id: string): RunnerData {
  return JSON.parse(readFileSync(join(dir, id, "runner-vitest.json"), "utf8")) as RunnerData;
}

/** The tests a runner list holds, as the case file must state them. Skipped and todo tests do not run. */
export function runnerTests(data: RunnerData): { file: string; name: string; runs: boolean }[] {
  return data.tests.map((t) => ({ file: t.file, name: t.name, runs: t.status === "passed" || t.status === "failed" }));
}

// A title placeholder of a parametrised vitest title (`%s`, `%i`, `$a`, `${…}`), read as "any text" when a scanner
// name stands for a family of tests. A pytest name `f` stands for its parametrised instances `f[…]`.
const PLACEHOLDER = /%[sdifjo#%]|\$\{[^}]*\}|\$[A-Za-z_][\w.]*/g;

function family(name: string): RegExp | undefined {
  const parts = name.split(PLACEHOLDER);
  if (parts.length === 1) return new RegExp(`^${escape(name)}\\[.+\\]$`);
  return new RegExp(`^${parts.map(escape).join(".+")}$`);
}
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const key = (file: string, name: string | null, rule: string): string => JSON.stringify([file, name, rule]);

/**
 * Classifies a scanner's links against a case. Units are (file, test name, rule) triples.
 *
 * - A scanner link whose name is a runner test's name, or a family name matching runner tests, is judged against
 *   each such test: `correct` when the test carries the rule and both agree whether it runs; `false` when the
 *   test does not carry the rule, or the scanner says it runs and the runner does not; `lost` when the runner
 *   runs it and the scanner says it does not.
 * - A scanner link matching an uncertain entry is absorbed by it; each uncertain entry counts once as `uncertain`.
 * - A scanner link naming no test (`name: null`) makes `ambiguous` every not-yet-matched expected triple of its
 *   file and rule; with none left, it is `false`.
 * - A scanner link matching no runner test is `false`. An expected triple no scanner link reached is `lost` when the
 *   runner runs the test, and `correct` when it does not (no link and an inactive link both claim no protection).
 */
export function classify(c: Case, links: readonly ScannedLink[]): Result[] {
  const expected = new Map<string, { test: ExpectedTest; rule: string }>();
  for (const test of c.expected) for (const rule of test.rules) expected.set(key(test.file, test.name, rule), { test, rule });
  const results = new Map<string, Result>();
  const put = (r: Result): void => {
    const k = key(r.file, r.name, r.rule);
    if (results.get(k)?.class === "correct") return;
    results.set(k, r);
  };
  const unnamed: ScannedLink[] = [];
  for (const link of links) {
    if (c.uncertain.some((u) => u.file === link.file && u.rule === link.rule && link.name !== null && u.names.includes(link.name))) continue;
    if (link.name === null) {
      unnamed.push(link);
      continue;
    }
    let targets = c.expected.filter((t) => t.file === link.file && t.name === link.name);
    if (!targets.length) {
      const pattern = family(link.name);
      targets = pattern ? c.expected.filter((t) => t.file === link.file && pattern.test(t.name)) : [];
    }
    if (!targets.length) {
      put({ class: "false", file: link.file, name: link.name, rule: link.rule, detail: "no such test in the runner's list" });
      continue;
    }
    for (const t of targets) {
      const base = { file: t.file, name: t.name, rule: link.rule };
      if (!t.rules.includes(link.rule)) put({ ...base, class: "false", detail: `the test does not carry ${link.rule}` });
      else if (link.runs === t.runs) put({ ...base, class: "correct", detail: link.name === t.name ? "" : `through ${link.name}` });
      else if (link.runs) put({ ...base, class: "false", detail: "read as running; the runner does not run it" });
      else put({ ...base, class: "lost", detail: "read as not running; the runner runs it" });
    }
  }
  for (const link of unnamed) {
    const open = [...expected.values()].filter(({ test, rule }) =>
      test.file === link.file && rule === link.rule && !results.has(key(test.file, test.name, rule)));
    if (!open.length) put({ class: "false", file: link.file, name: null, rule: link.rule, detail: "an unnamed link with no test left to stand for" });
    for (const { test, rule } of open) put({ class: "ambiguous", file: test.file, name: test.name, rule, detail: "linked without a test name" });
  }
  for (const [k, { test, rule }] of expected) {
    if (results.has(k)) continue;
    // No link to a test that does not run claims no protection, as an inactive link would not: the answers agree.
    if (!test.runs) results.set(k, { class: "correct", file: test.file, name: test.name, rule, detail: "not linked; the runner does not run it" });
    else results.set(k, { class: "lost", file: test.file, name: test.name, rule, detail: "no scanner link" });
  }
  for (const u of c.uncertain) results.set(key(u.file, `?${u.names[0]}`, u.rule), { class: "uncertain", file: u.file, name: u.names[0]!, rule: u.rule, detail: u.reason });
  return [...results.values()].sort((a, b) => key(a.file, a.name, a.rule).localeCompare(key(b.file, b.name, b.rule)));
}

/** The results that are neither correct nor uncertain, as the case file must record them. */
export function deviationsOf(results: readonly Result[]): Omit<Deviation, "issue" | "note">[] {
  return results
    .filter((r) => r.class !== "correct" && r.class !== "uncertain")
    .map((r) => ({ class: r.class as Deviation["class"], file: r.file, name: r.name, rule: r.rule }));
}

const describeDeviation = (d: Omit<Deviation, "issue" | "note">): string =>
  `${d.class} link ${d.rule} → ${d.file}::${d.name ?? "(unnamed)"}`;

/**
 * Compares the observed deviations with the recorded ones. Returns one message per difference: a recorded
 * deviation the scanner no longer shows (remove the entry), or an observed one nobody recorded (file an issue).
 */
export function compareDeviations(c: Case, results: readonly Result[]): string[] {
  const observed = deviationsOf(results);
  const same = (a: Omit<Deviation, "issue" | "note">, b: Omit<Deviation, "issue" | "note">): boolean =>
    a.class === b.class && a.file === b.file && a.name === b.name && a.rule === b.rule;
  const messages: string[] = [];
  for (const d of c.deviations) {
    if (!observed.some((o) => same(o, d))) {
      messages.push(`${c.id}: recorded deviation${d.issue ? ` #${d.issue}` : ""} no longer occurs (${describeDeviation(d)}): ` +
        `the scanner now matches the expected result; remove the entry from ${c.id}/case.yaml`);
    }
  }
  for (const o of observed) {
    if (!c.deviations.some((d) => same(o, d))) {
      const detail = results.find((r) => r.file === o.file && r.name === o.name && r.rule === o.rule)?.detail;
      messages.push(`${c.id}: new deviation not recorded (${describeDeviation(o)}${detail ? `: ${detail}` : ""}): ` +
        "under D47 it becomes an issue, not a patch; record it in case.yaml with the issue number");
    }
  }
  return messages;
}

/** Checks a case file's own shape; returns one message per problem. */
export function caseProblems(c: Case): string[] {
  const p: string[] = [];
  if (!c.summary) p.push(`${c.id}: no summary`);
  if (!c.files.length) p.push(`${c.id}: no source files`);
  if (c.runner !== "vitest" && c.runner !== "not collected") p.push(`${c.id}: runner must be "vitest" or "not collected"`);
  if (c.runner === "not collected" && !c.runnerNote) p.push(`${c.id}: say why the runner data is not collected (runnerNote)`);
  const paths = new Set(c.files.map((f) => f.path));
  for (const t of c.expected) if (!paths.has(t.file)) p.push(`${c.id}: expected test in unknown file ${t.file}`);
  for (const u of c.uncertain) {
    if (!u.reason || !/\.$/.test(u.reason.trim())) p.push(`${c.id}: uncertain ${u.rule} needs a one-sentence reason`);
    if (!u.names?.length) p.push(`${c.id}: uncertain ${u.rule} needs at least one name`);
  }
  for (const d of c.deviations) {
    if (!["false", "lost", "ambiguous"].includes(d.class as string)) p.push(`${c.id}: deviation class must be the string "false", "lost" or "ambiguous" (quote it in YAML)`);
    if ((d.class === "false" || d.class === "lost") && !d.issue) p.push(`${c.id}: ${describeDeviation(d)} needs its issue number`);
    if (d.class === "ambiguous" && !d.issue && !d.note) p.push(`${c.id}: ${describeDeviation(d)} needs an issue number or a note`);
  }
  return p;
}

export interface Summary {
  counts: Record<LinkClass, number>;
  deviations: { case: string; deviation: Deviation }[];
}

export function summarize(cases: readonly Case[], results: ReadonlyMap<string, readonly Result[]>): Summary {
  const counts = Object.fromEntries(CLASSES.map((k) => [k, 0])) as Record<LinkClass, number>;
  for (const rs of results.values()) for (const r of rs) counts[r.class]++;
  return { counts, deviations: cases.flatMap((c) => c.deviations.map((deviation) => ({ case: c.id, deviation }))) };
}

/** The summary as the research note holds it: numbers and issue numbers only. */
export function summaryText(s: Summary, cases: number): string {
  const lines = [
    `Cases: ${cases}`,
    ...CLASSES.map((k) => `${k === "ambiguous" || k === "uncertain" ? k : `${k} links`}: ${s.counts[k]}`),
    `Known deviations: ${s.deviations.length}`,
    ...s.deviations.map(({ case: id, deviation: d }) =>
      `- ${d.issue ? `#${d.issue}` : "no issue (documented limit)"} ${id}: ${d.class} ${d.rule} ${d.file}::${d.name ?? "(unnamed)"}`),
  ];
  return lines.join("\n");
}
