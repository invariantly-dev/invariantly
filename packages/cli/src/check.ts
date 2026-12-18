import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import {
  DIRECTORY_SINCE, shownDirectory, withinDirectory,
  type ExpectedIdentity, type ReportEntry, type ReportStatus, type RunIdentity, type RunnerReport, type Sidecar,
} from "./report.js";
import { validateText, type Problem } from "./validate.js";
import {
  criteriaChanges, entryKey, fingerprintChanges, fingerprintFiles, linkedTests, PROBE_FILE, readProbeFile, readRecordFile, RECORD_FILE,
  statementHash, workTreeFileState, workTreeOf, type FileState, type RecordEntry,
} from "./probe-read.js";

// `invariantly check` links tests to rules by the `[INV-NN]` marker in vitest test
// names, by `@pytest.mark.invariant("INV-NN")` in pytest files, and by the test
// identifiers (`<file>::<name>`) listed in a rule's optional `tests` field.
// It only reads files: it never writes, never imports or runs the code it scans,
// and makes no network call (INV-05, INV-06).

/** A test linked to a rule by a marker or by a registry link (or, in `unknownMarkers`, a marker naming no rule). */
export interface TestLink {
  id: string;
  /** Path relative to the registry's directory, with `/` separators. */
  file: string;
  line: number;
  /** The pytest node path, or the vitest test's own title. */
  test: string;
  /** `false` when the test or an enclosing suite is skipped or todo (or the pytest test is deselected by `-m`). */
  active: boolean;
  /** How the test is linked: a marker in the test file, or an entry of the rule's `tests` list. Set on `links[]`. */
  via?: "marker" | "registry";
  /** The test's identifier, `<file>::<name>`; absent for a vitest test whose title (or a suite's) is not a string literal. */
  ref?: string;
  execution?: TestExecution;
}

/** A registry link that resolves to no test, or to more than one. Changes `ok` and the exit code. */
export interface LinkProblem {
  /** `link-not-found` or `link-ambiguous`; an open enum. */
  code: string;
  /** The rule whose `tests` entry it is. */
  id: string;
  /** Location of the entry in the registry, e.g. "/rules/2/tests/0". */
  path: string;
  /** The identifier as written in the registry. */
  test: string;
}

export interface UntestedRule {
  id: string;
  /** Location of the rule in the registry, e.g. "/rules/3". */
  path: string;
  /** How many skipped or todo tests carry this rule's marker or are linked to it in the registry. */
  skipped: number;
}

export interface CheckResult {
  file: string;
  ok: boolean;
  ruleCount: number;
  /** Registry problems, exactly as `validate` reports them. */
  problems: Problem[];
  testFileCount: number;
  untested: UntestedRule[];
  unknownMarkers: TestLink[];
  links: TestLink[];
  /** Registry links that name no test (`link-not-found`) or several (`link-ambiguous`), in registry order. */
  linkProblems: LinkProblem[];
  /** Diagnostics that do not change the result, in the order they were found. */
  warnings: Warning[];
  /** Human output only, not in `--json`: why a link was not found, by `linkProblems[].path` (e.g. "names a suite, not a test"). */
  linkNotes: Map<string, string>;
  reports?: ReportSummary[];
  notExecuted?: RuleLocation[];
  ruleFacts?: RuleFact[];
  /**
   * With `--report`: rules with an active linked test and none executed in the supplied reports (`executed:
   * "unknown"`), in registry order, with why. They fail the check only with `--require-execution`.
   */
  notCovered?: NotCoveredRule[];
  /** With `--report`: whether `--require-execution` was given. */
  executionRequired?: boolean;
  /** With `--report` and provenance input: the identity the sidecars were compared with. */
  provenance?: ExpectedProvenance;
}

/**
 * Why a linked rule has no execution evidence in the supplied reports. An open enum: `no-report-for-family` (an
 * active linked test belongs to a family, `javascript` or `python`, of which no supplied report has a matched
 * entry) and `unmatchable` (an active linked test in a reported family that no report entry can be matched to).
 */
export type NotCoveredReason = "no-report-for-family" | "unmatchable";
export interface NotCoveredRule { id: string; path: string; reasons: NotCoveredReason[] }

type TestExecution = "passed" | "failed" | "skipped" | "absent" | "out-of-scope" | "unmatchable";
interface RuleLocation { id: string; path: string }
interface RuleFact extends RuleLocation {
  linked: boolean;
  executed: "yes" | "no" | "unknown" | null;
}

/**
 * A diagnostic that does not change `ok` or the exit code.
 * `code` is an open enum: `pytest-config-invalid`, `pytest-option-ignored`, `lexical-fault`,
 * `skipif-runtime-condition`, `link-outside-test-set`, `rules-not-approved`, and with `--report` the `report-*` codes, today; consumers must ignore codes they do not know.
 */
export interface Warning {
  code: string;
  message: string;
  /** File the warning concerns, relative to the registry's directory, with `/` separators. */
  path: string;
  /** One-based line, present only for a known source location. */
  line?: number;
}

/** A `describe`/`it`/`test` call found in a test file. */
export interface FoundTest {
  kind: "suite" | "test";
  name: string;
  line: number;
  active: boolean;
  /** Markers in this call's own name. */
  ownMarkers: string[];
  /** Own markers plus those of enclosing suites. */
  markers: string[];
  /**
   * Titles of the enclosing suites and of this call, outermost first, when each is a plain `'…'` or `"…"`
   * string literal with no escape other than `\\`, `\'` and `\"` (vitest only); undefined otherwise, and such a
   * test cannot be named by a registry link.
   */
  titles?: string[];
  /** Whether the runner may expand this title or one of its enclosing suite titles. */
  parameterized?: true;
  /** Whether this call itself is `.each` / `.for`, so its title is a template the runner expands. */
  each?: true;
  /**
   * The enclosing suites and this call, outermost first: each one's literal title (as in `titles`; absent when
   * it is not a plain string literal) and whether `.each` / `.for` created it. What report entries are matched
   * against when a level is a template or unknown. A level's title is absent too when the string literal is not
   * the whole argument (`it("adds " + n)`): the runner's title is then unknown.
   */
  levels: TitleLevel[];
  /**
   * The call may run under suites the scan does not see: it sits in a function or block that is not the body of a
   * `describe` / `it` callback (a shared helper, a loop), so its reported title chain may have extra outer levels.
   */
  floating?: true;
  /**
   * Called through a fixed runner name (`test`, `it`, …) that the file, which imports from the runner, does not
   * import: an ordinary identifier under rule A (`test.ref.slice(0)` on a local `test`), not a runner call. Such a
   * call never competes for report entries.
   */
  outsideRunner?: true;
}

/** Modifiers of vitest's (and jest's) `test` / `describe` API. */
const TEST_API = new Set([
  "skip", "only", "todo", "each", "for", "concurrent", "sequential", "fails", "failing", "skipIf", "runIf",
  "extend", "scoped", "shuffle", "override",
]);
/**
 * Members of `TEST_API` that may take type arguments before their call (issue #198): those called with a table or a
 * title. Not `extend`, `scoped`, `override` (fixtures), `skipIf` or `runIf` (a condition).
 */
const TYPED_TEST_API = new Set([
  "skip", "only", "todo", "each", "for", "concurrent", "sequential", "fails", "failing", "shuffle",
]);

const INVOKE = new Set(["call", "apply", "bind"]);
/** Node's built-in modules imported without `node:` (a helper there registers no test). */
const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "crypto", "events", "fs", "module", "os", "path", "perf_hooks", "process",
  "readline", "stream", "string_decoder", "timers", "tty", "url", "util", "worker_threads", "zlib",
]);
/** Modules a test file imports the runner's API from. */
const RUNNER_MODULES = new Set(["vitest", "@jest/globals"]);


/** One level of a test's title chain. */
export interface TitleLevel {
  title?: string;
  /**
   * For a title that is a whole template literal with no escape (issue #182): its literal text between the `${…}`
   * substitutions, as written. `title` is then unset; each substitution may render any text.
   */
  template?: string[];
  each?: true;
}

const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage"]);
/** Path segments that exclude Python files only (JS discovery is unchanged). */
const PY_SKIP_DIRS = new Set(["venv", "site-packages"]);
const MARKER = /\[(INV-[0-9]{2,})\]/g;

export interface CheckOptions {
  /** Receives diagnostics that do not change the result: lexical faults, configuration problems, `skipif` coverage. */
  warn?: (message: string) => void;
  /** `requireExecution` (`--require-execution`): a linked rule without execution evidence fails the check. */
  runnerReports?: { reports: RunnerReport[]; roots: string[]; provenance?: ProvenanceInput; requireExecution?: boolean };
}

/**
 * Validates the registry, then links every test file under the registry's directory to its rules.
 * Throws only when the registry, a directory or a test file cannot be read (the CLI turns that into exit 2).
 */
export async function checkFile(file: string, schema: object, options: CheckOptions = {}): Promise<CheckResult> {
  return (await checkRegistryText(await readFile(file, "utf8"), file, schema, options)).result;
}

/**
 * What `invariantly link` (#108) verifies agent-proposed links against: the same index registry links
 * resolve against, and the walk's own exclusion predicate as a pure function of a path string.
 */
export interface TestScan {
  index: TestIndex;
  /** Whether a relative path lies in the scanned test set; never touches the file system. */
  inTestSet(rel: string): boolean;
  /** Scanned files with a lexical fault: they supply no coverage. */
  faulted: ReadonlySet<string>;
  /**
   * With `runnerReports`: which test each unambiguously matched report entry belongs to, and the tests that some
   * entry matched ambiguously. For `probe record` (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b);
   * never part of `check`'s output.
   */
  evidence?: { entryTests: ReadonlyMap<ReportEntry, IndexedTest>; ambiguous: ReadonlySet<IndexedTest> };
}

/**
 * `checkFile` on registry text already read from `file`: validates it, scans the tests under `file`'s
 * directory and links them to the rules. `scan` is present only for a valid registry. Read-only.
 */
export async function checkRegistryText(
  text: string,
  file: string,
  schema: object,
  options: CheckOptions = {},
): Promise<{ result: CheckResult; scan?: TestScan }> {
  // Strict mode refuses before anything else is checked: a refused input yields no result at all (exit 2).
  const strict = options.runnerReports?.provenance;
  if (strict?.required) {
    const refusals = provenanceRefusals(options.runnerReports!.reports.map((report) => report.path), strict);
    if (refusals.length) throw new ProvenanceRefusedError(refusals);
  }
  const warnings: Warning[] = [];
  const warn = (warning: Warning): void => {
    warnings.push(warning);
    options.warn?.(warning.message);
  };
  const registry = validateText(text, schema, file);
  // Reports of a planted violation: their entries are dropped before matching (never evidence, never `report-empty`).
  const planted = plantedReports(options.runnerReports?.provenance);
  const empty = { testFileCount: 0, untested: [], unknownMarkers: [], links: [], linkProblems: [], warnings, linkNotes: new Map<string, string>() };
  if (!registry.ok) {
    const reports = options.runnerReports?.reports.map((report, at) => {
      if (!report.entries.length && !planted.has(at)) warn({ code: "report-empty", message: `${report.path}: report has no entries`, path: report.path });
      return { path: report.path, format: report.format, entries: report.entries.length, families: [], matched: 0, ambiguous: 0 };
    });
    const provenance = reports && options.runnerReports?.provenance ? compareProvenance(reports, options.runnerReports.provenance, warn) : undefined;
    const executionRequired = options.runnerReports?.requireExecution === true;
    return { result: { ...registry, ...empty, ...(reports ? { reports, notExecuted: [], ruleFacts: [], notCovered: [], executionRequired, ...provenance } : {}) } };
  }

  const rules = (parse(text) as { rules: { id: string; tests?: string[]; status?: string }[] }).rules;
  const ids = new Set(rules.map((r) => r.id));
  const root = dirname(file);
  const found = await findTestFiles(root);

  let pytest: PytestConfig | undefined;
  try {
    pytest = await readPytestConfig(root, found.rootFiles);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    warn({ code: "pytest-config-invalid", message: `${error.message}; Python tests supply no coverage`, path: error.file });
  }
  if (pytest && pytest.ignored.length > 0) {
    warn({
      code: "pytest-option-ignored",
      message: `${pytest.file}: ${pytest.ignored.join(", ")} not evaluated; Python coverage may include tests pytest does not select`,
      path: pytest.file!,
    });
  }
  const pyFiles = pytest ? selectPythonFiles(found, pytest) : [];

  // Every test and suite the scan found, active or not, by identifier: what registry links resolve against.
  const index = new TestIndex();
  // Scanned files with a lexical fault: they supply no coverage, to markers and registry links alike.
  const faulted = new Set<string>();
  // `skipif` tests already warned about, so a test linked both ways is reported once.
  const conditionalWarned = new Set<string>();
  const warnConditional = (rel: string, t: { line: number; name: string }): void => {
    const key = `${rel}\0${t.line}\0${t.name}`;
    if (conditionalWarned.has(key)) return;
    conditionalWarned.add(key);
    warn({
      code: "skipif-runtime-condition",
      message: `${rel}:${t.line}: ${t.name}: coverage depends on a runtime condition (skipif)`,
      path: rel,
      line: t.line,
    });
  };

  const links: TestLink[] = [];
  const unknownMarkers: TestLink[] = [];
  for (const rel of found.js) {
    const scan = scanTests(await readFile(join(root, rel), "utf8"), scanOptionsFor(rel));
    for (const t of scan.tests) {
      for (const id of t.ownMarkers) {
        if (!ids.has(id)) unknownMarkers.push({ id, file: rel, line: t.line, test: t.name, active: t.active });
      }
    }
    // As for pytest: a file the scanner cannot tokenize supplies no coverage, only its unknown markers.
    if (scan.fault) {
      const { line, column, message } = scan.fault;
      warn({ code: "lexical-fault", message: `${rel}:${line}:${column}: ${message}; this file supplies no coverage`, path: rel, line });
      faulted.add(rel);
      continue;
    }
    indexJsTests(index, rel, scan.tests, scan);
    for (const t of scan.tests) {
      const ref = jsTestRef(rel, t);
      if (t.kind !== "test") continue;
      for (const id of t.markers) links.push({ id, file: rel, line: t.line, test: t.name, active: t.active, via: "marker", ...(ref !== undefined ? { ref } : {}) });
    }
  }
  for (const rel of pyFiles) {
    const scan = scanPytest(await readFile(join(root, rel), "utf8"));
    for (const site of scan.sites) {
      for (const id of site.ids) {
        if (!ids.has(id)) unknownMarkers.push({ id, file: rel, line: site.line, test: site.name, active: site.active });
      }
    }
    if (scan.fault) {
      const { line, column, message } = scan.fault;
      warn({ code: "lexical-fault", message: `${rel}:${line}:${column}: ${message}; this file supplies no coverage`, path: rel, line });
      faulted.add(rel);
      continue;
    }
    indexPytestTests(index, rel, scan.tests, pytest!.deselect);
    for (const t of scan.tests) {
      const deselected = t.marks.some((mark) => pytest!.deselect.includes(mark));
      const ref = `${rel}::${t.name}`;
      if (t.kind !== "test" || t.markers.length === 0) continue;
      if (deselected) continue;
      if (t.conditional) warnConditional(rel, t);
      for (const id of t.markers) links.push({ id, file: rel, line: t.line, test: t.name, active: t.active, via: "marker", ref });
    }
  }
  unknownMarkers.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));

  // Registry links resolve against the identifiers built above; no file is opened for them.
  const inTestSet = (rel: string): boolean =>
    isJsTestPath(rel) ||
    (pytest !== undefined && isPythonTestCandidate(rel) && selectPythonFiles({ py: [rel], seen: found.seen }, pytest).length > 0);
  const registryLinks: TestLink[] = [];
  const linkProblems: LinkProblem[] = [];
  const linkNotes = new Map<string, string>();
  rules.forEach((rule, r) => {
    (rule.tests ?? []).forEach((written, j) => {
      const path = `/rules/${r}/tests/${j}`;
      const resolution = index.resolve(written);
      if (resolution.kind === "ambiguous") {
        linkProblems.push({ code: "link-ambiguous", id: rule.id, path, test: written });
        linkNotes.set(path, `matches ${resolution.count} tests`);
      } else if (resolution.kind === "resolved") {
        const t = resolution.test;
        registryLinks.push({ id: rule.id, file: t.file, line: t.line, test: t.test, active: t.active, via: "registry", ref: t.ref });
        if (t.conditional) warnConditional(t.file, { line: t.line, name: t.test });
      } else {
        const rel = linkFile(written);
        if (resolution.kind === "none" && faulted.has(rel)) {
          // The lexical-fault warning already says this file supplies no coverage.
        } else if (resolution.kind === "none" && !inTestSet(rel)) {
          warn({
            code: "link-outside-test-set",
            message: `${rule.id}: linked test ${written} is not in the test set (not a test file, or excluded by discovery or the pytest configuration); it supplies no coverage`,
            path: rel,
          });
        } else {
          linkProblems.push({ code: "link-not-found", id: rule.id, path, test: written });
          if (resolution.kind === "suite") linkNotes.set(path, "names a suite, not a test");
        }
      }
    });
  });

  const untested: UntestedRule[] = [];
  rules.forEach((rule, index) => {
    const mine = links.filter((l) => l.id === rule.id);
    const linked = registryLinks.filter((l) => l.id === rule.id);
    if (mine.some((l) => l.active) || linked.some((l) => l.active)) return;
    // A test linked both ways, or by two registry entries, counts once.
    const key = (l: TestLink) => `${l.file}\0${l.line}\0${l.test}`;
    const seen = new Set(mine.map(key));
    let skipped = mine.length;
    for (const l of linked) {
      if (seen.has(key(l))) continue;
      seen.add(key(l));
      skipped += 1;
    }
    untested.push({ id: rule.id, path: `/rules/${index}`, skipped });
  });

  const knownLinks = [...links.filter((l) => ids.has(l.id)), ...registryLinks];
  const evidence = options.runnerReports
    ? matchRunnerReports(options.runnerReports.reports, root, options.runnerReports.roots, index, found.js, pyFiles, warn, planted)
    : undefined;
  const reportFacts = evidence ? applyRunnerEvidence(evidence, rules, index, knownLinks, warn) : undefined;
  // `--require-execution` only reads the facts above: a linked rule none of whose tests ran in a supplied report.
  const executionRequired = options.runnerReports?.requireExecution === true;
  // After every evidence warning: provenance never changes evidence, `ok` or the exit code (phase 2, advisory).
  const provenance = reportFacts && options.runnerReports?.provenance
    ? compareProvenance(reportFacts.reports, options.runnerReports.provenance, warn)
    : undefined;
  // Not passed to `options.warn`: in human mode the CLI prints it as an `ℹ` line on stdout, not a `⚠` warning.
  const unapproved = notApproved(rules, file);
  if (unapproved) warnings.push(unapproved);
  return {
    result: {
      ...registry,
      ok: untested.length === 0 && unknownMarkers.length === 0 && linkProblems.length === 0 && !reportFacts?.notExecuted.length
        && !(executionRequired && reportFacts?.notCovered.length),
      testFileCount: found.js.length + pyFiles.length,
      untested,
      unknownMarkers,
      links: knownLinks,
      linkProblems,
      warnings,
      linkNotes,
      ...reportFacts,
      ...(reportFacts ? { executionRequired } : {}),
      ...provenance,
    },
    scan: { index, inTestSet, faulted, ...(evidence ? { evidence: { entryTests: evidence.entryTests, ambiguous: evidence.ambiguous } } : {}) },
  };
}

// ---------------------------------------------------------------------------------------------
// Probe states (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1c; owner decision D44, Q5, Q6)
// ---------------------------------------------------------------------------------------------

/** One state per probe and active linked test of its rule. `state` and `reason` are open sets. */
export interface ProbeTestState {
  probe: string;
  rule: string;
  /** The linked test's identifier, `<file>::<name>`, as `check` prints it. */
  test: string;
  /** `confirmed`, `needs re-confirmation` or `not confirmed`; an open set. */
  state: string;
  /**
   * An open set: `assertion compared` or `failure not compared` (confirmed); `changed` or `recorded before criteria
   * were kept` (needs re-confirmation);
   * `never probed` or `not detected by probe <id>`, with `; no longer detects planted violation <id> (detected it at
   * <commit>)` when it replaced a detected entry (not confirmed).
   */
  reason: string;
  /** For `needs re-confirmation`: the fingerprinted files that differ now, by path from the registry's directory. */
  changed: string[];
  /**
   * For `needs re-confirmation` (owner decision D45): what of the entry's criteria differs now, `statement` (the rule's
   * statement) and/or `expect` (the probe's `expect` for this test), in that order; empty otherwise and for an entry
   * recorded before criteria were kept.
   */
  criteriaChanged: string[];
  /** The planted commit of the record entry; null without one. */
  violationCommit: string | null;
}

/** The top-level `probes` object of `check --json`, present only when the probe file exists beside the registry. */
export interface ProbeStates {
  file: string;
  recordFile: string;
  /**
   * `confirmedAssertionCompared` and `confirmedFailureNotCompared` (owner decision D45) split `confirmed`: recorded with
   * the failure message compared with `expect`, and without; they always add up to `confirmed`.
   */
  summary: {
    confirmed: number; needsReconfirmation: number; notConfirmed: number; rulesProbed: number; staleEntries: number;
    confirmedAssertionCompared: number; confirmedFailureNotCompared: number;
  };
  tests: ProbeTestState[];
}

/**
 * The probe states of a checked registry, from the probe file and the record file beside it and the bytes of the
 * fingerprinted files in the work tree, and the criteria now (D45: the rule's statement in the registry, the probe's
 * `expect` for the test). Undefined when `invariants.probes.yaml` does not exist (nothing is shown and
 * nothing else is opened) or the registry is invalid. Advisory only: it never changes `result` or the exit code.
 *
 * It opens the probe file (at most 64 KiB), the record file (at most 1 MiB) and each fingerprinted file (a linked test
 * file or a `depends` file, at most 64 MiB), none of them through a symbolic link, and a fingerprinted file only inside
 * the work tree, whose root it finds by looking up `.git` with `lstat` only. It never opens a probe's `patch`, reads no
 * report, writes nothing, starts no process and opens no network connection. The reader, the set of linked tests and
 * the fingerprint are probe-read.ts's own, shared with `probe record`.
 */
export async function probeStates(
  text: string,
  result: CheckResult,
  probeSchema: () => object,
): Promise<{ probes: ProbeStates; warnings: Warning[]; summary?: string } | undefined> {
  if (result.problems.length) return undefined;
  const directory = dirname(result.file);
  const probePath = join(directory, PROBE_FILE);
  const recordPath = join(directory, RECORD_FILE);
  const rules = (parse(text) as { rules: { id: string; statement: string }[] }).rules;
  const ruleIds = new Set(rules.map((rule) => rule.id));
  const statements = new Map(rules.map((rule) => [rule.id, statementHash(rule.statement)]));
  const probeRead = await readProbeFile(probePath, probeSchema, ruleIds);
  if (probeRead.kind === "absent") return undefined;
  const warnings: Warning[] = [];
  const probes: ProbeStates = {
    file: probePath,
    recordFile: recordPath,
    summary: {
      confirmed: 0, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 0, staleEntries: 0,
      confirmedAssertionCompared: 0, confirmedFailureNotCompared: 0,
    },
    tests: [],
  };
  if (probeRead.kind !== "probes") {
    const problems = probeRead.kind === "unreadable" ? probeRead.problem
      : probeRead.problems.map((p) => (p.path ? `${p.path} ${p.message}` : p.message)).join("; ");
    warnings.push({ code: "probe-file-invalid", path: PROBE_FILE, message: `${probePath}: not understood, no probe states shown: ${problems}` });
    return { probes, warnings };
  }

  const recordRead = await readRecordFile(recordPath);
  let entries: RecordEntry[] = [];
  if (recordRead.kind === "record") entries = recordRead.record.entries;
  else if (recordRead.kind !== "absent") {
    warnings.push({
      code: "probe-record-invalid", path: RECORD_FILE,
      message: `${recordPath}: ${recordRead.problem}; every linked test is shown as not confirmed: never probed`,
    });
  }
  const byKey = new Map(entries.map((entry) => [entryKey(entry.probe, entry.test), entry]));
  const used = new Set<string>();

  // Fingerprinted files are read once each, from the work tree, never outside it.
  const { root, prefix } = await workTreeOf(directory);
  const states = new Map<string, Promise<FileState>>();
  const stateOf = (path: string): Promise<FileState> => {
    let found = states.get(path);
    if (!found) states.set(path, found = workTreeFileState(root, prefix, path));
    return found;
  };

  const short = (commit: string) => commit.slice(0, 7);
  const registryName = basename(result.file);
  for (const p of probeRead.file.probes) {
    const expected = new Map(Object.entries(p.expect ?? {}).map(([test, value]) => [test.normalize("NFC"), value]));
    for (const linked of linkedTests(result.links, p.rule)) {
      const key = entryKey(p.id, linked.name);
      const entry = byKey.get(key);
      const base = { probe: p.id, rule: p.rule, test: linked.name };
      if (!entry) {
        probes.tests.push({ ...base, state: "not confirmed", reason: "never probed", changed: [], criteriaChanged: [], violationCommit: null });
        continue;
      }
      used.add(key);
      const now = new Map<string, FileState>();
      for (const path of fingerprintFiles(linked.link.file, p.depends ?? [])) now.set(path, await stateOf(path));
      const changed = fingerprintChanges(entry.fingerprint, now);
      // D45 C: the criteria the entry was recorded under, against the registry and the probe file now.
      const criteria = criteriaChanges(entry.criteria, {
        statement: statements.get(p.rule)!, expect: expected.get(linked.name.normalize("NFC")) ?? null,
      });
      const at = short(entry.violation.commit);
      if (changed.length || criteria === undefined || criteria.length) {
        const causes = [
          ...changed.map((c) => (c.why ? `${c.path} (${c.why})` : c.path)),
          ...(criteria ?? []).map((c) => (c === "statement" ? "the rule's statement" : "expect for this test")),
        ];
        const since = entry.outcome === "detected"
          ? `changed since it detected the planted violation at ${at}`
          : `changed since it did not detect the planted violation at ${at}`;
        const clauses = [
          ...(causes.length ? [`${causes.join(", ")} ${since}`] : []),
          ...(criteria === undefined ? ["its entry was recorded before criteria were kept (the rule's statement and expect); record the probe again"] : []),
        ];
        probes.tests.push({
          ...base, state: "needs re-confirmation", reason: criteria === undefined ? "recorded before criteria were kept" : "changed",
          changed: changed.map((c) => c.path), criteriaChanged: criteria ?? [], violationCommit: entry.violation.commit,
        });
        warnings.push({
          code: "probe-needs-reconfirmation",
          path: changed[0]?.path ?? (criteria === undefined ? RECORD_FILE : criteria[0] === "statement" ? registryName : PROBE_FILE),
          message: `${p.rule}: ${linked.name} needs re-confirmation for probe ${p.id}: ${clauses.join("; ")} (this says nothing about the product code)`,
        });
      } else if (entry.outcome === "detected") {
        probes.tests.push({ ...base, state: "confirmed", reason: entry.assertion === "compared" ? "assertion compared" : "failure not compared", changed: [], criteriaChanged: [], violationCommit: entry.violation.commit });
      } else {
        const before = entry.previous?.outcome === "detected"
          ? `; no longer detects planted violation ${p.id} (detected it at ${short(entry.previous.violationCommit)})` : "";
        probes.tests.push({ ...base, state: "not confirmed", reason: `not detected by probe ${p.id}${before}`, changed: [], criteriaChanged: [], violationCommit: entry.violation.commit });
        warnings.push({
          code: "probe-not-detected", path: linked.link.file,
          message: `${p.rule}: ${linked.name} not confirmed for probe ${p.id}: it did not detect the planted violation at ${at}${before}`,
        });
      }
    }
  }
  const tally = (state: string) => probes.tests.filter((t) => t.state === state).length;
  probes.summary = {
    confirmed: tally("confirmed"),
    needsReconfirmation: tally("needs re-confirmation"),
    notConfirmed: tally("not confirmed"),
    rulesProbed: new Set(probeRead.file.probes.map((p) => p.rule)).size,
    staleEntries: entries.filter((entry) => !used.has(entryKey(entry.probe, entry.test))).length,
    confirmedAssertionCompared: probes.tests.filter((t) => t.state === "confirmed" && t.reason === "assertion compared").length,
    confirmedFailureNotCompared: probes.tests.filter((t) => t.state === "confirmed" && t.reason !== "assertion compared").length,
  };
  const s = probes.summary;
  const total = probes.tests.length;
  const count = probeRead.file.probes.length;
  const summary = `Probes: ${s.confirmed} of ${total} linked tests confirmed by a planted violation `
    + `(${s.confirmedAssertionCompared} assertion compared, ${s.confirmedFailureNotCompared} failure not compared); `
    + `${s.needsReconfirmation} ${s.needsReconfirmation === 1 ? "needs" : "need"} re-confirmation; ${s.notConfirmed} not confirmed `
    + `(${count} ${count === 1 ? "probe" : "probes"}, ${s.rulesProbed} of ${result.ruleCount} rules probed)`;
  return { probes, warnings, summary };
}


/** A test or suite the scan found, under its identifier. */
/** The code of the warning that counts the rules not yet `approved`; it never changes `ok`. */
export const RULES_NOT_APPROVED = "rules-not-approved";

/**
 * The `rules-not-approved` warning, or nothing when every rule is `approved`. A rule without
 * `status` counts as `proposed`, the format's default. `path` is the registry, relative to its own directory.
 */
function notApproved(rules: readonly { status?: string }[], file: string): Warning | undefined {
  const proposed = rules.filter((r) => (r.status ?? "proposed") === "proposed").length;
  const toConfirm = rules.filter((r) => r.status === "to-confirm").length;
  if (proposed + toConfirm === 0) return undefined;
  return {
    code: RULES_NOT_APPROVED,
    message: `${proposed + toConfirm} of ${rules.length} rules are not approved yet (proposed ${proposed}, to-confirm ${toConfirm})`,
    path: basename(file),
  };
}

export interface IndexedTest {
  kind: "suite" | "test";
  file: string;
  line: number;
  /** As in `TestLink.test`. */
  test: string;
  /** For pytest, also `false` when the test is deselected by `-m`. */
  active: boolean;
  ref: string;
  /** An otherwise active pytest test carrying `skipif`. */
  conditional: boolean;
  parameterized?: true;
  deselected?: true;
}

/** What a registry link resolves to: one test, several tests, a suite only, or nothing. */
export type LinkResolution =
  | { kind: "resolved"; test: IndexedTest }
  | { kind: "ambiguous"; count: number }
  | { kind: "suite" }
  | { kind: "none" };

/** Identifiers of scanned tests and suites, compared after Unicode NFC; nothing else is normalized. */
export class TestIndex {
  private readonly byRef = new Map<string, IndexedTest[]>();
  /** Per file, the vitest tests whose title the runner may expand or the scan cannot read (phase 4, Q10). */
  private readonly patterns = new Map<string, PatternTest[]>();
  /** Files where the runner's API escapes direct calls (rules A and B): no template there takes an entry. */
  private readonly blocked = new Set<string>();
  /** Files that import a module other than the runner and Node's built-ins (rule C). */
  private readonly external = new Set<string>();
  /** Of those, the files where code of such a module may register tests (rule C, issue #203). */
  private readonly registering = new Set<string>();

  /** Records what `runnerUse` found for `file`. */
  markRunnerUse(file: string, use: RunnerUse): void {
    if (use.blocked) this.blocked.add(file.normalize("NFC"));
    if (use.external) this.external.add(file.normalize("NFC"));
    if (use.registering) this.registering.add(file.normalize("NFC"));
  }

  /**
   * Records, for `matchTemplate`, a vitest test created by (or inside) `.each` / `.for`, one with a title the scan
   * cannot read, one that may run under suites the scan does not see (`floating`). `test`
   * is set for an indexed test; only a parameterised, non-floating one with every title known can be attributed.
   */
  addPattern(file: string, levels: readonly TitleLevel[], test?: IndexedTest, floating = false, line = test?.line ?? 0): void {
    const key = file.normalize("NFC");
    let list = this.patterns.get(key);
    if (!list) this.patterns.set(key, list = []);
    list.push({ ...compilePatternTest(levels, test, floating), line });
  }

  /**
   * Every recorded test of `file` that could have produced a report entry with this title chain, read generously:
   * a placeholder may be empty, any `%x` or `$…` may be one, an unreadable title matches anything, a floating test
   * may have outer levels. Read both after NFC (as identifiers are compared) and as written: vitest does not
   * normalize, so a case value such as a combining accent may merge with the template's text only after NFC.
   */
  private fitting(file: string, title: string, segments?: readonly string[]): PatternTest[] {
    const list = this.patterns.get(file.normalize("NFC")) ?? [];
    const text = title.normalize("NFC");
    const rawParts = segments ?? title.split(TITLE_SEPARATOR);
    const parts = rawParts.map((part) => part.normalize("NFC"));
    const fit = (p: PatternTest, levels: TitlePattern[], joined: TitlePattern, words: readonly string[], whole: string): boolean => segments
      ? matchesLevels(p.floating ? words.slice(Math.max(0, words.length - levels.length)) : words, levels, 0)
      : matchesPattern(whole, joined, 0) || (p.floating === true && matchesPattern(whole, floatingPattern(joined), 0));
    return list.filter((p) => fit(p, p.liberal, p.joined, parts, text) || fit(p, p.rawLiberal, p.rawJoined, rawParts, title));
  }

  /**
   * The declarations other than the literal test `literal` that could also have produced a report entry whose title
   * equals its own (external review of 0.0.9): an `.each` / `.for` template, a test with an unreadable title, a
   * floating test. Checked in a file blocked by rules A or B too. When any is returned, the entry is ambiguous.
   */
  literalCompetitors(literal: IndexedTest, title: string, segments?: readonly string[]): { test?: IndexedTest; line: number }[] {
    return this.fitting(literal.file, title, segments)
      .filter((p) => p.test !== literal)
      .map((p) => ({ ...(p.test ? { test: p.test } : {}), line: p.line }));
  }

  /**
   * The one scanned `.each` / `.for` test a report entry of `file` can be attributed to, by its title chain
   * (`segments` when the report gives the titles separately, else the ` > `-joined `title`). `ambiguous` lists
   * the tests whose template fits when more than one scanned test could have produced the entry, including a
   * test whose title the scan cannot read; then nothing is attributed. Literal titles are matched before this.
   * `open` is set when a test another module registers could also have produced the entry (see `surplusGroups`).
   */
  matchTemplate(file: string, title: string, segments?: readonly string[]): { test?: IndexedTest; ambiguous: IndexedTest[]; open?: true } {
    if (this.blocked.has(file.normalize("NFC"))) return { ambiguous: [] };
    const list = this.patterns.get(file.normalize("NFC")) ?? [];
    const parts = (segments ?? title.split(TITLE_SEPARATOR)).map((part) => part.normalize("NFC"));
    const candidates = list.filter((p) => p.strict !== undefined && matchesLevels(parts, p.strict, 1));
    if (!candidates.length) return { ambiguous: [] };
    // Every scanned test that could have produced the entry, read generously.
    const fits = this.fitting(file, title, segments);
    if (candidates.length === 1 && fits.length === 1 && fits[0] === candidates[0]) {
      // A test another module registers is invisible. A template with literal text can take its entry only when it
      // fits, as an identical literal title can (a documented limit); one without literal text fits every title. One
      // with literal text at another level only (issue #203) takes it unless imported code may register tests here.
      const { test, literalFree, noLiteral } = candidates[0]!;
      const open = literalFree === true && this.external.has(file.normalize("NFC"));
      if (open && (noLiteral || this.registering.has(file.normalize("NFC")))) return { ambiguous: [] };
      return { test, ambiguous: [], ...(open ? { open } : {}) };
    }
    return { ambiguous: [...new Set([...candidates, ...fits].flatMap((p) => (p.test ? [p.test] : [])))] };
  }

  add(test: IndexedTest): void {
    const key = test.ref.normalize("NFC");
    const list = this.byRef.get(key);
    if (list) list.push(test);
    else this.byRef.set(key, [test]);
  }

  tests(written?: string): IndexedTest[] {
    const matches = written === undefined ? [...this.byRef.values()].flat() : this.byRef.get(written.normalize("NFC")) ?? [];
    return matches.filter((item) => item.kind === "test");
  }

  /** Resolves an identifier as written in the registry. Only tests are linkable: a suite alone gives `suite`. */
  resolve(written: string): LinkResolution {
    const matches = this.byRef.get(written.normalize("NFC")) ?? [];
    const tests = this.tests(written);
    if (tests.length === 1) return { kind: "resolved", test: tests[0]! };
    if (tests.length > 1) return { kind: "ambiguous", count: tests.length };
    return matches.length > 0 ? { kind: "suite" } : { kind: "none" };
  }
}

/**
 * Adds every test and suite of a vitest file whose titles are literal to the index, and records every test
 * whose title chain holds a template or a non-literal title for report matching.
 */
export function indexJsTests(index: TestIndex, rel: string, tests: FoundTest[], use: RunnerUse = {}): void {
  for (const t of tests) {
    const ref = jsTestRef(rel, t);
    const indexed: IndexedTest | undefined = ref === undefined
      ? undefined
      : { kind: t.kind, file: rel, line: t.line, test: t.name, active: t.active, ref, conditional: false, ...(t.parameterized ? { parameterized: true } : {}) };
    if (indexed) index.add(indexed);
    const unknown = t.levels.some((level) => level.title === undefined);
    if (t.kind === "test" && !t.outsideRunner && (t.parameterized || unknown || t.floating)) index.addPattern(rel, t.levels, indexed, t.floating === true, t.line);
  }
  index.markRunnerUse(rel, use);
}

// ---------------------------------------------------------------------------
// `.each` / `.for` title templates (phase 4, Q10). vitest reports the expanded title (`adds 1`), the scan knows
// the template (`adds %i`). A template becomes the literal parts between its placeholders; matching is a scan
// with `startsWith`, one `indexOf` per part and `endsWith`: no backtracking and no regular expression over report
// text, so the time is bounded by the title's length times the template's (source text, not report data).

const TITLE_SEPARATOR = " > ";
/** The documented placeholders after `%`: vitest's, and Jest's `%p` (issue #203); `%%` is a literal `%`. */
const PRINTF = new Set(["s", "d", "i", "f", "j", "o", "O", "p", "#"]);
/** `$name` and `$name.path`. */
const STRICT_VARIABLE = /\$[$_\p{ID_Start}][$\p{ID_Continue}]*(?:\.[$\p{ID_Continue}]+)*/uy;
/**
 * Anything vitest (5.1) reads as a variable: `$` and then `[$\p{ID_Continue}.]+`, after it has replaced `%#` and
 * `%$` by the case index (so `$%#` and `$a%#b` are variables too).
 */
const LIBERAL_VARIABLE = /\$(?:[$\p{ID_Continue}.]|%[#$])+/uy;
/**
 * The dots after a variable. vitest and Jest both read them as part of it: `greets $name.` is rendered `greets x` by
 * Jest and `greets undefined` by vitest, never with the dot (issue #203).
 */
const VARIABLE_DOTS = /(\$[$_\p{ID_Start}][$\p{ID_Continue}]*(?:\.[$\p{ID_Continue}]+)*)\.+/gu;

/** Literal text between placeholders: a template with `n` placeholders has `n + 1` parts. */
type TitlePattern = string[];

interface PatternTest {
  /** The indexed test, when its titles are literal (only such a test can be attributed an entry). */
  test?: IndexedTest;
  /** Per level, exactly the documented placeholders, each matching one or more characters. */
  strict?: TitlePattern[];
  /** Per level, every possible placeholder, each matching zero or more characters; an unreadable title is one. */
  liberal: TitlePattern[];
  /** `liberal` joined by ` > `, for a report that gives only the joined title (JUnit). */
  joined: TitlePattern;
  /** `liberal` and `joined` from the titles as written, not NFC-normalized. */
  rawLiberal: TitlePattern[];
  rawJoined: TitlePattern;
  /** May run under outer suites the scan does not see: its reported chain may have extra outer levels. */
  floating?: true;
  /** A template level whose literal text has no letter or digit (`%s`, `$name`, `[%i]`): it fits nearly any title. */
  literalFree?: true;
  /** No level has a letter or digit in its literal text (issue #203). */
  noLiteral?: true;
  /** The line of the test call, for warnings. */
  line: number;
}

/** `joined` after any ` > `-ended prefix: the chain of a floating test under suites the scan does not see. */
function floatingPattern(joined: TitlePattern): TitlePattern {
  return ["", TITLE_SEPARATOR + joined[0], ...joined.slice(1)];
}

function joinLevels(levels: TitlePattern[]): TitlePattern {
  const joined: TitlePattern = [""];
  levels.forEach((parts, i) => {
    joined[joined.length - 1] += (i > 0 ? TITLE_SEPARATOR : "") + parts[0];
    joined.push(...parts.slice(1));
  });
  return joined;
}

function compilePatternTest(levels: readonly TitleLevel[], test?: IndexedTest, floating = false): Omit<PatternTest, "line"> {
  const level = (l: TitleLevel, strict: boolean, nfc = true): TitlePattern => {
    // A template literal's substitutions may render any text (issue #182); in `.each` / `.for`, so may its placeholders.
    if (l.title === undefined && l.template) return templateLiteral(l.template, l.each === true, nfc);
    if (l.title === undefined) return ["", ""];
    const title = nfc ? l.title.normalize("NFC") : l.title;
    return l.each ? compileTemplate(strict ? title.replace(VARIABLE_DOTS, "$1") : title, strict) : [title];
  };
  const liberal = levels.map((l) => level(l, false));
  const joined = joinLevels(liberal);
  const rawLiberal = levels.map((l) => level(l, false, false));
  const attributable = test?.parameterized === true && !floating && levels.every((l) => l.title !== undefined);
  return {
    ...(test ? { test } : {}),
    ...(attributable ? { strict: levels.map((l) => level(l, true)) } : {}),
    liberal,
    joined,
    rawLiberal,
    rawJoined: joinLevels(rawLiberal),
    ...(floating ? { floating: true as const } : {}),
    ...(levels.some(isLiteralFree) ? { literalFree: true as const } : {}),
    ...(levels.some((l) => hasLiteralText(l.template?.join("") ?? l.title ?? "", l.each === true)) ? {} : { noLiteral: true as const }),
  };
}

/** Whether a title has a letter or digit besides the placeholders `.each` / `.for` expand. */
function hasLiteralText(title: string, each: boolean): boolean {
  return /[\p{L}\p{N}]/u.test(each ? compileTemplate(title, true).join("") : title);
}

/** A template level whose literal text has no letter or digit (rule C). */
function isLiteralFree(level: TitleLevel): boolean {
  return level.each === true && level.title !== undefined && !hasLiteralText(level.title, true);
}

/**
 * The generous pattern of a template-literal title (issue #182): every `${…}` substitution is a placeholder that may
 * render any text, the empty text included; in `.each` / `.for` every possible placeholder in its literal text is one
 * too. Used only to rule entries out (`liberal`), never to attribute one: the test has no literal title.
 */
function templateLiteral(parts: readonly string[], each: boolean, nfc: boolean): TitlePattern {
  // Consecutive pieces of a pattern have a placeholder between them, so the parts' pieces are simply concatenated.
  return parts.flatMap((part) => {
    const text = nfc ? part.normalize("NFC") : part;
    return each ? compileTemplate(text, false) : [text];
  });
}

/**
 * Splits a title template at its placeholders. `strict` knows only the documented ones (`%s %d %i %f %j %o
 * %O %p %#`, `$name`, `$name.path`, and Jest's case index `$#`) and reads `%%` as `%`; otherwise every `%` followed by a character and every
 * `$` followed by a variable character is one, and `%%` is `%` followed by one (vitest 5.1 renders `%%` as `%`
 * and the next case value), so a pattern used to rule an entry out never misses an expansion.
 */
export function compileTemplate(template: string, strict: boolean): TitlePattern {
  const parts: string[] = [];
  let literal = "";
  for (let i = 0; i < template.length; i++) {
    const c = template[i]!;
    const next = template[i + 1];
    if (c === "%" && next === "%") {
      literal += "%";
      if (!strict) {
        parts.push(literal);
        literal = "";
      }
      i++;
    } else if (c === "%" && next !== undefined && (!strict || PRINTF.has(next))) {
      parts.push(literal);
      literal = "";
      i++;
    } else if (c === "$" && next === "#") {
      parts.push(literal);
      literal = "";
      i++;
    } else if (c === "$") {
      const variable = strict ? STRICT_VARIABLE : LIBERAL_VARIABLE;
      variable.lastIndex = i;
      const found = variable.exec(template);
      if (found) {
        parts.push(literal);
        literal = "";
        i += found[0].length - 1;
      } else {
        literal += c;
      }
    } else {
      literal += c;
    }
  }
  parts.push(literal);
  return parts;
}

/**
 * Whether `text` is the parts of `pattern` in order with at least `min` characters between each two (anchored at
 * both ends). Leftmost matching of each middle part is optimal, so there is no backtracking: one `indexOf` per part.
 */
export function matchesPattern(text: string, pattern: TitlePattern, min: number): boolean {
  if (pattern.length === 1) return text === pattern[0];
  const first = pattern[0]!;
  const last = pattern[pattern.length - 1]!;
  if (!text.startsWith(first) || !text.endsWith(last)) return false;
  const end = text.length - last.length;
  let pos = first.length;
  for (let i = 1; i < pattern.length - 1; i++) {
    if (pos + min > end) return false;
    const at = text.indexOf(pattern[i]!, pos + min);
    if (at < 0) return false;
    pos = at + pattern[i]!.length;
  }
  return end - pos >= min;
}

function matchesLevels(segments: readonly string[], levels: readonly TitlePattern[], min: number): boolean {
  return segments.length === levels.length && levels.every((pattern, i) => matchesPattern(segments[i]!, pattern, min));
}

/** Adds every collected test and test class of a pytest file to the index; a test deselected by `-m` is inactive. */
export function indexPytestTests(index: TestIndex, rel: string, tests: PytestTest[], deselect: string[]): void {
  for (const t of tests) {
    const deselected = t.marks.some((mark) => deselect.includes(mark));
    index.add({
      kind: t.kind,
      file: rel,
      line: t.line,
      test: t.name,
      active: t.active && !deselected,
      ref: `${rel}::${t.name}`,
      conditional: t.conditional && !deselected,
      ...(deselected ? { deselected: true } : {}),
    });
  }
}

/** The vitest identifier of a scanned test or suite, `<file>::<title> > <title>`, when its titles are literal. */
export function jsTestRef(rel: string, t: Pick<FoundTest, "titles">): string | undefined {
  return t.titles === undefined ? undefined : `${rel}::${t.titles.join(" > ")}`;
}

/** The `<file>` part of a test identifier: everything before the first `::`. */
export function linkFile(ref: string): string {
  const at = ref.indexOf("::");
  return at < 0 ? ref : ref.slice(0, at);
}

export interface FoundFiles {
  /** vitest/jest test files, relative to the root with `/` separators. */
  js: string[];
  /** Python files that may hold tests (no `venv`/`site-packages` segment, not `conftest.py`). */
  py: string[];
  /** Every directory and file the walk saw, relative, for resolving `testpaths`. */
  seen: Set<string>;
  /** Names of the files directly in the root. */
  rootFiles: Set<string>;
}

/** Whether discovery descends into a directory named `name`. */
export function isTestDiscoveryDirectory(name: string): boolean {
  return !name.startsWith(".") && !SKIP_DIRS.has(name);
}

/** Whether discovery considers this regular file as a Python test candidate. */
export function isPythonTestCandidate(rel: string): boolean {
  const segments = rel.split("/");
  const name = segments.pop()!;
  return name.endsWith(".py") && name !== "conftest.py" &&
    segments.every((part) => isTestDiscoveryDirectory(part) && !PY_SKIP_DIRS.has(part));
}

/** True when `rel` (relative, `/` separators) is a vitest/jest test file that discovery would scan. */
export function isJsTestPath(rel: string): boolean {
  const parts = rel.split("/");
  const dirs = parts.slice(0, -1);
  return TEST_FILE.test(parts[parts.length - 1]!) && dirs.every(isTestDiscoveryDirectory);
}

/** Lists test files below `root`, skipping dependencies, build output, dot-directories and symlinks. */
async function findTestFiles(root: string): Promise<FoundFiles> {
  const found: FoundFiles = { js: [], py: [], seen: new Set(), rootFiles: new Set() };
  const walk = async (dir: string, segments: string[]): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = [...segments, entry.name].join("/");
      if (entry.isDirectory()) {
        if (isTestDiscoveryDirectory(entry.name)) {
          found.seen.add(rel);
          await walk(join(dir, entry.name), [...segments, entry.name]);
        }
      } else if (entry.isFile()) {
        found.seen.add(rel);
        if (segments.length === 0) found.rootFiles.add(entry.name);
        if (TEST_FILE.test(entry.name)) found.js.push(rel);
        else if (isPythonTestCandidate(rel)) {
          found.py.push(rel);
        }
      }
    }
  };
  await walk(root, []);
  return found;
}

/** Applies `testpaths`, `norecursedirs` and `python_files` to the Python candidates. */
export function selectPythonFiles(found: Pick<FoundFiles, "py" | "seen">, config: PytestConfig): string[] {
  const split = (path: string): string[] => path.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  const roots = config.testpaths
    .map(split)
    .filter((p) => p.length > 0 && !p.includes("..") && !/^[A-Za-z]:$/.test(p[0]!))
    .filter((p) => [...found.seen].some((s) => matchesPrefix(p, split(s)) && split(s).length === p.length));
  // pytest falls back to the root directory when no testpath exists.
  const starts = roots.length > 0 ? roots : [[]];
  return found.py.filter((rel) => {
    const parts = split(rel);
    const name = parts[parts.length - 1]!;
    if (!config.pythonFiles.some((g) => globMatch(g, name))) return false;
    return starts.some((start) => {
      if (!matchesPrefix(start, parts)) return false;
      // Directories below the testpath are pruned by norecursedirs; the testpath itself is not.
      const dirs = parts.slice(start.length, -1);
      return !dirs.some((d) => config.norecursedirs.some((g) => globMatch(g, d)));
    });
  });
}

/** True when each glob segment of `prefix` matches the corresponding segment of `parts`. */
function matchesPrefix(prefix: string[], parts: string[]): boolean {
  return prefix.length <= parts.length && prefix.every((g, k) => globMatch(g, parts[k]!));
}

// ---------------------------------------------------------------------------
// A small, tolerant scanner for vitest/jest-style test files. It reads the
// source as text — it never evaluates it — and finds `describe`/`it`/`test`
// calls whose first argument is a string literal.

/**
 * `quoted` marks a `'…'` or `"…"` string literal (not a template, regex or JSX placeholder) whose value is
 * exact: it holds no escape other than `\\`, `\'` and `\"` (escapes such as `\n` or `\u00e9` are not decoded).
 * `template` is set on the token of a template literal (issue #182): see `TemplateText`.
 */
/**
 * `nested` marks a token inside a template literal's `${…}` substitution or a JSX expression container: their
 * braces are not tokens, so such a token belongs to an expression whatever line it is on (issue #186).
 */
type Token = {
  type: "id" | "str" | "punct"; value: string; line: number; quoted?: true; template?: TemplateText; nested?: true;
  /** A `<` or `(` written directly after a letter, digit, `_`, `$` or `>`, with no space or comment between (rule A). */
  joined?: true;
  /** The token that stands for a whole JSX element, emitted after its last closing tag in JSX mode (issue #190). */
  jsx?: true;
};

/**
 * The text of a template literal as written (issue #182). `parts` is the literal text between its `${…}`
 * substitutions (`n` substitutions give `n + 1` parts); `exact` is unset when the text holds a backslash or a carriage
 * return, whose value the scanner does not decode (escapes, line continuations, CRLF normalisation); `end` is the index
 * of the first token after the closing backtick and `endLine` the line of that backtick, both set when the literal closes.
 */
type TemplateText = { parts: string[]; exact: boolean; end?: number; endLine?: number };

const SUITES = new Set(["describe", "suite", "fdescribe"]);
const TESTS = new Set(["it", "test", "fit"]);
const ALWAYS_SKIPPED = new Set(["xdescribe", "xit", "xtest"]);
const INACTIVE_MODIFIERS = new Set(["skip", "todo"]);
const REGEX_AFTER = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);
/** Keywords a string literal may follow with no space between (`return'x'`, `case"a":`, `import'./x'`). */
const STRING_AFTER = new Set([
  ...REGEX_AFTER, "default", "export", "import", "from", "as",
]);
const CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const WORD_CHAR = /[A-Za-z0-9_$]/;
const JSX_NAME_START = /[A-Za-z_$]/;
const JSX_NAME = /[\w$.:-]/;
/** A JSX tag name that may carry type arguments in TSX: identifiers joined by `.` (issue #192). */
const TSX_TAG_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
/** Characters a type list may hold besides brackets, `=>`, quoted strings and `;` (see `typeListEnd`). */
const TYPE_LIST_CHAR = /[\w$\s,|&:?.-]/;
const TYPE_OPEN: Record<string, string> = { ">": "<", ")": "(", "]": "[", "}": "{" };
/** The longest type list read, in characters; a longer one is not read and the file faults as before. */
const TYPE_LIST_MAX = 4000;

/** Finds every test and suite call in a test file. Never evaluates the source. */
export function findTests(source: string, options: ScanOptions = {}): FoundTest[] {
  return scanTests(source, options).tests;
}

export interface ScanOptions {
  /** Read JSX elements and their text (`.tsx`, `.jsx`, `.js`, `.mjs` and `.cjs` files); see `isJsxPath`. */
  jsx?: boolean;
  /**
   * With `jsx`, the file is TSX (`.tsx`): an element's tag name may carry type arguments (`<Table<Row> />`), and
   * `<T>(…) => …` after `:` or in a type alias is a generic function type, not an element (issue #192).
   * With `jsx` and without this, the file is JavaScript: it has no type arguments, so a `<` after a test or suite
   * function is a comparison (issue #198).
   */
  typescript?: boolean;
}

/** The scan options for a test file at `path`: JSX per `isJsxPath`, TSX only for `.tsx` (issue #192). */
export function scanOptionsFor(path: string): ScanOptions {
  return /\.tsx$/.test(path) ? { jsx: true, typescript: true } : { jsx: isJsxPath(path) };
}

/**
 * True for a file whose JSX elements the scanner reads as JSX: `.tsx`, `.jsx`, and `.js`, `.mjs`, `.cjs`,
 * which often hold JSX too. Not `.ts`, `.mts` or `.cts`, where `<T>x` is a type assertion.
 */
type ReportFamily = "python" | "javascript";

export interface ReportSummary {
  path: string;
  format: RunnerReport["format"];
  families: ReportFamily[];
  entries: number;
  matched: number;
  ambiguous: number;
  /** With provenance input: how the report's sidecar compares with the expected identity. */
  provenance?: ReportProvenance;
}

// ---------------------------------------------------------------------------------------------
// Report provenance (.ai/specs/2026-12-14-report-provenance.md, phase 2: advisory). The sidecars and the
// expected identity are read by the CLI (report.ts); this part only compares. It never changes evidence,
// `ok` or the exit code: a missing, malformed or mismatching manifest adds warnings and nothing else.
// ---------------------------------------------------------------------------------------------

/** What the CLI read for provenance: the expected identity, and per report (in `reports` order) its facts and sidecar. */
export interface ProvenanceInput {
  /** `--require-provenance`: refuse (throw `ProvenanceRefusedError`) unless every report matches. */
  required?: boolean;
  expected: ExpectedIdentity;
  reports: { sha256: string; bytes: number; startTime: string | null; sidecar: Sidecar }[];
}

/** The `--json` top-level `provenance`: the identity sidecars are compared with. */
export interface ExpectedProvenance {
  required: boolean;
  commit: string | null;
  run: RunIdentity | null;
  /** Only for a registry below the work-tree root: its directory, or null when it lies outside the work tree. */
  directory?: string | null;
}

/** `reports[].provenance`. `status` and `reasons` are open enums. */
export interface ReportProvenance {
  /** `planted`: the manifest names a probe (`stamp --probe`); the report is never counted as evidence. */
  status: "match" | "mismatch" | "missing" | "unchecked" | "planted";
  /** For `planted` only: the probe id the manifest names. */
  probe?: string;
  /** Copied from the sidecar; null without a usable one. */
  commit: string | null;
  run: RunIdentity | null;
  /** Only for a registry below the work-tree root: the directory the sidecar records, or null. */
  directory?: string | null;
  /**
   * For `mismatch`: `hash`, `commit`, `run`, `attempt`, `directory`, `unsupported manifest version`,
   * `malformed manifest`; `directory-not-recorded` also for `unchecked`.
   */
  reasons: string[];
  /** The report's own start time. */
  startTime: string | null;
  /** Null when not evaluated: no start time, no HEAD commit (or committer time), or no CI run identity (Q8). */
  olderThanCommit: boolean | null;
}

const short = (id: string): string => id.slice(0, 7);

/** Ends the advisory warnings for a report that strict mode would refuse (spec, *Human output*). */
const STRICT_HINT = " (use --require-provenance to refuse it)";

/** The `report-planted` warning: a report whose manifest names a probe is no evidence (spec of the probe, Q7). */
const plantedMessage = (path: string, probe: string): string =>
  `${path}: report of planted violation ${probe} (stamped with --probe); not counted as evidence; its failing tests are expected`;

/**
 * The indexes (in `reports` order) of the reports whose sidecar is a usable manifest naming a probe: reports of a
 * planted violation. Their entries are dropped before matching, so they are never counted as evidence.
 */
export function plantedReports(input: ProvenanceInput | undefined): Set<number> {
  const planted = new Set<number>();
  input?.reports.forEach(({ sidecar }, index) => {
    if (sidecar.kind === "manifest" && sidecar.manifest.probe !== undefined) planted.add(index);
  });
  return planted;
}

/**
 * One report's provenance, and for people the details behind its reasons (for `mismatch`) and why it was not
 * checked (for `unchecked`).
 */
function assessProvenance(
  facts: ProvenanceInput["reports"][number], expected: ExpectedIdentity, path: string,
): { provenance: ReportProvenance; details: string[]; unchecked: string } {
  const { sidecar } = facts;
  // A report of a planted violation (.ai/specs/2026-12-18-recorded-violation-probe.md, Q7): decided first, before
  // anything is compared. After the revert its commit is no longer HEAD, so nothing else is looked at.
  if (sidecar.kind === "manifest" && sidecar.manifest.probe !== undefined) {
    const { manifest } = sidecar;
    return {
      provenance: {
        status: "planted", probe: manifest.probe, commit: manifest.commit, run: manifest.run,
        ...(expected.directory === undefined ? {} : { directory: manifest.directory ?? null }),
        reasons: [], startTime: facts.startTime, olderThanCommit: null,
      },
      details: [],
      unchecked: "",
    };
  }
  // Q8 as answered (D35): only with an expected commit and a CI run identity.
  const olderThanCommit = facts.startTime !== null && expected.committedAt !== null && expected.run !== null
    ? Date.parse(facts.startTime) < Date.parse(expected.committedAt)
    : null;
  const reasons: string[] = [];
  const details: string[] = [];
  let status: ReportProvenance["status"];
  let unchecked = `no HEAD commit to compare with (${expected.commitProblem ?? "unknown"})`;
  if (sidecar.kind === "absent") {
    status = "missing";
  } else if (sidecar.kind === "invalid") {
    status = "mismatch";
    reasons.push(sidecar.reason);
    details.push(`${sidecar.reason}: ${path}.provenance.json ${sidecar.detail}`);
  } else {
    const { manifest } = sidecar;
    if (manifest.report.sha256 !== facts.sha256 || manifest.report.bytes !== facts.bytes) {
      reasons.push("hash");
      details.push(`report changed after stamping (sha256 ${short(manifest.report.sha256)} ≠ ${short(facts.sha256)})`);
    }
    if (expected.commit !== null && manifest.commit !== expected.commit) {
      reasons.push("commit");
      details.push(`commit ${short(manifest.commit)} ≠ HEAD ${short(expected.commit)}`);
    }
    if (expected.run !== null) {
      if (manifest.run === null || manifest.run.id !== expected.run.id) {
        reasons.push("run");
        details.push(`run ${manifest.run?.id ?? "none"} ≠ ${expected.run.id}`);
      } else if (Number(manifest.run.attempt) > Number(expected.run.attempt)) {
        reasons.push("attempt");
        details.push(`attempt ${manifest.run.attempt} > ${expected.run.attempt}`);
      }
    }
    // For a registry at the root (no expected directory) the recorded directory is not looked at.
    let unknown: { reason?: string; detail: string } | undefined;
    if (expected.directory === null) {
      unknown = { detail: "the registry's directory is outside the work tree" };
    } else if (expected.directory !== undefined) {
      const { directory } = manifest;
      const registry = shownDirectory(expected.directory);
      if (directory === undefined) {
        unknown = { reason: "directory-not-recorded", detail: `its manifest records no directory, and the registry is in ${registry} (run the tests again and stamp with @invariantly/cli ${DIRECTORY_SINCE} or later)` };
      } else if (directory === null) {
        reasons.push("malformed manifest");
        details.push(`malformed manifest: ${path}.provenance.json directory is not a clean path relative to the work-tree root`);
      } else if (!withinDirectory(directory, expected.directory)) {
        reasons.push("directory");
        const above = withinDirectory(expected.directory, directory) ? " (stamp in the directory the tests belong to, or with --scope)" : "";
        details.push(`directory ${shownDirectory(directory)} ≠ registry directory ${registry}${above}`);
      }
    }
    status = reasons.length ? "mismatch" : expected.commit === null || unknown ? "unchecked" : "match";
    if (unknown) {
      if (unknown.reason) reasons.push(unknown.reason);
      if (status === "mismatch") details.push(unknown.detail);
      else if (expected.commit !== null) unchecked = unknown.detail;
    }
  }
  const manifest = sidecar.kind === "manifest" ? sidecar.manifest : undefined;
  return {
    provenance: {
      status, commit: manifest?.commit ?? null, run: manifest?.run ?? null,
      ...(expected.directory === undefined ? {} : { directory: manifest?.directory ?? null }),
      reasons, startTime: facts.startTime, olderThanCommit,
    },
    details,
    unchecked,
  };
}

/**
 * Compares each report's sidecar with the expected identity, adds `provenance` to each summary, and warns
 * `report-provenance-mismatch`, `report-provenance-unchecked`, (with a CI run identity) `report-older-than-commit`
 * and (without one) `report-runs-differ`.
 */
export function compareProvenance(
  summaries: ReportSummary[], input: ProvenanceInput, warn: (warning: Warning) => void,
): { provenance: ExpectedProvenance } {
  const { expected } = input;
  summaries.forEach((summary, index) => {
    const facts = input.reports[index];
    if (!facts) return;
    const path = summary.path;
    const { provenance, details, unchecked } = assessProvenance(facts, expected, path);
    summary.provenance = provenance;
    if (provenance.status === "planted") {
      warn({ code: "report-planted", path, message: plantedMessage(path, provenance.probe!) });
    } else if (provenance.status === "mismatch") {
      warn({ code: "report-provenance-mismatch", path, message: `${path}: provenance mismatch: ${details.join("; ")}; its evidence still counts${STRICT_HINT}` });
    } else if (provenance.status === "unchecked") {
      warn({
        code: "report-provenance-unchecked", path,
        message: `${path}: provenance not checked: ${unchecked}; its evidence still counts${STRICT_HINT}`,
      });
    }
    if (provenance.olderThanCommit) {
      warn({
        code: "report-older-than-commit", path,
        message: `${path}: report started ${facts.startTime}, before the HEAD commit ${short(expected.commit!)} was committed ${expected.committedAt}; its evidence still counts`,
      });
    }
  });
  // With no CI run to compare with, the run is not compared; reports whose manifests name different run ids are
  // named in one warning, advisory in either mode (no run was asked for, so strict mode does not refuse for it).
  if (expected.run === null) {
    const runs = new Map<string, string[]>();
    summaries.forEach((summary, index) => {
      const sidecar = input.reports[index]?.sidecar;
      // A report of a planted violation is no evidence, so its run is not named.
      const run = sidecar?.kind === "manifest" && sidecar.manifest.probe === undefined ? sidecar.manifest.run : null;
      if (run !== null) runs.set(run.id, [...(runs.get(run.id) ?? []), summary.path]);
    });
    if (runs.size > 1) {
      const listed = [...runs].map(([id, paths]) => `${id} (${paths.join(", ")})`).join(", ");
      warn({
        code: "report-runs-differ", path: [...runs.values()][0]![0]!,
        message: `reports were stamped in different CI runs: ${listed}; the run was not compared (no CI run identity; pass --run-id to compare one); their evidence still counts`,
      });
    }
  }
  return {
    provenance: {
      required: input.required === true, commit: expected.commit, run: expected.run,
      ...(expected.directory === undefined ? {} : { directory: expected.directory }),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Strict mode (phase 3, `--require-provenance`; Q3: exit 2). Every report whose status is not `match` is
// refused, and so is a CI run (`GITHUB_ACTIONS=true`) whose identity cannot be read: without it a commit-only
// match would pass silently. All refusals are named in one message; no report is dropped and no fact is
// computed from the rest.
// ---------------------------------------------------------------------------------------------

/** Thrown by `checkRegistryText` with `--require-provenance` when provenance cannot be established; the CLI exits 2. */
export class ProvenanceRefusedError extends Error {
  constructor(public readonly lines: string[]) {
    super(lines.join("\n"));
    this.name = "ProvenanceRefusedError";
  }
}

/** The refusal lines of strict mode, in report order, or an empty list when every report matches. */
export function provenanceRefusals(paths: readonly string[], input: ProvenanceInput): string[] {
  const { expected } = input;
  const refused: string[] = [];
  paths.forEach((path, index) => {
    const facts = input.reports[index];
    if (!facts) return;
    const { provenance, details, unchecked } = assessProvenance(facts, expected, path);
    if (provenance.status === "planted") refused.push(`${path}: planted violation ${provenance.probe!}: a probe report is not evidence for this commit`);
    else if (provenance.status === "mismatch") refused.push(`${path}: provenance mismatch: ${details.join("; ")}`);
    else if (provenance.status === "missing") refused.push(`${path}: provenance missing: no manifest at ${path}.provenance.json (run invariantly stamp on it in the job that ran the tests)`);
    else if (provenance.status === "unchecked") refused.push(`${path}: provenance not checked: ${unchecked}`);
  });
  const run = expected.runProblem !== undefined ? [`CI run unknown: ${expected.runProblem}`] : [];
  if (!refused.length && !run.length) return [];
  const what = [
    ...(refused.length ? [`${refused.length} of ${paths.length} ${paths.length === 1 ? "report" : "reports"} refused`] : []),
    ...(run.length ? ["the CI run to compare with is unknown"] : []),
  ].join(" and ");
  return [`✖ --require-provenance: ${what}; nothing was checked`, ...run, ...refused];
}

export class UnmappedReportError extends Error {
  constructor(public readonly path: string, entries: number) {
    super(`${path}: ${entries.toLocaleString("en-US")} entries, none maps to a scanned test file; check --report-root (the runner's paths may start elsewhere)`);
    this.name = "UnmappedReportError";
  }
}

function reportPath(path: string): string | undefined {
  const slash = path.replaceAll("\\", "/");
  const parts = slash.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..") || path.includes("\0")) return undefined;
  return ((slash.startsWith("/") ? "/" : "") + parts.join("/")).normalize("NFC");
}

function absoluteReportPath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:(?:\/|$)/.test(path);
}

function relativeToReportRoot(path: string, root: string): string | undefined {
  if (!root) return path;
  const prefix = root.endsWith("/") ? root : root + "/";
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

function reportFileIndex(files: readonly string[]): Map<string, string[]> {
  const paths = new Map<string, string[]>();
  for (const file of files) {
    const normalized = file.normalize("NFC");
    let matches = paths.get(normalized);
    if (!matches) paths.set(normalized, matches = []);
    matches.push(file);
  }
  return paths;
}

function mapReportPath(path: string, roots: readonly string[], files: Map<string, string[]>): string[] {
  const normalized = reportPath(path);
  if (!normalized) return [];
  const paths = new Set<string>();
  const absolute = absoluteReportPath(normalized);
  for (const root of roots) {
    if (absoluteReportPath(root) !== absolute) continue;
    const candidate = absolute ? relativeToReportRoot(normalized, root) : root ? `${root}/${normalized}` : normalized;
    for (const file of files.get(candidate ?? "") ?? []) paths.add(file);
  }
  return [...paths];
}

function pytestReportKeys(index: TestIndex, files: Map<string, string[]>, roots: readonly string[]): Map<string, Set<IndexedTest>> {
  const keys = new Map<string, Set<IndexedTest>>();
  for (const test of index.tests()) {
    const file = test.file.normalize("NFC");
    if (!files.has(file)) continue;
    const parts = test.test.normalize("NFC").split("::");
    const name = parts.pop()!;
    for (const root of roots) {
      if (absoluteReportPath(root)) continue;
      const relative = relativeToReportRoot(file, root);
      if (!relative) continue;
      const classname = [relative.replace(/\.py$/, "").replaceAll("/", "."), ...parts].join(".");
      const key = `${classname}\0${name}`;
      let matches = keys.get(key);
      if (!matches) keys.set(key, matches = new Set());
      matches.add(test);
    }
  }
  return keys;
}

interface MappedReportEntry {
  family?: ReportFamily;
  ambiguous?: boolean;
  tests: IndexedTest[];
  /** For an entry a literal test and another declaration could both have produced: `file:line` of each. */
  declarations?: string[];
  /** The entry of an `.each` / `.for` template that a test of another module could also have produced (issue #203). */
  open?: true;
  /** For an entry of a surplus group (external review of 0.0.10). */
  surplus?: SurplusGroup;
}

/**
 * Entries of one file record that mix executed with not-run entries where a test registered outside the file may
 * share the title: all taken by the same literal test and outnumbering the declarations able to produce their title
 * (`template` unset), or all attributed to the same `.each` / `.for` template with the same rendered title chain.
 */
interface SurplusGroup {
  test: IndexedTest;
  /** Indexes into the report's entries. */
  entries: number[];
  /** `file:line` of every scanned declaration that can produce the title. */
  declarations: string[];
  /** Set for entries of a template (external review of 0.0.11); `open`: grouped over all its rendered titles (issue #203). */
  template?: true;
  open?: true;
}

/** How many unmatched entries `report-entries-unmatched` names. */
const UNMATCHED_NAMED = 5;
/** Report text in a warning is cut to this many code points. */
const REPORT_TEXT_LIMIT = 160;
/** A cut report text keeps this many code points of its end, so parameters at the end stay visible. */
const REPORT_TEXT_TAIL = 40;

/**
 * Report text (a path or a title) for a warning: cut to a safe length (its head, `…`, and its last 40 code points),
 * then JSON-quoted, which escapes C0 controls, quotes and lone surrogates; C1 controls and line, paragraph and
 * direction marks are escaped as well. For display only: never compare or group by the result.
 */
export function reportText(text: string): string {
  const chars = [...(text.length > REPORT_TEXT_LIMIT * 2 ? text.slice(0, REPORT_TEXT_LIMIT * 2) : text)];
  // The last 80 code units hold at least the last 40 whole code points (a pair split by the slice comes first).
  const cut = chars.length > REPORT_TEXT_LIMIT
    ? chars.slice(0, REPORT_TEXT_LIMIT - REPORT_TEXT_TAIL).join("") + "…" + [...text.slice(-REPORT_TEXT_TAIL * 2)].slice(-REPORT_TEXT_TAIL).join("")
    : text;
  return JSON.stringify(cut).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The external review of 0.0.10: a test registered by an imported helper is invisible to the scan, and its entry can
 * carry the same title as a literal test of the file. Within one file record (one JSON `testResults` item, one JUnit
 * `<testsuite>`), the entries one literal test takes are grouped by the test (its file and NFC title chain). A group
 * with more entries than declarations that can produce the title, mixing executed (passed, failed, error) with not-run
 * (skipped, pending, todo) entries, could hand a skipped test a twin's pass: the whole group is ambiguous. A surplus
 * group whose entries all ran keeps its evidence (the test ran, or a twin did). vitest 5.1.2 gives one entry per test
 * for `retry` and `repeats` (one per case for a template), and one file record per project, so none of them forms a
 * group. pytest entries never reach this (parameter suffixes are legitimate repeats); neither do ambiguous entries.
 *
 * The external review of 0.0.11: the entries attributed to one `.each` / `.for` template are grouped by their exact
 * rendered title chain. Cases may legitimately repeat a rendered title (`it.each([1, 1])`), so the count says nothing;
 * a rendered title with both executed and not-run entries is ambiguous (a hidden twin may have run while the case was
 * skipped). Entries with the template's other rendered titles keep their evidence.
 *
 * Issue #203: a template with a level without literal text, in a file that imports other modules, is grouped over all
 * its rendered titles: a test another module registers fits it with any title there, so its pass next to the
 * template's own skipped cases has a different rendered title. A mixed group is ambiguous as a whole.
 */
function surplusGroups(entries: readonly ReportEntry[], matches: readonly MappedReportEntry[]): SurplusGroup[] {
  // Per file record, per test, per rendered title chain (a literal test has one title chain).
  const groups = new Map<number, Map<IndexedTest, Map<string, number[]>>>();
  for (const [at, entry] of entries.entries()) {
    const match = matches[at]!;
    const test = match.tests[0];
    if (match.family !== "javascript" || match.ambiguous || match.tests.length !== 1 || !test
        || entry.title === undefined || entry.status === undefined || entry.record === undefined) continue;
    let byTest = groups.get(entry.record);
    if (!byTest) groups.set(entry.record, byTest = new Map());
    let byTitle = byTest.get(test);
    if (!byTitle) byTest.set(test, byTitle = new Map());
    const title = !test.parameterized || match.open ? "" : JSON.stringify(entry.kind === "json" && entry.titles ? entry.titles : [entry.title]);
    const list = byTitle.get(title);
    if (list) list.push(at);
    else byTitle.set(title, [at]);
  }
  const surplus: SurplusGroup[] = [];
  for (const byTest of groups.values()) {
    for (const [test, byTitle] of byTest) {
      // A literal test takes an entry only when it is the one declaration able to produce the title.
      const declarations = [`${test.file}:${test.line}`];
      for (const list of byTitle.values()) {
        if (!test.parameterized && list.length <= declarations.length) continue;
        const ran = list.filter((at) => entries[at]!.status !== "skipped").length;
        if (ran === 0 || ran === list.length) continue;
        surplus.push({ test, entries: list, declarations, ...(test.parameterized ? { template: true as const } : {}), ...(matches[list[0]!]!.open ? { open: true as const } : {}) });
      }
    }
  }
  return surplus;
}

function matchReportEntry(
  entry: ReportEntry,
  index: TestIndex,
  roots: readonly string[],
  jsFiles: Map<string, string[]>,
  pyFiles: Map<string, string[]>,
  pytestKeys: Map<string, Set<IndexedTest>>,
): MappedReportEntry {
  const jsPaths = new Set(entry.file === undefined ? [] : mapReportPath(entry.file, roots, jsFiles));
  if (entry.kind === "junit") {
    for (const file of mapReportPath(entry.classname, roots, jsFiles)) jsPaths.add(file);
  }
  if (jsPaths.size) {
    const tests = entry.title === undefined ? [] : [...jsPaths].flatMap((file) => index.tests(`${file}::${entry.title}`).filter((test) => test.file === file));
    if (jsPaths.size > 1) return { ambiguous: true, tests };
    // An `.each` test whose title is the same literal string as a literal test produces identical entries, so that
    // pair stays ambiguous, as before phase 4.
    const literal = tests.filter((test) => !test.parameterized);
    if (literal.length && literal.length < tests.length) return { family: "javascript", ambiguous: true, tests };
    if (literal.length === 1 && entry.title !== undefined) {
      // A literal title takes an entry only when no other scanned test of the file could also have produced it
      // (external review of 0.0.9): otherwise a skipped literal test could take an `.each` case's pass.
      const competitors = index.literalCompetitors(literal[0]!, entry.title, entry.kind === "json" ? entry.titles : undefined);
      if (competitors.length) {
        return {
          family: "javascript", ambiguous: true,
          tests: [...new Set([literal[0]!, ...competitors.flatMap((c) => (c.test ? [c.test] : []))])],
          declarations: [literal[0]!.line, ...competitors.map((c) => c.line)].map((line) => `${literal[0]!.file}:${line}`),
        };
      }
    }
    if (literal.length || entry.title === undefined) return { family: "javascript", ambiguous: literal.length > 1, tests: literal };
    const [file] = jsPaths;
    const template = index.matchTemplate(file!, entry.title, entry.kind === "json" ? entry.titles : undefined);
    if (template.ambiguous.length) return { family: "javascript", ambiguous: true, tests: template.ambiguous };
    return { family: "javascript", tests: template.test ? [template.test] : [], ...(template.open ? { open: true as const } : {}) };
  }
  if (entry.kind !== "junit") return { tests: [] };

  const key = `${entry.classname.normalize("NFC")}\0${entry.title.split("[", 1)[0]!.normalize("NFC")}`;
  const tests = [...(pytestKeys.get(key) ?? [])];
  if (entry.file !== undefined) {
    // The independently supplied path must agree with the key, even if the key alone is unique.
    const paths = mapReportPath(entry.file, roots, pyFiles);
    if (paths.length > 1) return { ambiguous: true, tests: tests.filter((test) => paths.includes(test.file)) };
    if (!paths.length || !tests.some((test) => test.file === paths[0])) return { tests: [] };
  }
  return { family: tests.length === 1 ? "python" : undefined, ambiguous: tests.length > 1, tests };
}

export function matchRunnerReports(
  reports: readonly RunnerReport[], root: string, reportRoots: readonly string[], index: TestIndex,
  scannedJs: readonly string[], scannedPy: readonly string[], warn: (warning: Warning) => void,
  /** Indexes of reports of a planted violation: summarised with no family and nothing matched, their entries unread. */
  planted: ReadonlySet<number> = new Set(),
): {
  summaries: ReportSummary[]; families: Set<ReportFamily>; states: Map<IndexedTest, ReportStatus>; ambiguous: Set<IndexedTest>;
  outcomes: Map<IndexedTest, ReportOutcomes>;
  /** Templates some of whose entries were dropped as ambiguous surplus (external review of 0.0.11). */
  droppedTemplates: Set<IndexedTest>;
  /** The one test each matched, unambiguous entry belongs to (read by `probe record` only). */
  entryTests: Map<ReportEntry, IndexedTest>;
} {
  const roots = [...new Set([resolve(root), "", ...reportRoots].map(reportPath).filter((path) => path !== undefined))];
  const jsFiles = reportFileIndex(scannedJs);
  const pyFiles = reportFileIndex(scannedPy);
  const pytestKeys = pytestReportKeys(index, pyFiles, roots);
  const states = new Map<IndexedTest, ReportStatus>();
  const outcomes = new Map<IndexedTest, ReportOutcomes>();
  const ambiguous = new Set<IndexedTest>();
  const droppedTemplates = new Set<IndexedTest>();
  const entryTests = new Map<ReportEntry, IndexedTest>();
  const families = new Set<ReportFamily>();
  const strength: Record<ReportStatus, number> = { error: 0, skipped: 0, failed: 1, passed: 2 };
  const summaries = reports.map((report, at): ReportSummary => {
    if (planted.has(at)) return { path: report.path, format: report.format, families: [], entries: report.entries.length, matched: 0, ambiguous: 0 };
    const covered = new Set<ReportFamily>();
    let matched = 0;
    let ambiguousCount = 0;
    let unmatched = 0;
    const unmatchedNames: string[] = [];
    // One `report-entry-ambiguous` warning per file, title and reason, with the number of entries (fix 2).
    const collisions = new Map<string, { message: (count: number) => string; count: number }>();
    const matches = report.entries.map((entry) => matchReportEntry(entry, index, roots, jsFiles, pyFiles, pytestKeys));
    for (const surplus of surplusGroups(report.entries, matches)) {
      if (surplus.template) droppedTemplates.add(surplus.test);
      for (const at of surplus.entries) matches[at] = { family: "javascript", ambiguous: true, tests: [surplus.test], surplus };
    }
    for (const [at, entry] of report.entries.entries()) {
      const match = matches[at]!;
      if (match.family) covered.add(match.family);
      if (match.ambiguous) {
        ambiguousCount++;
        for (const test of match.tests) ambiguous.add(test);
        const file = entry.file ?? (entry.kind === "junit" ? entry.classname : "");
        const named = `${reportText(file)}${entry.title === undefined ? "" : ` :: ${reportText(entry.title)}`}`;
        const surplus = match.surplus;
        const detail = surplus?.open
          ? ` (some entries of the .each/.for template at ${surplus.declarations.join(", ")} ran and others did not: ${surplus.entries.length} entries; a level of its title is only a placeholder, so a test registered outside the file, for example by an imported helper, may be among them)`
          : surplus?.template
          ? ` (the same rendered title was both run and not run for the .each/.for template at ${surplus.declarations.join(", ")}: ${surplus.entries.length} entries; a test registered outside the file, for example by an imported helper, may share the title)`
          : surplus
            ? ` (more report entries than scanned tests for this title: ${surplus.entries.length} entries, ${surplus.declarations.length} declaration${surplus.declarations.length === 1 ? "" : "s"} at ${surplus.declarations.join(", ")}; a test registered outside the file, for example by an imported helper, may share the title)`
            : match.declarations ? ` (could be any of ${match.declarations.join(", ")})` : "";
        // Grouped by the full file, title and reason (external review of 0.0.11): never by the cut display text.
        const key = JSON.stringify([file, entry.title ?? null, detail, surplus ? "surplus" : ""]);
        const seen = collisions.get(key);
        if (seen) seen.count++;
        else {
          collisions.set(key, {
            count: 1,
            message: (count) => surplus || count === 1
              ? `${report.path}: ambiguous report entry ${named}${detail}`
              : `${report.path}: ambiguous report entry ${named} (${count} entries${detail ? `; ${detail.slice(2)}` : ")"}`,
          });
        }
        continue;
      }
      const test = match.tests[0];
      if (!match.family || (entry.title !== undefined && !test)) {
        unmatched++;
        if (unmatchedNames.length < UNMATCHED_NAMED) {
          const file = entry.file ?? (entry.kind === "junit" ? entry.classname : "");
          // reportText keeps the head and the end of a long title, as in `report-entry-ambiguous`.
          unmatchedNames.push(`${reportText(file)}${entry.title === undefined ? "" : ` :: ${reportText(entry.title)}`}`);
        }
        continue;
      }
      matched++;
      if (test) entryTests.set(entry, test);
      if (test && entry.status !== undefined) {
        const previous = states.get(test);
        if (previous === undefined || strength[entry.status] > strength[previous]) states.set(test, entry.status);
        // Per report, how many entries say passed and how many failed (or error), and under how many titles, for
        // `report-test-conflict` (amendment A1; its wording, owner decision D42).
        if (entry.status !== "skipped") {
          let seen = outcomes.get(test);
          if (!seen) outcomes.set(test, seen = new Map());
          let counts = seen.get(report.path);
          if (!counts) seen.set(report.path, counts = { passed: 0, failed: 0, titles: new Set() });
          counts[entry.status === "passed" ? "passed" : "failed"]++;
          counts.titles.add(JSON.stringify([
            entry.file ?? null, entry.kind === "junit" ? entry.classname : null,
            entry.kind === "json" && entry.titles ? entry.titles : [entry.title ?? null],
          ]));
        }
      }
    }
    for (const { message, count } of collisions.values()) warn({ code: "report-entry-ambiguous", path: report.path, message: message(count) });
    const entries = report.entries.length;
    if (entries && covered.size === 0) throw new UnmappedReportError(report.path, entries);
    if (!entries) warn({ code: "report-empty", message: `${report.path}: report has no entries`, path: report.path });
    if (unmatched) {
      const more = unmatched - unmatchedNames.length;
      warn({
        code: "report-entries-unmatched", path: report.path,
        message: `${report.path}: ${unmatched} unmatched report entries: ${unmatchedNames.join(", ")}${more ? ` and ${more} more` : ""}`,
      });
    }
    for (const family of covered) families.add(family);
    return { path: report.path, format: report.format, families: [...covered], entries, matched, ambiguous: ambiguousCount };
  });
  return { summaries, families, states, ambiguous, outcomes, droppedTemplates, entryTests };
}

/**
 * Per report path, in the order the reports were read: how many of a matched test's entries passed, how many failed
 * or had a JUnit `<error>`, and the distinct titles of those entries (several titles: the entries are separate cases
 * of a parameterised test; one title: the same test ran more than once). Skipped entries are not counted.
 */
type ReportOutcomes = Map<string, { passed: number; failed: number; titles: Set<string> }>;

/**
 * The text of a `report-test-conflict` warning (owner decision D42). When no report holds both a pass and a failure,
 * it is the sentence of 0.0.9: `passed in <reports> but failed in <reports>`. A report that holds both is never put
 * on both sides of "but": it is named once, with how many of its entries failed (`failed in 1 of 2 cases in r.xml`),
 * followed by the reports that only passed and only failed, each named once.
 */
function conflictMessage(seen: ReportOutcomes): string {
  const paths = (keep: (counts: { passed: number; failed: number }) => boolean): string[] =>
    [...seen].filter(([, counts]) => keep(counts)).map(([path]) => path);
  const passed = paths(({ passed, failed }) => passed > 0 && failed === 0).join(", ");
  const failed = paths(({ passed, failed }) => failed > 0 && passed === 0).join(", ");
  const both = [...seen].filter(([, counts]) => counts.passed > 0 && counts.failed > 0);
  if (both.length === 0) return `linked test passed in ${passed} but failed in ${failed}`;
  const within = both.map(([path, { passed, failed, titles }]) =>
    `${failed} of ${passed + failed} ${titles.size > 1 ? "cases" : "runs"} in ${path}`).join(", ");
  const rest = passed && failed ? `passed in ${passed} but failed in ${failed}`
    : passed ? `passed in ${passed}` : failed ? `failed in ${failed}` : "";
  return `linked test failed in ${within}${rest ? `; ${rest}` : ""}`;
}

function applyRunnerEvidence(
  evidence: ReturnType<typeof matchRunnerReports>, rules: readonly { id: string }[], index: TestIndex,
  links: TestLink[], warn: (warning: Warning) => void,
): { reports: ReportSummary[]; ruleFacts: RuleFact[]; notExecuted: RuleLocation[]; notCovered: NotCoveredRule[] } {
  const testsByRule = new Map<string, Set<TestExecution>>();
  // Per rule, why an active link gives no evidence: its family has no supplied report (whatever its execution,
  // which is `unmatchable` for a template before the family's scope is looked at), or it cannot be matched.
  const reasonsByRule = new Map<string, Set<NotCoveredReason>>();
  const warned = new Set<string>();
  for (const link of links) {
    const tests = link.ref === undefined ? [] : index.tests(link.ref);
    const test = tests.find((candidate) => candidate.line === link.line && candidate.file === link.file);
    const status = test === undefined ? undefined : evidence.states.get(test);
    const didRun = status === "passed" || status === "failed";
    const note = (code: string, message: string): void => {
      const key = `${code}\0${link.id}\0${link.file}\0${link.line}\0${link.test}`;
      if (warned.has(key)) return;
      warned.add(key);
      warn({ code, message: `${link.id}: ${message}: ${link.ref ?? link.file + ":" + link.line}`, path: link.file, line: link.line });
    };
    if (!link.active) {
      if (didRun && !test?.deselected) note("report-contradicts-source", "source-skipped test appears to have run");
      continue;
    }

    const family = isJsTestPath(link.file) ? "javascript" : "python";
    let execution: TestExecution;
    if (didRun) {
      execution = status;
      if (status === "failed") note("report-test-failed", "linked test failed in a report");
      const seen = evidence.outcomes.get(test!);
      if (seen && [...seen.values()].some(({ passed }) => passed > 0) && [...seen.values()].some(({ failed }) => failed > 0)) {
        // The pass still counts (execution stays `passed`); the disagreement is shown, never resolved.
        note("report-test-conflict", conflictMessage(seen));
      }
    } else if (status !== undefined && !evidence.droppedTemplates.has(test!)) {
      execution = "skipped";
    } else if (test === undefined || test.parameterized || tests.length > 1 || evidence.ambiguous.has(test)) {
      // A template with no executed entry left, some of whose entries were dropped as ambiguous, is `unmatchable`
      // rather than `skipped`: a dropped pass may have been the template's own (external review of 0.0.11).
      execution = "unmatchable";
      if (evidence.families.has(family)) note("report-test-unmatchable", "linked test cannot be matched to report entries");
    } else {
      execution = evidence.families.has(family) ? "absent" : "out-of-scope";
    }
    link.execution = execution;
    const reason: NotCoveredReason | undefined = !evidence.families.has(family) ? "no-report-for-family"
      : execution === "unmatchable" ? "unmatchable" : undefined;
    if (reason) {
      let reasons = reasonsByRule.get(link.id);
      if (!reasons) reasonsByRule.set(link.id, reasons = new Set());
      reasons.add(reason);
    }
    let states = testsByRule.get(link.id);
    if (!states) testsByRule.set(link.id, states = new Set());
    states.add(execution);
  }
  const ruleFacts: RuleFact[] = rules.map(({ id }, index) => {
    const states = testsByRule.get(id);
    let executed: RuleFact["executed"] = null;
    if (states?.has("passed") || states?.has("failed")) executed = "yes";
    else if (states?.has("unmatchable") || states?.has("out-of-scope")) executed = "unknown";
    else if (states) executed = "no";
    return { id, path: `/rules/${index}`, linked: states !== undefined, executed };
  });
  const notExecuted = ruleFacts.filter((fact) => fact.executed === "no").map(({ id, path }) => ({ id, path }));
  const order: NotCoveredReason[] = ["no-report-for-family", "unmatchable"];
  const notCovered = ruleFacts.filter((fact) => fact.linked && fact.executed === "unknown").map(({ id, path }) => {
    const reasons = reasonsByRule.get(id);
    return { id, path, reasons: order.filter((reason) => reasons?.has(reason)) };
  });
  return { reports: evidence.summaries, ruleFacts, notExecuted, notCovered };
}

export function isJsxPath(path: string): boolean {
  return /\.(?:[jt]sx|[mc]?js)$/.test(path);
}

export interface JsScan {
  /** Tests and suites read before the first lexical fault (all of them when there is none). */
  tests: FoundTest[];
  /** The first lexical fault; when set, the file supplies no coverage. */
  fault?: LexicalFault;
  /**
   * Phase 4: the first place where the runner's API escapes direct calls (rules A and B in `docs/format.md`):
   * tests may be registered in ways the scan cannot see, so no template in the file is attributed an entry.
   */
  blocked?: { line: number; reason: string };
  /** Phase 4: the first import of a module other than the runner and Node's built-ins (rule C). */
  external?: { line: number; module: string };
  /**
   * Issue #203: the first place where code of such a module may register tests while the file is collected (rule C).
   * Looked for only in a file with a template level without literal text: no other template depends on it.
   */
  registering?: { line: number; reason: string };
}

/** What `runnerUse` finds about rules A, B and C. */
type RunnerUse = Pick<JsScan, "blocked" | "external" | "registering">;

/** Scans a vitest/jest test file: its tests and suites, and the first lexical fault, if any. */
export function scanTests(source: string, options: ScanOptions = {}): JsScan {
  const { tokens, fault } = tokenize(source, options.jsx === true, options.jsx === true && options.typescript === true);
  const typed = options.jsx !== true || options.typescript === true;
  const { blocked, external, names, findRegistering } = runnerUse(tokens, typed);
  const callees: string[] = [];
  const tests = testsIn(tokens, typed, callees);
  if (names) tests.forEach((t, i) => {
    if (!names.has(callees[i]!)) t.outsideRunner = true;
  });
  const registering = external && tests.some((t) => t.levels.some(isLiteralFree)) ? findRegistering() : undefined;
  return { tests, fault, ...(blocked ? { blocked } : {}), ...(external ? { external } : {}), ...(registering ? { registering } : {}) };
}

/**
 * Phase 4 (`.each` templates): whether the runner's API is used only in ways the scan reads. A template may take a
 * report entry only when no test the scan cannot see could have produced it, so:
 * - A. a runner binding may appear only as
 *   the callee of a direct call or of a modifier chain call with plain argument lists (type arguments before a call
 *   are read by `typeArguments` on a binding that is no test or suite function, `vi.fn<() => number>()`, issue #188,
 *   and by `testTypeArguments` on one that is, `it.each<Row>(rows)(…)`, issue #198); any other occurrence (a
 *   value in an object, array, argument, assignment or return, `typeof`, an element access, a spread, an optional
 *   call, a parenthesised or comma callee, `.call` / `.apply` / `.bind`, `test.extend`, a property outside the test
 *   API), an alias of a test or suite function, and a namespace or default import of the runner block the file.
 *   The runner bindings are the local names the file imports from the runner's modules; a file with no such import
 *   (globals mode) uses the fixed names `it`, `test`, `describe`, `suite` and their aliases. No scope is tracked:
 *   a local that shadows an imported runner name still blocks, and an un-imported global used as a value in a file
 *   that imports other runner names is not seen (a documented limit). `testsIn` likewise reads a local helper named
 *   like a runner function as a test, except inside a test's callback (issues #224, #225);
 *   In a TypeScript file `jest` and `vi` may also name a type (`as jest.Mock`, issue #201): see `typePositions`;
 * - B. a dynamic import or a CommonJS require whose argument is not a string literal naming another module, `import.meta.vitest`,
 *   and `globalThis` / `global` / `window` access to a runner name (or the global object used as a value) block the file;
 *   the uses that cannot reach a test function are listed in `harmlessGlobalUse` (issue #201);
 * - C. `external` is the first import of a module other than the runner and Node's built-ins, even for side effects;
 *   `findRegistering` (issue #203) gives the first side-effect import of one, or the first place `registeringUse` finds.
 */
function runnerUse(tokens: Token[], typed: boolean): Pick<JsScan, "blocked" | "external"> & {
  names?: ReadonlySet<string>; findRegistering: () => JsScan["registering"];
} {
  let blocked: JsScan["blocked"];
  let external: JsScan["external"];
  let registering: JsScan["registering"];
  // Local names of other modules' exports, and the dynamic imports and CommonJS requires whose result gets no name.
  const foreign = new Set<string>();
  const loads = new Set<number>();
  const block = (tok: Token, reason: string): void => {
    blocked ??= { line: tok.line, reason };
  };
  const isBuiltin = (module: string): boolean => module.startsWith("node:") || NODE_BUILTINS.has(module.split("/")[0]!);
  const importOf = (tok: Token, module: string): void => {
    if (RUNNER_MODULES.has(module)) return;
    if (!isBuiltin(module)) external ??= { line: tok.line, module };
  };
  const globals = new Set<string>([...SUITES, ...TESTS, ...ALWAYS_SKIPPED]);
  // Local runner bindings from static imports, and which of them are test or suite functions.
  const imported = new Set<string>();
  const importedApi = new Set<string>();
  // Local names of the runner's namespaces (`jest`, `vi`), and the tokens of imports from the runner's modules.
  const namespaces = new Set<string>();
  const runnerImports = new Set<number>();
  let importsRunner = false;
  const skip = new Set<number>(); // tokens of import statements

  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k]!;
    if (tok.type !== "id" || tokens[k - 1]?.value === ".") continue;
    const next = tokens[k + 1];
    if ((tok.value === "import" || tok.value === "require") && next?.value === "(") {
      const arg = tokens[k + 2];
      if (arg?.type === "str" && arg.quoted === true && tokens[k + 3]?.value === ")") {
        if (RUNNER_MODULES.has(arg.value)) block(tok, `dynamic ${tok.value} of ${arg.value}`);
        else {
          importOf(tok, arg.value);
          if (!isBuiltin(arg.value) && !loadedNames(tokens, k, foreign)) loads.add(k);
        }
      } else {
        block(tok, `dynamic ${tok.value} with a computed module`);
      }
      continue;
    }
    if (tok.value === "import" && next?.value === ".") {
      if (tokens[k + 2]?.value === "meta" && tokens[k + 3]?.value === "." && tokens[k + 4]?.value === "vitest") block(tok, "import.meta.vitest");
      continue;
    }
    if (tok.value === "import" || (tok.value === "export" && tokens.slice(k + 1, k + 40).some((t, i, a) => t.value === "from" && a[i + 1]?.type === "str"))) {
      // Static imports and re-exports: default, named (with `as`), namespace, and side-effect only.
      let j = k + 1;
      const typeOnly = tokens[j]?.value === "type" && (tokens[j + 1]?.type === "id" || tokens[j + 1]?.value === "{" || tokens[j + 1]?.value === "*")
        && tokens[j + 1]?.value !== "from";
      const specifiers: { imported: string; local: string }[] = [];
      const locals: string[] = [];
      let namespace = false;
      let defaultImport = false;
      let braces = false;
      for (; j < tokens.length && tokens[j]!.type !== "str"; j++) {
        skip.add(j);
        const t = tokens[j]!;
        if (t.value === "from" && t.type === "id" && tokens[j + 1]?.type === "str") continue;
        if (t.value === "{") braces = true;
        else if (t.value === "}") braces = false;
        else if (t.value === "*") namespace = true;
        else if (t.type === "id" && t.value !== "as" && t.value !== "type" && tokens[j - 1]?.value !== "as" && t.value !== "from") {
          if (tokens[j - 1]?.value === "type" && braces) continue; // { type X }
          const local = tokens[j + 1]?.value === "as" ? tokens[j + 2]?.value ?? t.value : t.value;
          locals.push(local);
          if (braces) specifiers.push({ imported: t.value, local });
          else if (!namespace && tok.value === "import") defaultImport = true;
        }
        if (t.value === ";") break;
      }
      const module = tokens[j]?.type === "str" ? tokens[j]!.value : "";
      skip.add(j);
      if (RUNNER_MODULES.has(module)) for (let i = k; i <= j; i++) runnerImports.add(i);
      if (typeOnly || !module) continue;
      if (RUNNER_MODULES.has(module) && tok.value === "import") {
        importsRunner = true;
        // `v.it(…)` and `t(…)` for `test as t` register tests the scan does not read.
        if (namespace || defaultImport) block(tok, `namespace or default import of ${module}`);
        for (const { imported: name, local } of specifiers) {
          if (globals.has(name) && local !== name) block(tok, `${name} imported as ${local}`);
          imported.add(local);
          if (globals.has(name)) importedApi.add(local);
          if (RUNNER_NAMESPACES.has(name)) namespaces.add(local);
        }
      } else {
        importOf(tok, module);
        if (!isBuiltin(module) && !RUNNER_MODULES.has(module) && tok.value === "import") {
          if (j === k + 1) registering ??= { line: tok.line, reason: `side-effect import of ${module}` };
          // `* as name`: the loop above skips a name after `as`.
          if (namespace) locals.push(tokens[j - 2]!.value);
          for (const local of locals) foreign.add(local);
        }
      }
      continue;
    }
  }

  const runner = importsRunner ? imported : globals;
  const runnerApi = importsRunner ? importedApi : globals;
  const syntax = syntaxOf(tokens, typed);
  const types = typed && namespaces.size > 0 ? typePositions(syntax) : undefined;
  const reaches = (name: string): boolean => globals.has(name) || runner.has(name);
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k]!;
    if (tok.type !== "id" || skip.has(k)) continue;
    const previous = tokens[k - 1]?.value;
    const next = tokens[k + 1]?.value;
    // A `.` before the name makes it a member (`dom.window`), but `...window` spreads the global object itself.
    if (GLOBAL_OBJECTS.has(tok.value) && (previous !== "." || isSpread(tokens, k))) {
      // `globalThis.it`, `globalThis["it"]`, and the global object as a value (`const { it } = globalThis`).
      if (next === "." ? reaches(tokens[k + 2]?.value ?? "") : !harmlessGlobalUse(syntax, k, reaches, runnerImports)) {
        block(tok, `${tok.value} access to the runner`);
      }
      continue;
    }
    if (!runner.has(tok.value) || previous === ".") continue;
    // An object key (`{ test: 1 }`, a type literal), not the binding.
    if (next === ":" && (previous === "{" || previous === "," || previous === ";")) continue;
    const api = runnerApi.has(tok.value);
    // A type (`as jest.Mock`), not the object. `typeof jest.fn` names the value, so it is checked like one.
    if (types?.has(k) && namespaces.has(tok.value) && next === "." && tokens[k + 2]?.type === "id" && previous !== "typeof") continue;
    let j = k + 1;
    let called = false;
    let reason: string | undefined;
    while (j < tokens.length) {
      const t = tokens[j]!;
      if (t.value === "." && tokens[j + 1]?.type === "id") {
        const modifier = tokens[j + 1]!.value;
        if (INVOKE.has(modifier)) reason = `${tok.value}.${modifier}`;
        else if (api && !TEST_API.has(modifier)) reason = `${tok.value}.${modifier}`;
        else if (api && modifier === "extend") reason = `${tok.value}.extend`;
        j += 2;
      } else if (t.value === "<") {
        // Type arguments of a call: `vi.fn<() => number>()`, `it.each<Row>(rows)(…)`.
        const end = !api ? typeArguments(tokens, j) : typed ? testTypeArguments(tokens, j) : -1;
        if (end < 0) break;
        j = end + 1;
      } else if (t.value === "(") {
        if (tokens[j + 1]?.value === "." && tokens[j + 2]?.value === "." && tokens[j + 3]?.value === ".") reason ??= `${tok.value}(...spread)`;
        called = true;
        const end = matchingParen(tokens, j);
        if (end < 0) break;
        j = end + 1;
        // Only `.each(…)(…)`-style chains continue; anything else is the call's result.
        if (!(tokens[j]?.value === "(" || (tokens[j]?.value === "." && api))) break;
      } else {
        break;
      }
    }
    if (reason) block(tok, reason);
    else if (!called) block(tok, `${tok.value} used as a value${next ? ` before "${next}"` : ""}`);
  }
  return {
    ...(blocked ? { blocked } : {}), ...(external ? { external } : {}), ...(importsRunner ? { names: imported } : {}),
    findRegistering: () => registering ?? registeringUse(syntax, foreign, loads, skip),
  };
}

/**
 * Adds to `names` what the result of the dynamic import or CommonJS require at `k` is assigned to (`const x = …`,
 * `const { x } = await …`); `false` when the result is used in any other way.
 */
function loadedNames(tokens: Token[], k: number, names: Set<string>): boolean {
  const at = isKeyword(tokens, k - 1, AWAIT) ? k - 2 : k - 1;
  if (!isPunct(tokens[at], "=")) return false;
  if (tokens[at - 1]?.type === "id") {
    names.add(tokens[at - 1]!.value);
    return true;
  }
  if (!isPunct(tokens[at - 1], "}")) return false;
  for (let i = at - 2; i >= 0 && !isPunct(tokens[i], "{"); i--) {
    if (tokens[i]!.type === "id" && !isPunct(tokens[i + 1], ":")) names.add(tokens[i]!.value);
  }
  return true;
}

const AWAIT = new Set(["await"]);
const AWAIT_OR_NEW = new Set(["await", "new"]);
const DECLARATION_PREFIX = new Set(["async", "export", "default"]);
/** The runner's functions, besides the tests, whose arguments register no test: a hook's callback runs after collection. */
const HOOKS = new Set(["beforeAll", "beforeEach", "afterAll", "afterEach", "onTestFinished", "onTestFailed", "expect"]);

/**
 * Rule C (issue #203): the first place where a name of another module (`names`) may register tests while the file is
 * collected, or where such a module is loaded without a name (`loads`). Tests are registered during collection only, so
 * a name in these places registers none:
 * - the arguments of a test, a hook, `expect` or `jest` / `vi`, and the table of `.each` / `.for`;
 * - the body of a function declared under a name (`function setup() {…}`, `const setup = () => …`) that is used in
 *   such places only.
 * Elsewhere a name is refused when it is called (`shared()`, `helpers.shared()`, `(0, shared)()`) and the result is not
 * kept (see `keepsResult`; in a class field it never is), and when it is handed to a suite or to a call whose result is
 * not kept (`describe("x", shared)`, `describe.each(rows)("x %s", shared)`, `list.forEach(shared)`). Names are not followed into variables (`const run = shared`), and an imported function that
 * registers tests and whose result is kept is not seen (documented limits).
 */
function registeringUse(syntax: Syntax, names: ReadonlySet<string>, loads: ReadonlySet<number>, skip: ReadonlySet<number>): JsScan["registering"] {
  const { tokens, partner, parent } = syntax;
  const functions = localFunctions(syntax);
  const fields = classFields(syntax);
  const byName = new Map<string, number[]>();
  functions.forEach(({ name }, i) => {
    const same = byName.get(name);
    if (same) same.push(i);
    else byName.set(name, [i]);
  });
  const declared = new Set(functions.map((f) => f.at));
  const starts = new Map(functions.map((f, i) => [f.start, i]));
  // Per local function, and last for the code outside all of them: the local functions named there, and the sites found.
  const uses = [...functions, undefined].map(() => new Set<string>());
  const sites = [...functions, undefined].map((): number[] => []);
  const outside = functions.length;
  const open: number[] = [];
  let inert = -1; // the end of the argument list being skipped
  const tables = new Map<number, number>();
  for (let k = 0; k < tokens.length; k++) {
    while (open.length && functions[open[open.length - 1]!]!.end < k) open.pop();
    const starting = starts.get(k);
    if (starting !== undefined) open.push(starting);
    if (k <= inert) continue;
    const table = tables.get(k);
    if (table !== undefined) {
      inert = table;
      continue;
    }
    const tok = tokens[k]!;
    if (tok.type !== "id" || skip.has(k) || (isPunct(tokens[k - 1], ".") && !isSpread(tokens, k))) continue;
    const owner = open[open.length - 1] ?? outside;
    if (loads.has(k)) sites[owner]!.push(k);
    if (names.has(tok.value)) {
      if (mayRegister(k)) sites[owner]!.push(k);
      continue;
    }
    const suite = SUITES.has(tok.value) || tok.value === "xdescribe";
    if (suite || TESTS.has(tok.value) || ALWAYS_SKIPPED.has(tok.value) || HOOKS.has(tok.value) || RUNNER_NAMESPACES.has(tok.value)) {
      const { calls } = readChain(syntax, k);
      // A suite's own callback runs during collection; what comes before it (a table, a condition) is a value.
      for (const at of suite ? calls.slice(0, -1) : calls) tables.set(at, partner.get(at)!);
      continue;
    }
    if (byName.has(tok.value) && !declared.has(k)) uses[owner]!.add(tok.value);
  }
  // The functions reached from the code that runs during collection.
  const reached = new Set([outside]);
  const named = new Set<string>();
  for (const owner of reached) {
    for (const name of uses[owner]!) {
      if (named.has(name)) continue;
      named.add(name);
      for (const i of byName.get(name)!) reached.add(i);
    }
  }
  const first = [...reached].map((owner) => sites[owner]![0] ?? Infinity).sort((a, b) => a - b)[0]!;
  const tok = tokens[first];
  return tok && { line: tok.line, reason: `${tok.value} of another module may register tests` };

  function mayRegister(k: number): boolean {
    const kept = (at: number): boolean => !fields.has(parent[at]!) && keepsResult(syntax, at);
    let at = k;
    let chain = readChain(syntax, k);
    for (;;) {
      if (chain.called) return !kept(at);
      const list = parent[at]!;
      if (!isPunct(tokens[list], "(") || isParameters(syntax, list)) return false;
      if (!isGroup(syntax, list)) break;
      // `(shared)()`, `(0, shared)()`, `(shared as Fn)()`: what is called may be the name, so the group stands for it.
      at = list;
      chain = readChain(syntax, partner.get(list)!);
    }
    const list = parent[at]!;
    if (tokens[list - 1]?.type === "id" ? !isArgumentList(syntax, list) : isPunct(tokens[partner.get(list)! + 1], "{")) return false;
    const callee = calleeStart(syntax, list);
    if (SUITES.has(tokens[callee]?.value ?? "")) {
      // A suite's first argument is its title; anything after it may be the callback.
      let i = list + 1;
      while (i < at && !isPunct(tokens[i], ",")) i = CLOSE[tokens[i]!.value] && tokens[i]!.type === "punct" ? partner.get(i)! + 1 : i + 1;
      return i < at;
    }
    const argument = (at - 1 === list || isPunct(tokens[at - 1], ",")) &&
      (isPunct(tokens[chain.end + 1], ",") || isPunct(tokens[chain.end + 1], ")") || isCast(tokens, chain.end + 1));
    return argument && !kept(callee);
  }
}

/** Whether the `(` at `open` opens a function's parameters: `isParameterList`, or those of an arrow with a return type. */
function isParameters(syntax: Syntax, open: number): boolean {
  const { tokens, partner } = syntax;
  const after = partner.get(open)! + 1;
  return isParameterList(syntax, open) || (isPunct(tokens[after], ":") && isArrow(tokens, typeEnd(syntax, after + 1)));
}

/**
 * The brackets whose direct content runs when a class is declared or constructed, not in a method (issue #203): a class
 * body, and any bracket in it but a function's body. `x = shared()` there keeps the result in a field nobody asked for,
 * and `new A()` may be a statement, so no result counts as kept.
 */
function classFields({ tokens, partner, parent }: Syntax): Set<number> {
  const bodies = new Set<number>();
  for (let k = 0; k < tokens.length; k++) {
    if (!isKeyword(tokens, k, CLASS)) continue;
    // The body is the first `{` after the heading's names; one inside type arguments follows `<`, `,`, `:`, `=>`…
    for (let i = k + 1; i < tokens.length && !isPunct(tokens[i], ";") && !isKeyword(tokens, i, CLASS); i++) {
      const tok = tokens[i]!;
      if (tok.type !== "punct") continue;
      if (tok.value === ")" || tok.value === "]" || tok.value === "}") break;
      const before = tokens[i - 1]!;
      if (tok.value === "{" && (before.type === "id" || isPunct(before, ")") || isPunct(before, "]") || isPunct(before, "}") ||
          (isPunct(before, ">") && !isPunct(tokens[i - 2], "=")))) {
        bodies.add(i);
        break;
      }
      if (CLOSE[tok.value]) i = partner.get(i) ?? tokens.length;
    }
  }
  const fields = new Set<number>();
  if (bodies.size === 0) return fields;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k]!;
    if (tok.type !== "punct" || !CLOSE[tok.value]) continue;
    const before = tokens[k - 1];
    // A function's body, a static block or a nested block: after `)`, `=>` or a word (a return type, `static`).
    const block = tok.value === "{" && (before?.type === "id" || [")", ">", "]", "}"].some((value) => isPunct(before, value)));
    if (bodies.has(k) || (!block && fields.has(parent[k]!))) fields.add(k);
  }
  return fields;
}

const CLASS = new Set(["class"]);

/** Follows `name.member!?.member<T>(…)[…]` from the name at `k`: the `(` of each call, and whether anything is called. */
function readChain({ tokens, partner }: Syntax, k: number): { calls: number[]; called: boolean; end: number } {
  const calls: number[] = [];
  let i = k + 1;
  for (;;) {
    if (isPunct(tokens[i], "!") && [".", "(", "["].includes(tokens[i + 1]?.value ?? "")) i++;
    else if (isPunct(tokens[i], "?") && isPunct(tokens[i + 1], ".")) i += tokens[i + 2]?.type === "id" ? 3 : 2;
    else if (isPunct(tokens[i], ".") && tokens[i + 1]?.type === "id") i += 2;
    else if (isPunct(tokens[i], "[")) i = partner.get(i)! + 1;
    else if (isPunct(tokens[i], "(")) {
      calls.push(i);
      i = partner.get(i)! + 1;
    } else {
      const end = isPunct(tokens[i], "<") ? typeArguments(tokens, i) : -1;
      // A template literal directly after the chain is a call too (`name\`…\``).
      if (end < 0) return { calls, called: calls.length > 0 || tokens[i]?.template !== undefined, end: i - 1 };
      i = end + 1;
    }
  }
}

/** The first token of the callee whose argument list opens at `open`. */
function calleeStart({ tokens, partner }: Syntax, open: number): number {
  let i = open - 1;
  for (;;) {
    const tok = tokens[i];
    if (isPunct(tok, ")") || isPunct(tok, "]")) i = partner.get(i)! - 1;
    else if (tok?.type === "id" && isPunct(tokens[i - 1], ".") && !isSpread(tokens, i)) {
      i -= 2;
      if (isPunct(tokens[i], "?") || isPunct(tokens[i], "!")) i--;
    } else return tok?.type === "id" ? i : i + 1;
  }
}

/** Whether the `(` at `open` opens the arguments of a call, not a group, a statement's head or a parameter list. */
function isArgumentList(syntax: Syntax, open: number): boolean {
  const { tokens, partner } = syntax;
  if (!isPunct(tokens[open], "(") || isParameterList(syntax, open) || isPunct(tokens[partner.get(open)! + 1], "{")) return false;
  const before = tokens[open - 1];
  return before?.type === "id" ? !OPERAND_FOLLOWS.has(before.value) || isPunct(tokens[open - 2], ".") : isPunct(before, "]");
}

/**
 * Whether the result of the call that starts at `k` surely goes somewhere: it is assigned, an element of an array, the
 * value of an object's key, spread, an argument of another call or a template literal's substitution. A function that registers
 * tests is called for that, not for its result. Anything else (a statement, `=> shared()`, `return shared()`,
 * `ok && shared()`) is `false`.
 */
function keepsResult(syntax: Syntax, k: number): boolean {
  const { tokens, parent } = syntax;
  let at = k - 1;
  while (isKeyword(tokens, at, AWAIT_OR_NEW)) at--;
  const tok = tokens[at];
  if (!tok) return false;
  if (tok.template || isSpread(tokens, at + 1)) return true;
  if (isPunct(tok, "=") || isPunct(tok, "[")) return true;
  if (isPunct(tok, "(")) return isArgumentList(syntax, at);
  if (isPunct(tok, ",")) return isPunct(tokens[parent[at]!], "[") || isArgumentList(syntax, parent[at]!);
  return isPunct(tok, ":") && isPunct(tokens[parent[at]!], "{") && (isPunct(tokens[at - 2], "{") || isPunct(tokens[at - 2], ",")) &&
    (tokens[at - 1]!.type === "str" || !OPERAND_FOLLOWS.has(tokens[at - 1]!.value));
}

/** A function declared under a name: the name's index, and the first and last token of the part of its body surely read. */
interface LocalFunction { name: string; at: number; start: number; end: number }

/**
 * The functions of a file that run only when their name is used: `function setup() {…}` as a statement, and
 * `const setup = () => …` or `const setup = function () {…}`. Any other function (a callback, a method) is not listed.
 */
function localFunctions(syntax: Syntax): LocalFunction[] {
  const { tokens, partner } = syntax;
  const found: LocalFunction[] = [];
  // The index after a parameter list, with its type parameters before and the return type after it, or `-1`.
  const afterParameters = (k: number): number => {
    const open = isPunct(tokens[k], "<") ? typeListClose(tokens, k) + 1 : k;
    if (!isPunct(tokens[open], "(")) return -1;
    const after = partner.get(open)! + 1;
    return isPunct(tokens[after], ":") ? typeEnd(syntax, after + 1) : after;
  };
  const add = (at: number, start: number, end: number): void => {
    found.push({ name: tokens[at]!.value, at, start, end });
  };
  for (let k = 0; k < tokens.length; k++) {
    if (isKeyword(tokens, k, FUNCTION)) {
      const at = isPunct(tokens[k + 1], "*") ? k + 2 : k + 1;
      let first = k;
      while (isKeyword(tokens, first - 1, DECLARATION_PREFIX)) first--;
      const before = tokens[first - 1];
      const statement = !before || [";", "{", "}"].some((value) => isPunct(before, value)) || startsStatement(tokens, first, undefined);
      const body = tokens[at]?.type === "id" && statement ? afterParameters(at + 1) : -1;
      if (isPunct(tokens[body], "{")) add(at, body, partner.get(body)!);
    } else if (isDeclarator(tokens, k) && tokens[k + 1]?.type === "id" && isPunct(tokens[k + 2], "=")) {
      let i = isKeyword(tokens, k + 3, ASYNC) && !isArrow(tokens, k + 4) ? k + 4 : k + 3;
      if (isKeyword(tokens, i, FUNCTION)) {
        if (isPunct(tokens[i + 1], "*")) i++;
        const body = afterParameters(tokens[i + 1]?.type === "id" ? i + 2 : i + 1);
        // Not `function () {…}()`, which runs at once.
        if (isPunct(tokens[body], "{") && !isPunct(tokens[partner.get(body)! + 1], "(") && !isPunct(tokens[partner.get(body)! + 1], ".")) add(k + 1, body, partner.get(body)!);
        continue;
      }
      const arrow = tokens[i]?.type === "id" ? i + 1 : afterParameters(i);
      if (arrow < 0 || !isArrow(tokens, arrow)) continue;
      const body = arrow + 2;
      if (isPunct(tokens[body], "{") || isPunct(tokens[body], "(")) add(k + 1, body, partner.get(body)!);
      else if (tokens[body]?.type === "id") {
        let root = body;
        while (isKeyword(tokens, root, AWAIT_OR_NEW)) root++;
        if (tokens[root]?.type === "id") add(k + 1, body, readChain(syntax, root).end);
      }
    }
  }
  return found;
}

const ASYNC = new Set(["async"]);

/** The most tokens `typeArguments` reads, so that a file full of unclosed `<` stays linear to scan. */
const TYPE_ARGUMENTS_MAX = 1000;

/**
 * Rule A: the index of the `>` that closes a list of type arguments opening at `open`, or `-1`. A list is read only
 * when it cannot be mistaken for a comparison: the `<` directly follows a name (no space or comment), the closing
 * `>` is directly followed by `(`, every bracket inside pairs up (a `>` closes only a `<`, `=>` is an arrow), and
 * it holds only names, quoted strings and `, | & : ? . [ ] { } ( ) < > =>` (`;` only inside `{…}`); at most
 * `TYPE_ARGUMENTS_MAX` tokens. Anything else (an operator, `=`, a template literal, a space) returns `-1`. Runner
 * names inside the list are still checked on their own: this only decides how the name before `<` is used.
 */
function typeArguments(tokens: Token[], open: number): number {
  if (!tokens[open]?.joined) return -1;
  const end = typeListClose(tokens, open);
  return end >= 0 && tokens[end + 1]?.value === "(" && tokens[end + 1]!.joined ? end : -1;
}

/** The index of the `>` that closes the list of types opening with the `<` at `open`, or `-1`: see `typeArguments`. */
function typeListClose(tokens: Token[], open: number): number {
  const stack: string[] = [];
  const last = Math.min(tokens.length, open + TYPE_ARGUMENTS_MAX);
  for (let i = open; i < last; i++) {
    const t = tokens[i]!;
    if (t.type === "id") continue;
    if (t.type === "str") {
      if (t.quoted !== true) return -1;
      continue;
    }
    const v = t.value;
    if (v === "<" || v === "(" || v === "[" || v === "{") stack.push(v);
    else if (v === ")" || v === "]" || v === "}") {
      if (stack.pop() !== { ")": "(", "]": "[", "}": "{" }[v]) return -1;
    } else if (v === "=") {
      if (tokens[i + 1]?.value !== ">") return -1;
      i++; // `=>`
    } else if (v === ">") {
      if (stack.pop() !== "<") return -1;
      if (stack.length === 0) return i;
    } else if (v === ";") {
      if (stack[stack.length - 1] !== "{") return -1;
    } else if (![",", "|", "&", ":", "?", "."].includes(v)) {
      return -1;
    }
  }
  return -1;
}

/**
 * The index of the `>` that closes type arguments opening at `open` in the chain of a test or suite call (issue #198),
 * or `-1`: a list `typeArguments` reads, directly after the function itself (`it<Ctx>(…)`) or after a member that
 * takes a table or a title (`it.each<Row>(…)`). `runnerUse` and `testsIn` both use it, so a file is no longer blocked
 * exactly when the test is read.
 */
function testTypeArguments(tokens: Token[], open: number): number {
  if (tokens[open - 2]?.value === "." && !TYPED_TEST_API.has(tokens[open - 1]!.value)) return -1;
  return typeArguments(tokens, open);
}

/** The names of the global object rule B follows. */
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window"]);
/** Properties of the global object that are, or return, the global object again (in a browser-like environment too). */
const GLOBAL_SELF = new Set([...GLOBAL_OBJECTS, "self", "frames", "parent", "top", "valueOf"]);
/** The runner's namespace objects: no member of theirs registers a test. */
const RUNNER_NAMESPACES = new Set(["jest", "vi"]);
const DECLARES = new Set(["let", "const", "var"]);
const FUNCTION = new Set(["function"]);
const TYPEOF = new Set(["typeof"]);
const DELETE_OR_TYPEOF = new Set(["delete", "typeof"]);
/** Keywords directly before a `(` that opens a group. Not `of`, which may be a function's name. */
const GROUP_AFTER = new Set([
  "return", "typeof", "case", "do", "else", "in", "new", "delete", "void", "throw", "instanceof", "yield", "await", "default",
]);
/** Punctuation directly before a `(` that opens a group; `!`, `.`, `>`, `)` and `}` are decided in `isGroup`. */
const GROUP_AFTER_PUNCT = new Set(["=", "(", ",", "[", "{", ";", ":", "?", "&", "|", "+", "-", "*", "/", "%", "^", "~", "<"]);
/** Statement heads: `if (…)` is followed by a statement, not by a call's argument list. */
const STATEMENT_HEADS = new Set(["if", "for", "while", "with", "switch", "catch"]);
const BLOCK_AFTER = new Set(["else", "try", "finally", "catch", "do"]);
/** Operators a type may start with. */
const TYPE_PREFIX = new Set(["keyof", "typeof", "readonly", "unique"]);

/** The tokens with their brackets paired. The tokenizer faults on an unpaired bracket, so every file read has a full map. */
interface Syntax {
  tokens: Token[];
  typed: boolean;
  /** The index of the bracket that pairs with the `(`, `[`, `{` or closing bracket at an index. */
  partner: Map<number, number>;
  /** The index of the innermost bracket open around each token; `-1` at the top level. */
  parent: number[];
  /** The index of the first token after each template literal: no expression or type inside one goes on there. */
  afterTemplate: Set<number>;
}

function syntaxOf(tokens: Token[], typed: boolean): Syntax {
  const partner = new Map<number, number>();
  const parent: number[] = [];
  const afterTemplate = new Set<number>();
  const open: number[] = [];
  tokens.forEach((tok, k) => {
    const closes = tok.type === "punct" && (tok.value === ")" || tok.value === "]" || tok.value === "}");
    if (closes) {
      const at = open.pop();
      if (at !== undefined) partner.set(at, k).set(k, at);
    }
    parent.push(open[open.length - 1] ?? -1);
    if (tok.type === "punct" && CLOSE[tok.value]) open.push(k);
    if (tok.template?.end !== undefined) afterTemplate.add(tok.template.end);
  });
  return { tokens, typed, partner, parent, afterTemplate };
}

const isPunct = (tok: Token | undefined, value: string): boolean => tok?.type === "punct" && tok.value === value;
const isArrow = (tokens: Token[], k: number): boolean => isPunct(tokens[k], "=") && isPunct(tokens[k + 1], ">");

/** Whether `...` directly precedes token `k`. */
function isSpread(tokens: Token[], k: number): boolean {
  return isPunct(tokens[k - 1], ".") && isPunct(tokens[k - 2], ".") && isPunct(tokens[k - 3], ".");
}

/** A keyword, not a property spelled like one (`x.return`). */
function isKeyword(tokens: Token[], k: number, words: ReadonlySet<string>): boolean {
  return tokens[k]?.type === "id" && words.has(tokens[k]!.value) && !isPunct(tokens[k - 1], ".");
}

/** Whether `let`, `const` or `var` at `k` declares what follows it on its line; after `as const`, a line break follows. */
function isDeclarator(tokens: Token[], k: number): boolean {
  return isKeyword(tokens, k, DECLARES) && tokens[k + 1]?.line === tokens[k]!.line;
}

/**
 * Rule B (issue #201): whether the global object named at `k`, with no `.` directly after it, is used in a way that
 * cannot reach a test function. Only these uses are; any other one blocks the file, as before:
 * - the name is not the global object: `declaresName`. No scope is tracked, so every other use of the name in the
 *   file is still read as the global object;
 * - `typeof window` with nothing read from the result;
 * - the first argument of `jest.spyOn` / `vi.spyOn` before a string literal that names another property;
 * - in a TypeScript file, a member with another literal name read through a cast in parentheses (`castMember`).
 */
function harmlessGlobalUse(syntax: Syntax, k: number, reaches: (name: string) => boolean, runnerImports: ReadonlySet<number>): boolean {
  const { tokens } = syntax;
  return declaresName(syntax, k) ||
    (isKeyword(tokens, k - 1, TYPEOF) && operandEnds(tokens, k + 1)) ||
    spiesOnProperty(tokens, k, reaches, runnerImports) ||
    castMember(syntax, k, reaches);
}

/** Whether the operand of `typeof` ends before `k`: no computed access, call, optional chain, non-null `!` or template. */
function operandEnds(tokens: Token[], k: number): boolean {
  const tok = tokens[k];
  if (!tok) return true;
  if (tok.type === "str") return false;
  if (isPunct(tok, "!")) return isPunct(tokens[k + 1], "="); // `!==`
  if (isPunct(tok, "?")) return !isPunct(tokens[k + 1], ".");
  return !(isPunct(tok, ".") || isPunct(tok, "[") || isPunct(tok, "("));
}

/**
 * Whether the name at `k` is only declared or used as a key there, so it is no use of the global object: a variable
 * (`const window = …`), an object key or an annotated member or parameter (`{ window: 30 }`, `(window?: Window)`), a
 * parameter of an arrow function or of a `function` (`(window) => …`, `window => …`), or a name in a destructuring
 * pattern of a declaration or such a parameter (`const { window } = dom`). A default value is an expression.
 */
function declaresName(syntax: Syntax, k: number): boolean {
  const { tokens, partner, parent } = syntax;
  const prev = tokens[k - 1];
  if (isDeclarator(tokens, k - 1) || isArrow(tokens, k + 1)) return true;
  const first = isPunct(prev, "(") || isPunct(prev, "{") || isPunct(prev, ",");
  const annotated = isPunct(tokens[k + 1], ":") || (isPunct(tokens[k + 1], "?") && isPunct(tokens[k + 2], ":"));
  if (annotated && (first || isPunct(prev, ";"))) return true;
  if (!first) return false;
  const open = parent[k]!;
  if (isParameterList(syntax, open)) return true;
  if (!isPunct(tokens[open], "{") || partner.get(open) === undefined) return false;
  const beforePattern = tokens[open - 1];
  return isDeclarator(tokens, open - 1) ||
    ((isPunct(beforePattern, "(") || isPunct(beforePattern, ",")) && isParameterList(syntax, parent[open]!));
}

/** Whether the bracket at `open` opens the parameters of an arrow function without a return type, or of a `function`. */
function isParameterList({ tokens, partner }: Syntax, open: number): boolean {
  if (!isPunct(tokens[open], "(")) return false;
  const named = tokens[open - 1]?.type === "id" && !isKeyword(tokens, open - 1, FUNCTION) ? open - 2 : open - 1;
  return isArrow(tokens, partner.get(open)! + 1) || isKeyword(tokens, named, FUNCTION);
}

/**
 * Whether the name at `k` is the first argument of `jest.spyOn(…)` or `vi.spyOn(…)` and the second is a whole string
 * literal that names neither a runner function nor the global object again. `jest` and `vi` count only when the file
 * uses each of them as the runner's object: every occurrence outside an import from the runner is followed by `.`
 * (or is a key), so no local or foreign binding of that name exists.
 */
function spiesOnProperty(tokens: Token[], k: number, reaches: (name: string) => boolean, runnerImports: ReadonlySet<number>): boolean {
  const namespace = tokens[k - 4];
  if (!isPunct(tokens[k - 1], "(") || tokens[k - 2]?.value !== "spyOn" || !isPunct(tokens[k - 3], ".")) return false;
  if (!isKeyword(tokens, k - 4, RUNNER_NAMESPACES)) return false;
  const name = tokens[k + 2];
  if (!isPunct(tokens[k + 1], ",") || name?.quoted !== true || reaches(name.value) || GLOBAL_SELF.has(name.value)) return false;
  if (!isPunct(tokens[k + 3], ",") && !isPunct(tokens[k + 3], ")")) return false;
  return tokens.every((tok, i) => tok.type !== "id" || tok.value !== namespace!.value || runnerImports.has(i) ||
    isPunct(tokens[i + 1], ".") || (isPunct(tokens[i - 1], ".") && !isSpread(tokens, i)) ||
    (isPunct(tokens[i + 1], ":") && (isPunct(tokens[i - 1], "{") || isPunct(tokens[i - 1], ","))));
}

/**
 * Whether the global object at `k` is cast in parentheses that hold nothing else (`(globalThis as T)`, also nested:
 * `((window as unknown) as T)`) and only a member with a literal name is read from it, or written. A name that leads to
 * the global object again (`(globalThis as any).window`) is read on: it needs such a member itself, or is only
 * assigned to, deleted or the operand of `typeof`.
 */
function castMember(syntax: Syntax, k: number, reaches: (name: string) => boolean): boolean {
  const { tokens, typed, partner } = syntax;
  if (!typed) return false;
  let start = k;
  let end = k; // the last token of the operand read so far
  while (isCast(tokens, end + 1)) {
    let after = end + 1;
    while (isCast(tokens, after)) {
      after = typeEnd(syntax, after + 1);
      if (after < 0) return false;
    }
    if (!isPunct(tokens[start - 1], "(") || partner.get(start - 1) !== after) return false;
    start--;
    end = after;
  }
  if (start === k || !isGroup(syntax, start)) return false;
  while (isPunct(tokens[end + 1], ".") && tokens[end + 2]?.type === "id") {
    const name = tokens[end + 2]!.value;
    if (reaches(name)) return false;
    if (!GLOBAL_SELF.has(name)) return true;
    end += 2;
  }
  if (isPunct(tokens[end + 1], "=") && !isPunct(tokens[end + 2], "=")) return true;
  return isKeyword(tokens, start - 1, DELETE_OR_TYPEOF) && operandEnds(tokens, end + 1);
}

/** Whether `as` or `satisfies` at `k` goes on with the expression before it: TypeScript wants it on the same line. */
function isCast(tokens: Token[], k: number): boolean {
  const tok = tokens[k];
  return tok?.type === "id" && (tok.value === "as" || tok.value === "satisfies") && tokens[k - 1]?.line === tok.line;
}

/**
 * Whether the `(` at `open` surely groups an expression. The `(` of a call (`f(window as any)`, also after `?.`, `!`,
 * type arguments or a line break) passes its content on, so anything not listed here is `false`.
 */
function isGroup(syntax: Syntax, open: number): boolean {
  const { tokens, partner, afterTemplate } = syntax;
  if (open === 0) return true;
  if (afterTemplate.has(open)) return false; // a tagged template's result is called
  const prev = tokens[open - 1]!;
  if (prev.template) return true; // the start of a `${…}` substitution
  if (prev.type === "id") return isKeyword(tokens, open - 1, GROUP_AFTER);
  if (prev.type !== "punct") return prev.quoted === true; // no string can be called (`import './a'` without a `;`)
  if (prev.value === ".") return isSpread(tokens, open);
  if (prev.value === ">") return isPunct(tokens[open - 2], "="); // `=> (…)`
  if (prev.value === "!") return isGroup(syntax, open - 1); // prefix `!`, not `x!(…)`
  if (prev.value === ")") return isKeyword(tokens, partner.get(open - 1)! - 1, STATEMENT_HEADS);
  if (prev.value === "}") {
    // A block, not a function expression that is called: `if (…) {}`, `else {}`, `=> {}`.
    const head = partner.get(open - 1)! - 1;
    return isKeyword(tokens, head, BLOCK_AFTER) || (isPunct(tokens[head], ">") && isPunct(tokens[head - 1], "=")) ||
      (isPunct(tokens[head], ")") && isKeyword(tokens, partner.get(head)! - 1, STATEMENT_HEADS));
  }
  return GROUP_AFTER_PUNCT.has(prev.value);
}

/**
 * The index after the type that starts at `start`, or `-1` when it is not read. A type is names (`a.B`), string
 * literals, `{…}`, `[…]`, `(…)`, `(…) => T`, with type arguments, `[]` and `['key']` after them, joined by `|` and `&`.
 * It ends as early as it may: what follows is read as code, where a runner name blocks.
 */
function typeEnd({ tokens, partner, afterTemplate }: Syntax, start: number): number {
  // Nothing goes on past the end of a template literal that began before the type.
  const at = (k: number, value: string): boolean => isPunct(tokens[k], value) && !afterTemplate.has(k);
  let i = start;
  if (at(i, "|") || at(i, "&")) i++;
  for (;;) {
    while (isKeyword(tokens, i, TYPE_PREFIX)) i++;
    const tok = tokens[i];
    if (tok?.type === "id") {
      i++;
      while (at(i, ".") && tokens[i + 1]?.type === "id") i += 2;
      if (at(i, "<") && tokens[i]!.line === tokens[i - 1]!.line) {
        const close = typeListClose(tokens, i);
        if (close < 0) return -1;
        i = close + 1;
      }
    } else if (tok?.quoted === true) {
      i++;
    } else if (at(i, "(") || at(i, "{") || at(i, "[")) {
      const parameters = at(i, "(");
      i = partner.get(i)! + 1;
      if (parameters && isArrow(tokens, i)) {
        i += 2;
        continue; // the type the function returns
      }
    } else {
      return -1;
    }
    while (at(i, "[") && tokens[i]!.line === tokens[i - 1]!.line) {
      const close = tokens[i + 1]?.quoted === true ? i + 2 : i + 1;
      if (!isPunct(tokens[close], "]")) break;
      i = close + 1;
    }
    // `|` and `&` join types; `||` and `&&` are operators on the expression before.
    const joins = (at(i, "|") || at(i, "&")) && !isPunct(tokens[i + 1], "|") && !isPunct(tokens[i + 1], "&");
    if (!joins) return i;
    i++;
  }
}

/**
 * Rule A (issue #201): the tokens of a TypeScript file that are surely in a type: after `as` / `satisfies`, in the
 * annotation of a variable or a parameter, in a type alias or an interface, and in the type arguments of a call. A name
 * there is erased before the file runs. Any other position (a return type, a class field, `<T>x`) is not listed, so a
 * runner name in it blocks as before. `{ load: jest.Mock }` is an object type only inside one of these.
 */
function typePositions(syntax: Syntax): Set<number> {
  const { tokens, partner } = syntax;
  const types = new Set<number>();
  for (let k = 0; k < tokens.length; k++) {
    const start = typeAnchor(syntax, k);
    if (start < 0) continue;
    const opening = tokens[start]!;
    const end = isPunct(opening, "<") ? typeArguments(tokens, start)
      : tokens[k]!.value === "interface" ? partner.get(start)!
      : typeEnd(syntax, start);
    if (end <= start) continue;
    for (let i = start; i < end; i++) types.add(i);
    k = end - 1;
  }
  return types;
}

/** The index where a type starts because of token `k`, or `-1`; see `typePositions`. */
function typeAnchor(syntax: Syntax, k: number): number {
  const { tokens, partner, parent } = syntax;
  const tok = tokens[k]!;
  const prev = tokens[k - 1];
  if (isCast(tokens, k)) {
    // `x as T`: an operand directly before, and not a call of something named `as`.
    const operand = prev!.type === "str" || (prev!.type === "id"
      ? !OPERAND_FOLLOWS.has(prev!.value) || isPunct(tokens[k - 2], ".") || (prev!.value === "const" && isCast(tokens, k - 2))
      : [")", "]", "}", "!"].includes(prev!.value) || (prev!.value === ">" && !isPunct(tokens[k - 2], "=")));
    return operand && tokens[k + 1]?.joined !== true ? k + 1 : -1;
  }
  if (isPunct(tok, "<")) return prev?.type === "id" ? k : -1;
  if (isPunct(tok, ":")) {
    // `let name: T`, `let name!: T`; `(name: T`, `(name?: T`, `, { a, b }: T` directly in a parameter list.
    let name = isPunct(prev, "!") || isPunct(prev, "?") ? k - 2 : k - 1;
    if (tokens[name]?.type === "id" && isDeclarator(tokens, name - 1)) return k + 1;
    if (isPunct(tokens[name], "}") || isPunct(tokens[name], "]")) name = partner.get(name)!;
    else if (tokens[name]?.type !== "id") return -1;
    return (isPunct(tokens[name - 1], "(") || isPunct(tokens[name - 1], ",")) && isPunct(tokens[parent[k]!], "(") ? k + 1 : -1;
  }
  const next = tokens[k + 1];
  if (tok.type !== "id" || isPunct(prev, ".") || next?.type !== "id" || next.line !== tok.line) return -1;
  if (tok.value !== "type" && tok.value !== "interface") return -1;
  // `type Name<…> = T`, `interface Name<…> extends A, B {…}`
  let i = k + 2;
  if (isPunct(tokens[i], "<")) {
    i = typeListClose(tokens, i) + 1;
    if (i === 0) return -1;
  }
  if (tok.value === "type") return isPunct(tokens[i], "=") && !isPunct(tokens[i + 1], "=") ? i + 1 : -1;
  if (tokens[i]?.value === "extends") {
    do {
      i = typeEnd(syntax, i + 1);
      if (i < 0) return -1;
    } while (isPunct(tokens[i], ","));
  }
  return isPunct(tokens[i], "{") ? i : -1;
}

/** The index of the bracket that closes the one at `open` (same kind), or `-1`. */
function closingBracket(tokens: Token[], open: number): number {
  const opener = tokens[open]!.value;
  const closer = CLOSE[opener];
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const v = tokens[i]!;
    if (v.type !== "punct") continue;
    if (v.value === opener) depth++;
    else if (v.value === closer && --depth === 0) return i;
  }
  return -1;
}

/**
 * Whether the `{` at `k` opens a function body: it follows `=>` or the `)` of a parameter list (`function () {`,
 * `async function name(a) {`, a method), or it is in `returnTyped`.
 */
function functionBlock(tokens: Token[], k: number, returnTyped: ReadonlySet<number>): boolean {
  const prev = tokens[k - 1];
  return isPunct(prev, ")") || (isPunct(prev, ">") && isPunct(tokens[k - 2], "=")) || returnTyped.has(k);
}

/**
 * The `{` that opens the body of a `function` with a return type annotation (`function (): void {`,
 * `async function name(a): Promise<void> {`, `function* (): G {`), issue #228. The type is read by `typeEnd`; a return
 * type it does not read (a type predicate `x is T`, `asserts x`, a conditional or template literal type, a number) gives
 * no entry, so a call in that body is read as before. A method with a return type is not looked at.
 */
function returnTypedBodies(syntax: Syntax): Set<number> {
  const { tokens, partner } = syntax;
  const bodies = new Set<number>();
  tokens.forEach((tok, p) => {
    if (!isPunct(tok, ")") || !isPunct(tokens[p + 1], ":") || partner.get(p) === undefined) return;
    let head = partner.get(p)! - 1;
    if (tokens[head]?.type === "id" && !isKeyword(tokens, head, FUNCTION)) head--; // the function's name
    if (isPunct(tokens[head], "*")) head--;
    const end = isKeyword(tokens, head, FUNCTION) ? typeEnd(syntax, p + 2) : -1;
    if (end > 0 && isPunct(tokens[end], "{")) bodies.add(end);
  });
  return bodies;
}

/**
 * `typed`: the file is TypeScript, so a test or suite call may have type arguments (`testTypeArguments`).
 *
 * A call that looks like a test or suite registration inside the body of a function written in a test call's argument
 * list (the `body` frame) is not read (issue #224): such code runs when the test runs, after collection, and cannot
 * register a test, so it is a local helper named like a runner function. No scope is tracked (see `runnerUse`): a local
 * helper named `test`, `it` or `describe` called outside any test's callback (at the top level, in a suite's callback,
 * in another helper) is still read as a test or suite (issue #225).
 */
function testsIn(tokens: Token[], typed: boolean, callees: string[] = []): FoundTest[] {
  const found: FoundTest[] = [];
  // Type arguments read in a test or suite call's chain: the index of `<` → the index of the `>` that closes them.
  const typeLists = new Map<number, number>();
  const returnTyped = typed ? returnTypedBodies(syntaxOf(tokens, typed)) : new Set<number>();
  type Frame = {
    close: string; active: boolean; markers: string[]; titles: string[] | undefined; parameterized?: true; levels: TitleLevel[];
    /** Opened by a test or suite call (its argument list). */
    call?: true;
    suite?: true;
    /**
     * Inside the argument list (at any depth) of a call that is certainly a test: a test function (`it`, `test`, `fit`,
     * `xit`, `xtest`) whose every chain member is in `TEST_API`. Not a call accepted only through `declaresTest`
     * (`test.describe(…)`, `test.step(…)`, an unknown member), whose callback may register tests.
     */
    inTest?: true;
    /**
     * A `(` group whose `)` is directly followed by `(`: a function written directly in it is called at once
     * (`(() => {…})()`, `(function () {…})()`), so it is no callback and its body is not `body`.
     */
    invoked?: true;
    /**
     * Inside the body of a function written in a test call's argument list: the test's callback (`it("x", () => {…})`,
     * `it("x", () => expr)`, `function () {…}`) or a function handed to a wrapper there. Such code runs when the test
     * runs, after collection, so a call there that looks like a test or suite registration (a local helper named
     * `test`, `it`, `describe`…) registers nothing: it gives no test, no link and no callee. Other expressions in the
     * argument list (the title, an options object, a call that is not inside a function) are read as before.
     */
    body?: true;
    floating?: true;
    /**
     * An arrow function's expression body has started at this level and not ended yet (issue #186). A block body
     * (`=> {`) is a frame of its own and does not set it. An expression body ends at `;`, at the closing bracket of the
     * frame (the frame goes), and at a line break where automatic semicolon insertion starts a new statement. Since
     * every end ends all the expression bodies open at the level, one flag is enough.
     */
    arrow?: boolean;
    /**
     * A type is being read at this level, so a `=>` here is a function type, not an arrow function, and starts no
     * expression body (issue #190): `alias` from the name of `type Name =` / `type Name<…> =`, `annotation` from the
     * `:` of `let name:`, `const name:` or `var name:`. See `typeStarts` and `typeEnds`.
     */
    type?: TypeRead;
  };
  const stack: Frame[] = [{ close: "", active: true, markers: [], titles: [], levels: [] }];
  const pending = new Map<number, Omit<Frame, "close" | "call" | "arrow" | "type">>();
  // The last template literal read outside any other one: the token after its closing backtick follows it.
  let lastTemplate: Token | undefined;

  for (let k = 0; k < tokens.length; k++) {
    const listEnd = typeLists.get(k);
    if (listEnd !== undefined) {
      // Nothing inside type arguments is code: no test call, title or marker, and no arrow function.
      k = listEnd;
      continue;
    }
    const tok = tokens[k]!;
    const top = stack[stack.length - 1]!;
    if (tok.template && !tok.nested) lastTemplate = tok;
    if (top.arrow && startsStatement(tokens, k, lastTemplate)) top.arrow = false;
    if (top.type && typeEnds(tokens, k, top.type)) delete top.type;
    if (!tok.nested) {
      const type = typeStarts(tokens, k);
      if (type) top.type = type;
    }
    if (tok.type === "punct") {
      const close = CLOSE[tok.value];
      if (close) {
        const own = pending.get(k);
        // Only the block of a callback passed straight to a test or suite call keeps the scanned suite chain; any
        // other block or bracket (a helper function, a loop, an IIFE, an array) may run under unseen suites.
        const floating = top.floating || !(tok.value === "{" && top.call) ? { floating: true as const } : {};
        const inTest = top.inTest ? { inTest: true as const } : {};
        // A function body in a test's argument list: a block after `=>` or after a parameter list `)`, or any bracket
        // inside an arrow function's expression body there.
        // A function called at once (an immediately invoked function, issue #224 review) runs during collection: its
        // body is not `body`, and nor is a block whose `}` is directly followed by `(` (`function () {…}()`).
        const body = top.body || (top.inTest && !top.invoked &&
          (top.arrow || (tok.value === "{" && functionBlock(tokens, k, returnTyped) && !isPunct(tokens[closingBracket(tokens, k) + 1], "("))))
          ? { body: true as const } : {};
        const invoked = top.inTest && !body.body && tok.value === "(" && isPunct(tokens[closingBracket(tokens, k) + 1], "(") ? { invoked: true as const } : {};
        stack.push(own
          ? { close, ...own, call: true, ...(top.floating ? { floating: true as const } : {}) }
          : { close, active: top.active, markers: top.markers, titles: top.titles, parameterized: top.parameterized, levels: top.levels, ...floating, ...inTest, ...body, ...invoked });
      } else if (stack.length > 1 && tok.value === top.close) {
        stack.pop();
      } else if (tok.value === ">" && tokens[k - 1]?.value === "=") {
        // `=> {` opens a block body, which ends at its own `}`; any other token starts an expression body. A `=>` in a
        // type read at this level is a function type (issue #190), unless it is inside a `${…}` substitution or a JSX
        // expression container, which hold expressions.
        if (tokens[k + 1]?.value !== "{" && !(top.type && !tok.nested)) top.arrow = true;
      } else if (tok.value === ";") {
        top.arrow = false;
      }
      continue;
    }

    const base = tok.value;
    if (tok.type !== "id" || !(SUITES.has(base) || TESTS.has(base) || ALWAYS_SKIPPED.has(base))) continue;
    if (tokens[k - 1]?.value === ".") continue; // obj.it(…) is not a test call
    // Follow the call chain: it.skip(…), test.each([…])(…), describe.skipIf(x)(…).
    const modifiers: string[] = [];
    let conditionSkips = false;
    let j = k + 1;
    let call = -1;
    while (j < tokens.length) {
      const t = tokens[j]!;
      const next = tokens[j + 1];
      if (t.type === "punct" && t.value === "." && next?.type === "id") {
        modifiers.push(next.value);
        j += 2;
      } else if (typed && t.value === "<") {
        const end = testTypeArguments(tokens, j);
        if (end < 0) break;
        typeLists.set(j, end);
        j = end + 1;
      } else if (t.type === "punct" && t.value === "(") {
        const end = matchingParen(tokens, j);
        const after = tokens[end + 1];
        if (end > 0 && after?.type === "punct" && (after.value === "(" || after.value === ".")) {
          // Arguments of a modifier such as .each([...]) — the test call follows.
          if (end === j + 2 && literalSkips(tokens[j - 1], tokens[j + 1])) conditionSkips = true;
          j = end + 1;
          continue;
        }
        call = j;
        break;
      } else {
        break;
      }
    }
    // An arrow function's expression body (`(c) => it(c.name, …)`, `(ok) => ok ? it(…) : null`) floats like a helper's block.
    const floating = top.floating || top.arrow ? { floating: true as const } : {};
    if (call < 0) continue;
    // A chain is a test or suite call when every member is a runner modifier. A chain with another member (a runner
    // extension such as `it.effect(…)`, or `test.slice(…)` on a variable named `test`) is one only when the call looks
    // like a test declaration: a whole string literal title, then a comma, and a function among its arguments
    // (external review of 0.0.9).
    if (!modifiers.every((m) => TEST_API.has(m)) && !declaresTest(tokens, call)) continue;
    // Inside a test's callback (a block body, or an arrow function's expression body in its argument list) a call runs
    // when the test runs, after collection, and registers no test: it is a local helper named like a runner function.
    if (top.body || (top.inTest && top.arrow && !top.invoked)) continue;

    const nameTok = tokens[call + 1];
    const name = nameTok?.type === "str" ? nameTok.value : "";
    const ownMarkers = [...name.matchAll(MARKER)].map((m) => m[1]!);
    const markers = [...new Set([...top.markers, ...ownMarkers])];
    const isSuite = SUITES.has(base) || base === "xdescribe";
    // A test given only its name (no function) is a todo.
    const noBody = !isSuite && nameTok?.type === "str" && tokens[call + 2]?.value === ")";
    const active =
      top.active && !ALWAYS_SKIPPED.has(base) && !modifiers.some((m) => INACTIVE_MODIFIERS.has(m)) && !noBody &&
      !conditionSkips;

    const titles = top.titles !== undefined && nameTok?.quoted === true ? [...top.titles, name] : undefined;

    const each = modifiers.includes("each") || modifiers.includes("for") ? { each: true as const } : {};
    const parameterized = top.parameterized || each.each ? { parameterized: true as const } : {};
    // The title is known only when the literal is the whole first argument (not `"adds " + n`).
    const whole = nameTok?.quoted === true && (tokens[call + 2]?.value === "," || tokens[call + 2]?.value === ")");
    // A whole template literal (issue #182) keeps its literal text: it fits only titles that text can render.
    const text = nameTok?.template;
    const after = text?.end === undefined ? undefined : tokens[text.end]?.value;
    const template = text?.exact === true && (after === "," || after === ")") ? { template: [...text.parts] } : {};
    const levels = [...top.levels, { ...(whole ? { title: name } : template), ...each }];
    found.push({ kind: isSuite ? "suite" : "test", name, line: tok.line, active, ownMarkers, markers, titles, ...parameterized, ...each, levels, ...floating });
    callees.push(base);
    pending.set(call, {
      active, markers, titles, ...parameterized, levels, ...floating,
      ...(isSuite ? { suite: true as const } : {}),
      // Only a call that is certainly a test makes its callback `body` (issue #224 review): `test.describe(…)` or
      // `test.step(…)`, accepted through `declaresTest`, is read inside as before.
      ...((!isSuite && modifiers.every((m) => TEST_API.has(m))) || top.inTest ? { inTest: true as const } : {}),
    });
  }
  return found;
}


/**
 * Words after which an expression is not complete, or may not be (`typeof`, `await`, `as`, `async`, `const`…): a line
 * break after one of them never ends an arrow function's expression body (issue #186). `this`, `super`, `null`,
 * `true` and `false` are not in the list: they end an expression.
 */
const OPERAND_FOLLOWS = new Set([
  ...REGEX_AFTER, "abstract", "accessor", "as", "asserts", "async", "break", "catch", "class", "const", "continue",
  "debugger", "declare", "default", "enum", "export", "extends", "finally", "for", "from", "function", "get", "if",
  "implements", "import", "infer", "interface", "is", "keyof", "let", "module", "namespace", "out", "override",
  "package", "private", "protected", "public", "readonly", "satisfies", "set", "static", "switch", "try", "type",
  "unique", "var", "while", "with",
]);
/** Words that continue an expression on the next line (`a\n in b`, `x\n as T`, `T\n extends U ? …`). */
const CONTINUES = new Set(["as", "extends", "implements", "in", "instanceof", "is", "of", "satisfies"]);

/**
 * Whether a new statement must start at token `k` under automatic semicolon insertion, so that an arrow function's
 * expression body before it has ended (issue #186). True only when `k` begins a new line, the token before it surely
 * ends an expression, and `k` cannot continue one: an identifier that is not an operator word. A JSX element read
 * in JSX mode ends an expression (issue #190). Whenever the expression may go on (the next line starts with `(`, `[`,
 * a template literal, an operator, `.` or `?.`; the line ends with an operator or a keyword that needs an operand; a
 * regular expression or a string with an escape before the break), it is false, and a test there stays floating. Never true inside a `${…}` substitution
 * or a JSX expression container, whose braces are not tokens. `template` is the last template literal read outside
 * any other one.
 *
 * The previous token is not checked for being nested itself: when it is and `k` is not, `k` is the first token after
 * the outermost template literal (the template branch) or the token that ends a JSX element (not an identifier).
 */
function startsStatement(tokens: Token[], k: number, template: Token | undefined): boolean {
  const tok = tokens[k]!;
  const prev = tokens[k - 1];
  if (!prev || tok.nested || tok.type !== "id" || CONTINUES.has(tok.value)) return false;
  // The token right after a template literal follows its closing backtick, which may be on a later line than its start.
  if (template?.template?.end === k) return template.template.endLine !== undefined && tok.line > template.template.endLine;
  if (tok.line <= prev.line) return false;
  // A whole string or a JSX element (issue #190); not a regex or a string with an escape.
  if (prev.type === "str") return prev.quoted === true || prev.jsx === true;
  if (prev.type === "punct") {
    if (prev.value === ")" || prev.value === "]" || prev.value === "}") return true;
    // A non-null assertion `x!` (a postfix `!` after an operand); a prefix `!` needs an operand.
    const before = tokens[k - 2];
    return prev.value === "!" && before !== undefined && (before.value === ")" || before.value === "]" ||
      (before.type === "id" && !OPERAND_FOLLOWS.has(before.value)));
  }
  // `x.type` is a property; `as const` is a complete assertion.
  const before = tokens[k - 2]?.value;
  return !OPERAND_FOLLOWS.has(prev.value) || before === "." || (prev.value === "const" && before === "as");
}

/** What kind of type `testsIn` is reading at a level (issue #190). */
type TypeRead = "alias" | "annotation";
/** Tokens a type goes on after at the end of a line (`type T =`, `let x:`, `A |`, `Map<`, `() =>`). */
const TYPE_GOES_ON = new Set(["=", "|", "&", ":", "?", ",", "<"]);
/** Tokens that go on with a type at the start of a line (`| B`, `? X`, `: Y`): none of them can start a statement. */
const TYPE_LINE_GOES_ON = new Set(["|", "&", "?", ":"]);

/**
 * Whether a type read at its level starts at token `k` (issue #190): at the name of a type alias (`type Name =`,
 * `type Name<…> =`) or at the `:` of a variable's annotation (`let name:`, `const name:`, `var name:`). In both, the
 * keyword and the name are on one line: `type\nX = …` is `type; X = …` in JavaScript, and `as const\nfoo: …` is a
 * label. A name after `type` that is not followed by `=` or `<` is not an alias (`type in o ? …`); a `:` after a name
 * that does not follow `let`, `const` or `var` is not an annotation (`c ? typeof x : …`, a label, an object key).
 */
function typeStarts(tokens: Token[], k: number): TypeRead | undefined {
  const tok = tokens[k]!;
  const prev = tokens[k - 1];
  if (tok.type === "id") {
    const next = tokens[k + 1]?.value;
    return prev?.type === "id" && prev.value === "type" && prev.line === tok.line && (next === "=" || next === "<") ? "alias" : undefined;
  }
  const keyword = tokens[k - 2];
  return tok.value === ":" && prev?.type === "id" && keyword?.type === "id" && keyword.line === prev.line &&
    (keyword.value === "let" || keyword.value === "const" || keyword.value === "var") ? "annotation" : undefined;
}

/**
 * Whether the type read at its level has ended at token `k`, so a `=>` from `k` on may be an arrow function again
 * (issue #190). It ends as early as it may: at `;`, at an annotation's initializer (`=` not in `=>`, so also at a
 * type parameter's default `<T = U>` in an annotation), and at a line break unless the line ends with a token after
 * which the type must go on (`=`, `|`, `&`, `:`, `?`, `,`, `<`, `=>`) or the next line starts with `|`, `&`, `?` or
 * `:`, none of which can start a statement. Any other line break ends it, also one inside a type that does go on
 * (`keyof\n T`): a `=>` after an early end counts as an arrow function, and a test after it may stay floating.
 */
function typeEnds(tokens: Token[], k: number, type: TypeRead): boolean {
  const tok = tokens[k]!;
  const prev = tokens[k - 1]!;
  if (tok.value === ";") return true;
  if (type === "annotation" && tok.type === "punct" && tok.value === "=" && tokens[k + 1]?.value !== ">") return true;
  if (tok.line <= prev.line) return false;
  if (tok.type === "punct" && TYPE_LINE_GOES_ON.has(tok.value)) return false;
  if (prev.type !== "punct") return true;
  return !(TYPE_GOES_ON.has(prev.value) || (prev.value === ">" && tokens[k - 2]?.value === "="));
}

/**
 * Whether the call whose argument list opens at `open` looks like a test declaration: its first argument is a
 * whole quoted string literal followed by a comma, and the argument list holds a function (`=>` or `function`).
 */
function declaresTest(tokens: Token[], open: number): boolean {
  if (tokens[open + 1]?.quoted !== true || tokens[open + 2]?.value !== ",") return false;
  const end = matchingParen(tokens, open);
  if (end < 0) return false;
  for (let i = open + 3; i < end; i++) {
    const t = tokens[i]!;
    if (t.type === "id" && t.value === "function") return true;
    if (t.type === "punct" && t.value === "=" && tokens[i + 1]?.type === "punct" && tokens[i + 1]!.value === ">") return true;
  }
  return false;
}

/**
 * True for `.skipIf(true)` and `.runIf(false)`: the modifier `name` called with the single bare literal `arg`.
 * Comments and whitespace are already gone from the tokens. Any other argument (an identifier, `!true`, `1`,
 * `process.env.CI`) is a runtime condition the scanner does not evaluate, so the test stays active.
 */
function literalSkips(name: Token | undefined, arg: Token | undefined): boolean {
  if (name?.type !== "id" || arg?.type !== "id") return false;
  return (name.value === "skipIf" && arg.value === "true") || (name.value === "runIf" && arg.value === "false");
}

function matchingParen(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const v = tokens[i]!;
    if (v.type !== "punct") continue;
    if (v.value === "(") depth++;
    else if (v.value === ")" && --depth === 0) return i;
  }
  return -1;
}

/** An element tree being read in JSX mode: the tags whose attributes or children are being read. */
type JsxTree = { tags: { name: string; line: number; column: number }[] };
/** Where reading resumes in a JSX tree: at the `<` of an opening tag, in a tag's attributes, or in its children. */
type JsxMode = "open" | "tag" | "children";

/**
 * Splits source into identifiers, string literals and punctuation; drops comments and whitespace.
 * Stops at the first lexical fault and returns the tokens read before it with the fault:
 * - an unterminated string or template literal;
 * - a closing bracket that matches no opener, or a bracket still open at the end;
 * - a `'` or `"` directly after a letter, digit, `_` or `$` (as in `don't` in JSX text read as code), unless the
 *   word before it is a keyword a string may follow (`return'x'`); a backtick there is a tagged template;
 * - with `jsx`, a malformed or unclosed JSX element, or `}` or `>` in JSX text.
 * With `jsx`, JSX text is read as text: quotes, brackets, backticks and `//` in it are not tokens, and the
 * quote-after-a-word fault does not apply there (it still applies in `{…}` attribute expressions and containers).
 * With `tsx` (issue #192), a tag name may carry a type-argument list (`typeListEnd`), and `<T>(…) =>` after `:` or
 * a type alias's `=` is a generic function type, read as code; anything else stays as with `jsx` alone.
 * A scan with a fault cannot be trusted to place markers.
 */
function tokenize(src: string, jsx = false, tsx = false): { tokens: Token[]; fault?: LexicalFault } {
  const tokens: Token[] = [];
  // Open brackets, `${` for template substitutions and `{` for JSX expression containers, with where they were opened.
  type Open = {
    value: string;
    line: number;
    column: number;
    template?: { tok: Token; line: number; column: number };
    jsx?: { tree: JsxTree; mode: JsxMode };
  };
  const open: Open[] = [];
  // A token read inside a `${…}` substitution or a JSX expression container is marked `nested` (issue #186).
  const emit = (tok: Token): void => {
    if (open.some((o) => o.template !== undefined || o.jsx !== undefined)) tok.nested = true;
    tokens.push(tok);
  };
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const n = src.length;
  const column = (at: number): number => at - lineStart + 1;
  const newline = (at: number): void => {
    line++;
    lineStart = at + 1;
  };

  // Token count when the last `${` opened: an expression starting there may be a regex.
  let substitutionAt = -1;
  const regexAllowed = (): boolean => {
    const prev = tokens[tokens.length - 1];
    if (!prev || substitutionAt === tokens.length) return true;
    if (prev.type === "str") return false;
    // A keyword spelled as a property (`range.in / 2`) is an operand, not a keyword.
    if (prev.type === "id") return REGEX_AFTER.has(prev.value) && tokens[tokens.length - 2]?.value !== ".";
    // `</` opens a JSX closing tag (`</p>`, `</>`), not a regular expression.
    return prev.value !== ")" && prev.value !== "]" && prev.value !== "}" && prev.value !== "<";
  };

  // Reads template text into `tok` until the closing backtick or a `${`; a fault at the end of input.
  const scanTemplate = (template: { tok: Token; line: number; column: number }): LexicalFault | undefined => {
    const { tok } = template;
    while (i < n) {
      const c = src[i]!;
      if (c === "\\") {
        tok.value += src[i + 1] ?? "";
        tok.template!.exact = false;
        if (src[i + 1] === "\n") newline(i + 1);
        i += 2;
      } else if (c === "`") {
        tok.template!.end = tokens.length;
        tok.template!.endLine = line;
        i++;
        return undefined;
      } else if (c === "$" && src[i + 1] === "{") {
        tok.value += "${…}";
        tok.template!.parts.push("");
        open.push({ value: "${", line, column: column(i), template });
        substitutionAt = tokens.length;
        i += 2;
        return undefined;
      } else {
        if (c === "\n") newline(i);
        if (c === "\r") tok.template!.exact = false;
        tok.value += c;
        tok.template!.parts[tok.template!.parts.length - 1] += c;
        i++;
      }
    }
    return { line: template.line, column: template.column, message: "unterminated template literal" };
  };

  // The word that ends at `at`, when a letter, digit, `_` or `$` directly precedes it.
  const wordBefore = (at: number): string | undefined => {
    let k = at;
    while (k > 0 && WORD_CHAR.test(src[k - 1]!)) k--;
    return k < at ? src.slice(k, at) : undefined;
  };
  // A quote at `at` directly after a word other than a keyword: in code it opens a string where
  // none can start, so it is JSX text read as code (`<p>don't</p>`) or a typo.
  const quoteFault = (at: number): LexicalFault | undefined => {
    const word = wordBefore(at);
    if (word === undefined || STRING_AFTER.has(word)) return undefined;
    // Report it as code would read it: a string that closes on this line, or an unterminated one.
    let k = at + 1;
    while (k < n && src[k] !== src[at] && src[k] !== "\n") k += src[k] === "\\" ? 2 : 1;
    const message = src[k] === src[at] ? `quote directly after "${word}"` : "unterminated string";
    return { line, column: column(at), message };
  };

  // In TSX mode, the end (just past the bracket that closes it) of a type list opened by the `<` or `(` at `at`, or -1
  // when the text there is not surely one: only names, numbers, whitespace, one-line quoted strings without an escape
  // and `, | & : ? . - [ ] { } ( ) < > =>` (with `;` only directly inside `{…}`), every bracket paired, at most
  // TYPE_LIST_MAX characters. A comment, `/`, a template literal, `=` other than in `=>`, or anything else is -1.
  const typeListEnd = (at: number): number => {
    const stack: string[] = [];
    for (let k = at; k < n && k - at < TYPE_LIST_MAX; ) {
      const c = src[k]!;
      if (c === "<" || c === "(" || c === "[" || c === "{") {
        stack.push(c);
        k++;
      } else if (c === ">" || c === ")" || c === "]" || c === "}") {
        if (stack.pop() !== TYPE_OPEN[c]) return -1;
        k++;
        if (stack.length === 0) return k;
      } else if (c === "=") {
        if (src[k + 1] !== ">") return -1;
        k += 2;
      } else if (c === '"' || c === "'") {
        k++;
        while (k < n && src[k] !== c && src[k] !== "\n" && src[k] !== "\\") k++;
        if (src[k] !== c) return -1;
        k++;
      } else if (c === ";") {
        if (stack[stack.length - 1] !== "{") return -1;
        k++;
      } else if (TYPE_LIST_CHAR.test(c)) {
        k++;
      } else {
        return -1;
      }
    }
    return -1;
  };
  // Moves `i` to `end`, counting the line breaks passed.
  const skipTo = (end: number): void => {
    for (; i < end; i++) if (src[i] === "\n") newline(i);
  };
  // In TSX mode, whether `prev` (the last token) puts the `<` at `i` in a type position: after `:` (an annotation,
  // an object type's member, a parameter), or after the `=` of a type alias (`type F =`).
  const inTypePosition = (): boolean => {
    const t = tokens.length;
    const prev = tokens[t - 1];
    if (substitutionAt === t || !prev || prev.type !== "punct") return false;
    if (prev.value === ":") return true;
    return prev.value === "=" && tokens[t - 2]?.type === "id" && tokens[t - 3]?.value === "type" && tokens[t - 4]?.value !== ".";
  };

  // In JSX mode, whether the `<` at `i` opens a JSX element rather than comparing or opening type parameters.
  const startsJsx = (): boolean => {
    const next = src[i + 1] ?? "";
    if (next !== ">" && !JSX_NAME_START.test(next)) return false;
    if (substitutionAt !== tokens.length) {
      // `<` can open JSX only where an expression starts: not after an operand.
      const prev = tokens[tokens.length - 1];
      const before = tokens[tokens.length - 2];
      if (prev) {
        if (prev.type === "str") return false;
        if (prev.type === "id") {
          if (!(REGEX_AFTER.has(prev.value) || prev.value === "default") || before?.value === ".") return false;
        } else {
          const v = prev.value;
          if (v === ")" || v === "]" || v === "}" || v === "<") return false;
          // A postfix `x!`, `x++` or `x--` is an operand.
          const afterOperand = before !== undefined && (before.type !== "punct" || before.value === ")" || before.value === "]");
          if (v === "!" && afterOperand) return false;
          if ((v === "+" || v === "-") && before?.value === v) return false;
        }
      }
    }
    // `<T,>`, `<T extends U>`, `<T = U>` and `<const T>` open type parameters of an arrow function.
    let k = i + 1;
    while (k < n && /[\w$]/.test(src[k]!)) k++;
    const name = src.slice(i + 1, k);
    if (name === "const" && /\s/.test(src[k] ?? "")) return false;
    while (k < n && /\s/.test(src[k]!)) k++;
    if (src[k] === "," || src[k] === "=") return false;
    if (src.startsWith("extends", k) && /\s/.test(src[k + 7] ?? "")) return false;
    // In TSX, `<T>(…) =>` in a type position is a generic function type (issue #192). Read as JSX it could not be
    // valid: the `>` of `=>` would be in JSX text, since the parameter list holds no element (no `/`, no `=`) and
    // pairs every `{`.
    if (tsx && name !== "" && src[k] === ">" && inTypePosition()) {
      let j = k + 1;
      while (j < n && /\s/.test(src[j]!)) j++;
      let end = src[j] === "(" ? typeListEnd(j) : -1;
      if (end >= 0) {
        while (end < n && /\s/.test(src[end]!)) end++;
        if (src[end] === "=" && src[end + 1] === ">") return false;
      }
    }
    return true;
  };

  // Skips whitespace, and in a tag also comments.
  const skipJsxSpace = (comments: boolean): void => {
    while (i < n) {
      const c = src[i]!;
      if (c === "\n") {
        newline(i);
        i++;
      } else if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "﻿") {
        i++;
      } else if (comments && c === "/" && src[i + 1] === "/") {
        while (i < n && src[i] !== "\n") i++;
      } else if (comments && c === "/" && src[i + 1] === "*") {
        const end = src.indexOf("*/", i + 2);
        const stop = end < 0 ? n : end + 2;
        for (let k = i; k < stop; k++) if (src[k] === "\n") newline(k);
        i = stop;
      } else {
        return;
      }
    }
  };
  const readJsxName = (): string => {
    const start = i;
    if (i < n && JSX_NAME_START.test(src[i]!)) {
      i++;
      while (i < n && JSX_NAME.test(src[i]!)) i++;
    }
    return src.slice(start, i);
  };

  // Reads a JSX element tree from `mode` until the tree ends (back to code) or a `{` opens an
  // expression container (code until its `}`, which resumes the tree). Never guesses: anything it
  // cannot read as JSX is a fault.
  const scanJsx = (tree: JsxTree, mode: JsxMode): LexicalFault | undefined => {
    const fault = (message: string, at = { line, column: column(i) }): LexicalFault => ({ ...at, message });
    const unclosed = (): LexicalFault => {
      const top = tree.tags[tree.tags.length - 1]!;
      return fault(`JSX element <${top.name}> was never closed`, top);
    };
    const container = (resume: JsxMode): undefined => {
      open.push({ value: "{", line, column: column(i), jsx: { tree, mode: resume } });
      i++;
      substitutionAt = tokens.length;
      return undefined;
    };
    for (;;) {
      if (mode === "open") {
        const at = { line, column: column(i) };
        i++;
        const name = src[i] === ">" ? "" : readJsxName();
        if (name === "" && src[i] !== ">") return fault("malformed JSX tag", at);
        // In TSX, type arguments written directly after a name of identifiers (`<Table<Row>`, `<Ui.List<Item>`);
        // a list that is not surely one is left in place, and the tag faults on its `<` as before (issue #192).
        if (tsx && src[i] === "<" && TSX_TAG_NAME.test(name)) {
          const end = typeListEnd(i);
          if (end >= 0) skipTo(end);
        }
        tree.tags.push({ name, ...at });
        mode = "tag";
      } else if (mode === "tag") {
        skipJsxSpace(true);
        if (i >= n) return unclosed();
        const c = src[i]!;
        if (c === "/" && src[i + 1] === ">") {
          i += 2;
          tree.tags.pop();
          mode = "children";
        } else if (c === ">") {
          i++;
          mode = "children";
          continue;
        } else if (c === "{") {
          return container("tag");
        } else if (JSX_NAME_START.test(c)) {
          readJsxName();
          skipJsxSpace(true);
          if (src[i] !== "=") continue;
          i++;
          skipJsxSpace(true);
          const q = src[i];
          if (q === "{") return container("tag");
          if (q !== '"' && q !== "'") return fault("malformed JSX attribute");
          // JSX attribute strings have no escapes and may span lines.
          const at = { line, column: column(i) };
          i++;
          while (i < n && src[i] !== q) {
            if (src[i] === "\n") newline(i);
            i++;
          }
          if (i >= n) return fault("unterminated string", at);
          i++;
          continue;
        } else {
          return fault("malformed JSX tag");
        }
      } else {
        // JSX text up to the next `<` or `{`: quotes (don't, "hi"), backticks, brackets and `//` are plain text.
        while (i < n && src[i] !== "<" && src[i] !== "{") {
          const c = src[i]!;
          if (c === "\n") newline(i);
          else if (c === "}" || c === ">") return fault(`'${c}' in JSX text`);
          i++;
        }
        if (i >= n) return unclosed();
        if (src[i] === "{") return container("children");
        if (src[i + 1] === "/") {
          const at = { line, column: column(i) };
          i += 2;
          skipJsxSpace(false);
          const name = readJsxName();
          skipJsxSpace(false);
          if (src[i] !== ">") return fault("malformed JSX closing tag", at);
          i++;
          const top = tree.tags.pop()!;
          if (name !== top.name) return fault(`JSX closing tag </${name}> does not match <${top.name}>`, at);
        } else if (src[i + 1] === ">" || JSX_NAME_START.test(src[i + 1] ?? "")) {
          mode = "open";
          continue;
        } else {
          return fault("malformed JSX tag");
        }
      }
      // After a closing or self-closing tag: the tree ends when no tag is left open.
      if (tree.tags.length === 0) {
        emit({ type: "str", value: "", line, jsx: true });
        return undefined;
      }
    }
  };

  while (i < n) {
    const c = src[i]!;
    if (c === "\n") {
      newline(i);
      i++;
    } else if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "﻿") {
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === "\n") newline(k);
      i = stop;
    } else if (c === '"' || c === "'") {
      const quoted = quoteFault(i);
      if (quoted) return { tokens, fault: quoted };
      const tok: Token = { type: "str", value: "", line, quoted: true };
      const startColumn = column(i);
      i++;
      while (i < n && src[i] !== c && src[i] !== "\n") {
        if (src[i] === "\\") {
          // The value keeps only the escaped character, so it is exact only for \\, \' and \".
          if (src[i + 1] !== "\\" && src[i + 1] !== "'" && src[i + 1] !== '"') delete tok.quoted;
          // A backslash before a line break (LF or CRLF) continues the string on the next line.
          const skip = src[i + 1] === "\r" && src[i + 2] === "\n" ? 3 : 2;
          tok.value += src[i + 1] ?? "";
          if (src[i + skip - 1] === "\n") newline(i + skip - 1);
          i += skip;
        } else {
          tok.value += src[i];
          i++;
        }
      }
      if (i >= n || src[i] !== c) return { tokens, fault: { line: tok.line, column: startColumn, message: "unterminated string" } };
      i++;
      emit(tok);
    } else if (c === "`") {
      const tok: Token = { type: "str", value: "", line, template: { parts: [""], exact: true } };
      const template = { tok, line, column: column(i) };
      emit(tok);
      i++;
      const fault = scanTemplate(template);
      if (fault) return { tokens, fault };
    } else if (c === "}" && open[open.length - 1]?.value === "${") {
      const { template } = open.pop()!;
      i++;
      const fault = scanTemplate(template!);
      if (fault) return { tokens, fault };
    } else if (c === "}" && open[open.length - 1]?.jsx) {
      const { jsx: resume } = open.pop()!;
      i++;
      const fault = scanJsx(resume!.tree, resume!.mode);
      if (fault) return { tokens, fault };
    } else if (c === "<" && jsx && startsJsx()) {
      const fault = scanJsx({ tags: [] }, "open");
      if (fault) return { tokens, fault };
    } else if (c === "/" && regexAllowed()) {
      let inClass = false;
      i++;
      while (i < n && src[i] !== "\n") {
        const r = src[i]!;
        if (r === "\\") {
          if (src[i + 1] === "\n") break;
          i++;
        } else if (r === "[") inClass = true;
        else if (r === "]") inClass = false;
        else if (r === "/" && !inClass) break;
        i++;
      }
      if (src[i] === "/") i++; // a regex cut short by a line break leaves the break to the main loop
      while (i < n && /[a-z]/i.test(src[i]!)) i++;
      emit({ type: "str", value: "", line });
    } else if (/[A-Za-z_$0-9]/.test(c)) {
      const start = i;
      while (i < n && /[\w$.]/.test(src[i]!) && !(src[i] === "." && !/[0-9]/.test(c))) i++;
      emit({ type: "id", value: src.slice(start, i), line });
    } else {
      if (CLOSE[c]) {
        open.push({ value: c, line, column: column(i) });
      } else if (c === ")" || c === "]" || c === "}") {
        const opener = open.pop();
        if (!opener || CLOSE[opener.value] !== c) return { tokens, fault: { line, column: column(i), message: `unmatched '${c}'` } };
      }
      const tok: Token = { type: "punct", value: c, line };
      if ((c === "<" || c === "(") && i > 0 && /[\w$>]/.test(src[i - 1]!)) tok.joined = true;
      emit(tok);
      i++;
    }
  }
  const first = open[0];
  if (first) return { tokens, fault: { line: first.line, column: first.column, message: `'${first.value}' was never closed` } };
  return { tokens };
}

// ---------------------------------------------------------------------------
// A small scanner for pytest test files. Like the vitest scanner it reads the
// source as text — it never imports, compiles or runs it — and finds
// decorators, `def`/`async def`/`class` scopes and `pytestmark` assignments.

/** A collected pytest test (`kind: "test"`) or test class (`kind: "suite"`). */
export interface PytestTest extends Omit<FoundTest, "levels" | "each"> {
  /** An otherwise active test carrying `skipif`: its coverage depends on a runtime condition. */
  conditional: boolean;
  /** Names of literal `pytest.mark.NAME` marks on the test, its classes and its module. */
  marks: string[];
}

/** The first lexical fault in a test file (one-based line and column). */
export interface LexicalFault {
  line: number;
  column: number;
  message: string;
}

/** Where an invariant marker is written: a decorated `def`/`class`, or a `pytestmark` line. */
export interface MarkerSite {
  ids: string[];
  line: number;
  name: string;
  active: boolean;
}

export interface PytestScan {
  tests: PytestTest[];
  sites: MarkerSite[];
  fault?: LexicalFault;
}

type PyToken = { type: "name" | "str" | "num" | "op"; value: string; line: number; column: number; prefix: string };
type PyLine = { indent: number; tokens: PyToken[] };

/** Last dotted names that make a test, class or module inactive, whatever the prefix. */
const INACTIVATING = new Set(["skip", "xfail", "skipIf", "skipUnless", "expectedFailure"]);
const PY_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const PY_NAME_START = /[\p{L}_]/u;
const PY_NAME = /[\p{L}\p{N}_]/u;
const STRING_PREFIX = /^(?:[rRbBuUfFtT]|[rR][bBfFtT]|[bBfFtT][rR])$/;
const PY_OPS = ["**=", "//=", ">>=", "<<=", "...", "->", ":=", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "@=", "**", "//", "<<", ">>"];

/** Finds every collected pytest test and test class in a Python file. Never evaluates the source. */
export function findPytestTests(source: string): PytestTest[] {
  return scanPytest(source).tests;
}

class Fault {
  constructor(readonly fault: LexicalFault) {}
}

/**
 * Splits Python source into logical lines of tokens (names, strings, numbers, operators).
 * Comments are dropped; bracket depth and `\` continuations join physical lines.
 * Stops at the first unterminated string or unbalanced bracket; the logical line in
 * progress at that point is dropped.
 */
function tokenizePython(src: string): { lines: PyLine[]; fault?: LexicalFault } {
  const lines: PyLine[] = [];
  let current: PyToken[] = [];
  let indent = 0;
  const brackets: PyToken[] = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;

  const newline = (at: number): void => {
    line++;
    lineStart = at + 1;
  };
  const push = (tok: PyToken, start: number): void => {
    if (current.length === 0 && carryIndent !== undefined) {
      indent = carryIndent;
      carryIndent = undefined;
    } else if (current.length === 0) {
      indent = 0;
      for (let k = lineStart; k < start; k++) indent = src[k] === "\t" ? indent + 8 - (indent % 8) : indent + 1;
    }
    current.push(tok);
  };
  let carryIndent: number | undefined;
  const flush = (): void => {
    if (current.length > 0) lines.push({ indent, tokens: current });
    current = [];
    carryIndent = undefined;
  };

  // Reads a string literal starting at the quote at `i`; returns its value (escapes approximated).
  const scanString = (prefix: string, startLine: number, startColumn: number): string => {
    const q = src[i]!;
    const triple = src.startsWith(q + q + q, i);
    const raw = /r/i.test(prefix);
    const formatted = /[ft]/i.test(prefix);
    const unterminated = (): Fault => new Fault({ line: startLine, column: startColumn, message: "unterminated string" });
    i += triple ? 3 : 1;
    let value = "";
    for (;;) {
      if (i >= n) throw unterminated();
      const c = src[i]!;
      if (c === "\\") {
        const next = src[i + 1] ?? "";
        if (next === "\r" && src[i + 2] === "\n") {
          newline(i + 2);
          i += 3;
          continue;
        }
        if ((raw && next !== q && next !== "\\" && next !== "\n") || (formatted && next === "{")) {
          // A raw backslash escapes only a quote, a backslash or a newline; `{` still opens a field.
          value += c;
          i++;
          continue;
        }
        if (next === "\n") newline(i + 1);
        value += raw ? c + next : next;
        i += 2;
      } else if (triple ? src.startsWith(q + q + q, i) : c === q) {
        i += triple ? 3 : 1;
        return value;
      } else if (c === "\n") {
        if (!triple) throw unterminated();
        newline(i);
        value += c;
        i++;
      } else if (formatted && c === "{") {
        if (src[i + 1] === "{") {
          value += "{";
          i += 2;
        } else {
          i++;
          if (!scanField()) throw unterminated();
          value += "{…}";
        }
      } else {
        value += c;
        i++;
      }
    }
  };

  // Skips an f-string replacement field after its `{`; false when the source ends first.
  const scanField = (): boolean => {
    let depth = 0;
    while (i < n) {
      const c = src[i]!;
      if (c === "\n") {
        newline(i);
        i++;
      } else if (c === "'" || c === '"') {
        scanString("", line, i - lineStart + 1);
      } else if (PY_NAME_START.test(c)) {
        const start = i;
        while (i < n && PY_NAME.test(src[i]!)) i++;
        const word = src.slice(start, i);
        if ((src[i] === "'" || src[i] === '"') && STRING_PREFIX.test(word)) scanString(word, line, start - lineStart + 1);
      } else if (c === "(" || c === "[" || c === "{") {
        depth++;
        i++;
      } else if (c === ")" || c === "]" || (c === "}" && depth > 0)) {
        depth--;
        i++;
      } else if (c === "}") {
        i++;
        return true;
      } else if (c === ":" && depth === 0) {
        // Format spec: literal text up to the closing brace, with nested fields.
        i++;
        while (i < n && src[i] !== "}") {
          if (src[i] === "{") {
            i++;
            if (!scanField()) return false;
          } else {
            if (src[i] === "\n") newline(i);
            i++;
          }
        }
        if (i >= n) return false;
        i++;
        return true;
      } else {
        i++;
      }
    }
    return false;
  };

  try {
    while (i < n) {
      const c = src[i]!;
      const column = i - lineStart + 1;
      if (c === "\n") {
        newline(i);
        i++;
        if (brackets.length === 0) flush();
      } else if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "﻿") {
        i++;
      } else if (c === "#") {
        while (i < n && src[i] !== "\n") i++;
      } else if (c === "\\" && (src[i + 1] === "\n" || (src[i + 1] === "\r" && src[i + 2] === "\n"))) {
        i += src[i + 1] === "\n" ? 1 : 2;
        newline(i);
        i++;
      } else if (c === "'" || c === '"') {
        const start = i;
        const startLine = line;
        const value = scanString("", line, column);
        push({ type: "str", value, line: startLine, column, prefix: "" }, start);
      } else if (PY_NAME_START.test(c)) {
        const start = i;
        while (i < n && PY_NAME.test(src[i]!)) i++;
        const word = src.slice(start, i);
        if ((src[i] === "'" || src[i] === '"') && STRING_PREFIX.test(word)) {
          const startLine = line;
          const value = scanString(word, line, column);
          push({ type: "str", value, line: startLine, column, prefix: word.toLowerCase() }, start);
        } else {
          push({ type: "name", value: word, line, column, prefix: "" }, start);
        }
      } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
        const start = i;
        while (i < n && /[\w.]/.test(src[i]!)) i++;
        push({ type: "num", value: src.slice(start, i), line, column, prefix: "" }, start);
      } else {
        const op = PY_OPS.find((o) => src.startsWith(o, i)) ?? c;
        if (op === ";" && brackets.length === 0) {
          // `a; b` is two statements at the same indentation.
          const statementIndent = indent;
          flush();
          carryIndent = statementIndent;
          i++;
          continue;
        }
        const tok: PyToken = { type: "op", value: op, line, column, prefix: "" };
        if (PY_CLOSE[op]) {
          brackets.push(tok);
        } else if (op === ")" || op === "]" || op === "}") {
          const open = brackets.pop();
          if (!open || PY_CLOSE[open.value] !== op) throw new Fault({ line, column, message: `unmatched '${op}'` });
        }
        push(tok, i);
        i += op.length;
      }
    }
    const open = brackets[0];
    if (open) return { lines, fault: { line: open.line, column: open.column, message: `'${open.value}' was never closed` } };
    flush();
    return { lines };
  } catch (error) {
    if (error instanceof Fault) return { lines, fault: error.fault };
    throw error;
  }
}

/** A decorator or `pytestmark` entry: `a.b.c` or `a.b.c(…)`. */
interface Mark {
  /** Last dotted name, e.g. `skip` for `pytest.mark.skip`. */
  last: string;
  /** `NAME` when spelled literally `pytest.mark.NAME`. */
  literal?: string;
  /** Rule ids of a literal `pytest.mark.invariant(…)`. */
  ids: string[];
  line: number;
}

interface PyScope {
  kind: "module" | "class" | "def";
  name: string;
  line: number;
  indent: number;
  parent?: PyScope;
  children: PyScope[];
  decorators: Mark[];
  pytestmark: Mark[];
  /** `__test__ = False` / `True` in the body, if set. */
  testFlag?: boolean;
  /** Defines `__init__` or `__new__`. */
  hasInit: boolean;
  testCaseBase: boolean;
  /** Base classes written as plain names, resolved against classes defined earlier in the file. */
  bases: string[];
}

/** Index of the bracket closing the one at `open`, or -1. */
function closing(tokens: PyToken[], open: number, end = tokens.length): number {
  let depth = 0;
  for (let k = open; k < end; k++) {
    const t = tokens[k]!;
    if (t.type !== "op") continue;
    if (PY_CLOSE[t.value]) depth++;
    else if ((t.value === ")" || t.value === "]" || t.value === "}") && --depth === 0) return k;
  }
  return -1;
}

/** Splits `tokens[start, end)` at top-level commas. */
function splitArgs(tokens: PyToken[], start: number, end: number): [number, number][] {
  const parts: [number, number][] = [];
  let depth = 0;
  let from = start;
  for (let k = start; k < end; k++) {
    const v = tokens[k]!;
    if (v.type === "op" && PY_CLOSE[v.value]) depth++;
    else if (v.type === "op" && (v.value === ")" || v.value === "]" || v.value === "}")) depth--;
    else if (v.type === "op" && v.value === "," && depth === 0) {
      if (k > from) parts.push([from, k]);
      from = k + 1;
    }
  }
  if (end > from) parts.push([from, end]);
  return parts;
}

/** Reads a dotted name at `start`; returns its parts and the index after it. */
function dottedName(tokens: PyToken[], start: number, end: number): { parts: string[]; next: number } {
  const parts: string[] = [];
  let k = start;
  if (tokens[k]?.type !== "name" || k >= end) return { parts, next: k };
  parts.push(tokens[k]!.value);
  k++;
  while (k + 1 < end && tokens[k]!.value === "." && tokens[k + 1]!.type === "name") {
    parts.push(tokens[k + 1]!.value);
    k += 2;
  }
  return { parts, next: k };
}

function readMark(tokens: PyToken[], start: number, end: number, line: number): Mark | undefined {
  const { parts, next } = dottedName(tokens, start, end);
  if (parts.length === 0) return undefined;
  const literal = parts.length === 3 && parts[0] === "pytest" && parts[1] === "mark" ? parts[2] : undefined;
  const ids: string[] = [];
  if (literal === "invariant" && tokens[next]?.value === "(") {
    const close = closing(tokens, next, end);
    if (close > 0) {
      for (const [a, b] of splitArgs(tokens, next + 1, close)) {
        const arg = tokens.slice(a, b);
        // Positional string literals, implicitly concatenated; f-strings and bytes are not ids.
        if (arg.every((t) => t.type === "str" && !/[bft]/.test(t.prefix))) ids.push(arg.map((t) => t.value).join(""));
      }
    }
  }
  return { last: parts[parts.length - 1]!, literal, ids, line };
}

/**
 * Marks named anywhere in a statement on `pytestmark`: `= mark`, `= [mark, …]`, `+= […]`,
 * `.append(mark)`, `= […] + […]`. Reading every mark in the statement errs toward inactive.
 */
function readPytestmark(tokens: PyToken[]): Mark[] | undefined {
  const head = tokens[0];
  if (head?.type !== "name" || head.value !== "pytestmark") return undefined;
  const marks: Mark[] = [];
  for (let k = 1; k < tokens.length; k++) {
    if (tokens[k]!.type !== "name" || tokens[k - 1]!.value === ".") continue;
    const mark = readMark(tokens, k, tokens.length, head.line);
    if (mark) marks.push(mark);
  }
  return marks;
}

/** True for a module-level `pytest.skip(…, allow_module_level=True)` (any prefix) or `raise …SkipTest`. */
function skipsModule(tokens: PyToken[]): boolean {
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type !== "name" || tokens[k - 1]?.value === ".") continue;
    if (t.value === "raise") {
      const { parts } = dottedName(tokens, k + 1, tokens.length);
      if (parts[parts.length - 1] === "SkipTest") return true;
      continue;
    }
    const { parts, next } = dottedName(tokens, k, tokens.length);
    if (parts[parts.length - 1] === "skip" && tokens[next]?.value === "(") {
      const close = closing(tokens, next);
      for (let a = next + 1; a < (close < 0 ? tokens.length : close) - 2; a++) {
        if (tokens[a]!.value === "allow_module_level" && tokens[a + 1]!.value === "=" && tokens[a + 2]!.value === "True") return true;
      }
    }
  }
  return false;
}

export function scanPytest(source: string): PytestScan {
  const { lines, fault } = tokenizePython(source);
  const scope = (kind: PyScope["kind"], name: string, line: number, indent: number, parent?: PyScope): PyScope => ({
    kind, name, line, indent, parent, children: [], decorators: [], pytestmark: [], hasInit: false, testCaseBase: false, bases: [],
  });
  const module = scope("module", "", 0, -1);
  const stack: PyScope[] = [module];
  let pending: Mark[] = [];
  let moduleSkipped = false;

  for (const { indent, tokens } of lines) {
    while (stack.length > 1 && indent <= stack[stack.length - 1]!.indent) stack.pop();
    const owner = stack[stack.length - 1]!;
    const head = tokens[0]!;

    if (head.value === "@") {
      const wrapped = tokens[1]?.value === "(" && closing(tokens, 1) === tokens.length - 1;
      const mark = readMark(tokens, wrapped ? 2 : 1, wrapped ? tokens.length - 1 : tokens.length, head.line);
      if (mark) pending.push(mark);
      continue;
    }
    const at = head.value === "async" && tokens[1]?.value === "def" ? 1 : 0;
    const keyword = tokens[at]!.value;
    if ((keyword === "def" || keyword === "class") && tokens[at + 1]?.type === "name") {
      const name = tokens[at + 1]!.value;
      const s = scope(keyword, name, head.line, indent, owner);
      s.decorators = pending;
      if (keyword === "class" && tokens[at + 2]?.value === "(") {
        const close = closing(tokens, at + 2);
        for (const [a, b] of splitArgs(tokens, at + 3, close < 0 ? tokens.length : close)) {
          const { parts, next } = dottedName(tokens, a, b);
          if (next !== b) continue;
          if (parts[parts.length - 1]!.endsWith("TestCase")) s.testCaseBase = true;
          if (parts.length === 1) s.bases.push(parts[0]!);
        }
      }
      if (keyword === "def" && (name === "__init__" || name === "__new__") && owner.kind === "class") owner.hasInit = true;
      owner.children.push(s);
      stack.push(s);
      pending = [];
      continue;
    }
    pending = [];
    if (owner.kind !== "def") {
      const marks = readPytestmark(tokens);
      if (marks) owner.pytestmark.push(...marks);
      const last = tokens[tokens.length - 1]!.value;
      if (head.value === "__test__" && (tokens[1]?.value === "=" || tokens[1]?.value === ":") && tokens[tokens.length - 2]?.value === "=" && (last === "False" || last === "True")) {
        owner.testFlag = last === "True";
      }
    }
    if (owner === module && skipsModule(tokens)) moduleSkipped = true;
  }

  const tests: PytestTest[] = [];
  const sites: MarkerSite[] = [];
  const isInactive = (marks: Mark[]): boolean => moduleSkipped || marks.some((m) => INACTIVATING.has(m.last));
  const ids = (marks: Mark[]): string[] => [...new Set(marks.flatMap((m) => m.ids))];

  // A class with the classes it inherits from in this file (same-named classes defined earlier), nearest first.
  const lineage = (s: PyScope, seen = new Set<PyScope>()): PyScope[] => {
    if (seen.has(s)) return [];
    seen.add(s);
    return [
      s,
      ...s.bases.flatMap((base) => {
        for (let p = s.parent; p; p = p.parent) {
          const found = p.children.filter((c) => c.kind === "class" && c.name === base && c.line < s.line).pop();
          if (found) return lineage(found, seen);
        }
        return [];
      }),
    ];
  };

  const visit = (s: PyScope, inherited: Mark[], path: string[], collected: boolean): void => {
    // Marks, __test__, __init__ and TestCase bases follow inheritance, as they do at runtime.
    const line = s.kind === "class" ? lineage(s) : [s];
    const own = line.flatMap((c) => [...c.decorators, ...c.pytestmark]);
    const marks = [...inherited, ...own];
    const name = s.kind === "module" ? "" : [...path, s.name].join("::");
    const active = !isInactive(marks);
    if (s.kind !== "module" && ids(s.decorators).length > 0) {
      sites.push({ ids: ids(s.decorators), line: s.line, name, active });
    }
    for (const m of s.pytestmark) {
      if (m.ids.length > 0) sites.push({ ids: m.ids, line: m.line, name: [...path, ...(name ? [s.name] : []), "pytestmark"].join("::"), active });
    }

    let eligible = false;
    if (s.kind === "class") {
      const testFlag = line.find((c) => c.testFlag !== undefined)?.testFlag;
      const isTestCase = line.some((c) => c.testCaseBase);
      eligible = collected && testFlag !== false && ((s.name.startsWith("Test") && !line.some((c) => c.hasInit)) || isTestCase);
    } else if (s.kind === "def") {
      eligible = collected && s.name.startsWith("test");
    }
    if (eligible) {
      tests.push({
        kind: s.kind === "class" ? "suite" : "test",
        name,
        line: s.line,
        active,
        ownMarkers: ids(own),
        markers: ids(marks),
        conditional: active && marks.some((m) => m.last === "skipif"),
        marks: [...new Set(marks.flatMap((m) => (m.literal ? [m.literal] : [])))],
      });
    }
    const childCollected = s.kind === "module" ? s.testFlag !== false : s.kind === "class" && eligible;
    // A later definition with the same name replaces an earlier one, as it does at runtime.
    const lastIndex = new Map(s.children.map((c, k) => [c.name, k]));
    s.children.forEach((child, k) =>
      visit(child, marks, s.kind === "module" ? [] : [...path, s.name], childCollected && lastIndex.get(child.name) === k),
    );
  };
  visit(module, [], [], true);
  return { tests, sites, fault };
}

// ---------------------------------------------------------------------------
// Static pytest configuration: the subset of collection settings `check`
// honours. Files are read as text; pytest is never started.

export interface PytestConfig {
  /** File the settings came from, or undefined for pytest's defaults. */
  file?: string;
  testpaths: string[];
  pythonFiles: string[];
  norecursedirs: string[];
  /** Mark names deselected by `addopts = -m "not A and not B …"`; empty when there is no `-m`. */
  deselect: string[];
  /** Settings present that `check` does not evaluate (they may deselect tests). */
  ignored: string[];
}

const PYTEST_DEFAULTS: PytestConfig = {
  testpaths: [],
  pythonFiles: ["test_*.py", "*_test.py"],
  norecursedirs: ["*.egg", ".*", "_darcs", "build", "CVS", "dist", "node_modules", "venv", "{arch}"],
  deselect: [],
  ignored: [],
};

class ConfigError extends Error {
  /** The configuration file, relative to the registry's directory; set once the file is known. */
  file = "";
}

type Settings = Map<string, string | string[]>;

/** Reads the pytest configuration that applies in `root`; throws when it cannot be used. */
export async function readRootPytestConfig(root: string): Promise<PytestConfig> {
  const entries = await readdir(root, { withFileTypes: true });
  return readPytestConfig(root, new Set(entries.filter((e) => e.isFile()).map((e) => e.name)));
}

/** Reads the first applicable pytest configuration in `root`; throws ConfigError when it cannot be used. */
async function readPytestConfig(root: string, present: Set<string>): Promise<PytestConfig> {
  const candidates: [string, (text: string) => Settings | undefined][] = [
    // pytest's own precedence; pytest.toml, .pytest.toml, pytest.ini and .pytest.ini apply even when empty.
    ["pytest.toml", (t) => parseToml(t).get("pytest") ?? new Map()],
    [".pytest.toml", (t) => parseToml(t).get("pytest") ?? new Map()],
    ["pytest.ini", (t) => parseIni(t).get("pytest") ?? new Map()],
    [".pytest.ini", (t) => parseIni(t).get("pytest") ?? new Map()],
    ["pyproject.toml", (t) => {
      const tables = parseToml(t);
      return tables.get("tool.pytest") ?? tables.get("tool.pytest.ini_options");
    }],
    ["tox.ini", (t) => parseIni(t).get("pytest")],
    ["setup.cfg", (t) => parseIni(t).get("tool:pytest")],
  ];
  for (const [file, read] of candidates) {
    if (!present.has(file)) continue;
    const text = await readFile(join(root, file), "utf8");
    let settings: Settings | undefined;
    try {
      settings = read(text);
    } catch (error) {
      if (error instanceof ConfigError) throw Object.assign(new ConfigError(`${file}: ${error.message}`), { file });
      throw error;
    }
    if (!settings) continue;
    try {
      return { file, ...settingsToConfig(settings) };
    } catch (error) {
      if (error instanceof ConfigError) throw Object.assign(new ConfigError(`${file}: ${error.message}`), { file });
      throw error;
    }
  }
  return PYTEST_DEFAULTS;
}

function settingsToConfig(settings: Settings): Omit<PytestConfig, "file"> {
  const list = (key: string): string[] | undefined => {
    const value = settings.get(key);
    return value === undefined ? undefined : typeof value === "string" ? shellSplit(value) : value;
  };
  const config: Omit<PytestConfig, "file"> = {
    testpaths: list("testpaths") ?? [],
    pythonFiles: list("python_files") ?? PYTEST_DEFAULTS.pythonFiles,
    norecursedirs: list("norecursedirs") ?? PYTEST_DEFAULTS.norecursedirs,
    deselect: [],
    ignored: ["python_functions", "python_classes"].filter((key) => settings.has(key)),
  };
  const args = list("addopts") ?? [];
  let expression: string | undefined;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k]!;
    if (arg === "-m") {
      if (k + 1 >= args.length) throw new ConfigError("addopts: -m needs an expression");
      expression = args[++k]!;
    } else if (arg.startsWith("-m")) {
      expression = arg.slice(2);
    } else if (/^(-k|--ignore|--ignore-glob|--deselect)(=|$)/.test(arg) || (arg.startsWith("-k") && arg.length > 2)) {
      config.ignored.push(`addopts ${arg.replace(/=.*/, "")}`);
    }
  }
  if (expression !== undefined) {
    const names = parseDeselectExpression(expression);
    if (!names) {
      throw new ConfigError(`addopts: unsupported -m expression "${expression}" (only "not NAME" terms joined by "and" are supported)`);
    }
    config.deselect = names;
  }
  return config;
}

/**
 * Parses a pytest `-m` expression made only of `not NAME` terms joined by `and`, with optional
 * parentheses around any group of terms, and returns the deselected mark names. Returns undefined
 * for every other expression (a positive NAME, `or`, `not not`, `not (…)`, a mark with arguments,
 * an empty expression): `check` does not guess what pytest would select.
 *
 *   conj := term ("and" term)*
 *   term := "not" NAME | "(" conj ")"
 */
function parseDeselectExpression(expression: string): string[] | undefined {
  // pytest's tokenizer: whitespace separates, parentheses are tokens, an identifier is a run of
  // `\w : + - . [ ] \ /`. Anything else, or an identifier that is not a plain Python name, fails.
  const tokens: string[] = [];
  for (let i = 0; i < expression.length; ) {
    const c = expression[i]!;
    if (/\s/.test(c)) i++;
    else if (c === "(" || c === ")") tokens.push(c), i++;
    else {
      const match = /^[\w:+\-.[\]\\/]+/u.exec(expression.slice(i));
      if (!match) return undefined;
      tokens.push(match[0]);
      i += match[0].length;
    }
  }
  const names: string[] = [];
  let k = 0;
  const isName = (t: string | undefined): t is string =>
    t !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(t) && t !== "and" && t !== "or" && t !== "not";
  const term = (): boolean => {
    if (tokens[k] === "(") {
      k++;
      if (!conj() || tokens[k] !== ")") return false;
      k++;
      return true;
    }
    if (tokens[k] !== "not" || !isName(tokens[k + 1])) return false;
    names.push(tokens[k + 1]!);
    k += 2;
    return true;
  };
  const conj = (): boolean => {
    if (!term()) return false;
    while (tokens[k] === "and") {
      k++;
      if (!term()) return false;
    }
    return true;
  };
  if (!conj() || k !== tokens.length) return undefined;
  return [...new Set(names)];
}

/** Splits a command line like Python's shlex.split: whitespace, quotes and backslashes. */
function shellSplit(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (c === "'" || c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === "\\" ? 2 : 1;
      if (end >= text.length) end = -1;
      if (end < 0) throw new ConfigError(`unterminated quote in "${text.trim()}"`);
      word = (word ?? "") + text.slice(i + 1, end).replace(c === '"' ? /\\(["\\$`])/g : /$^/, "$1");
      i = end;
    } else if (c === "\\" && i + 1 < text.length) {
      word = (word ?? "") + text[++i];
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** Parses an ini file the way pytest's iniconfig does: sections, `key = value`, indented continuations. */
function parseIni(text: string): Map<string, Settings> {
  const sections = new Map<string, Settings>();
  let section: Settings | undefined;
  let key: string | undefined;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/^\uFEFF/, "");
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) return;
    if (/^\s/.test(line)) {
      if (!section || key === undefined) throw new ConfigError(`line ${index + 1}: unexpected continuation line`);
      section.set(key, `${section.get(key) as string}\n${stripIniComment(trimmed)}`);
      return;
    }
    const header = /^\[([^\]]+)\]\s*(?:[#;].*)?$/.exec(trimmed);
    if (header) {
      section = sections.get(header[1]!.trim()) ?? new Map();
      sections.set(header[1]!.trim(), section);
      key = undefined;
      return;
    }
    const sep = /[=:]/.exec(line);
    if (!section || !sep) throw new ConfigError(`line ${index + 1}: expected "[section]" or "key = value"`);
    key = line.slice(0, sep.index).trim();
    section.set(key, stripIniComment(line.slice(sep.index + 1).trim()));
  });
  return sections;
}

function stripIniComment(value: string): string {
  const at = value.search(/\s[#;]/);
  return (at < 0 ? value : value.slice(0, at)).trim();
}

/**
 * Parses the TOML needed to read pytest settings: tables, keys, strings, arrays.
 * Other values (numbers, booleans, dates, inline tables) are skipped. Throws ConfigError on malformed input.
 */
function parseToml(text: string): Map<string, Settings> {
  const tables = new Map<string, Settings>();
  let table = new Map<string, string | string[]>();
  let tableName = "";
  tables.set("", table);
  const n = text.length;
  let i = 0;
  let line = 1;
  const error = (message: string): ConfigError => new ConfigError(`line ${line}: ${message}`);

  const skipSpace = (newlines: boolean): void => {
    while (i < n) {
      const c = text[i]!;
      if (c === " " || c === "\t" || c === "\r" || c === "\uFEFF") i++;
      else if (c === "#") while (i < n && text[i] !== "\n") i++;
      else if (c === "\n" && newlines) {
        line++;
        i++;
      } else break;
    }
  };
  const readString = (): string => {
    const q = text[i]!;
    const triple = text.startsWith(q + q + q, i);
    i += triple ? 3 : 1;
    if (triple && text[i] === "\n") {
      line++;
      i++;
    }
    let value = "";
    for (;;) {
      if (i >= n) throw error("unterminated string");
      const c = text[i]!;
      if (triple ? text.startsWith(q + q + q, i) : c === q) {
        // Up to two quotes may end a multi-line string's content right before its closing delimiter.
        let extra = 0;
        while (triple && extra < 2 && text[i + 3 + extra] === q) extra++;
        i += (triple ? 3 : 1) + extra;
        return value + q.repeat(extra);
      }
      if (c === "\n") {
        if (!triple) throw error("unterminated string");
        line++;
      }
      if (c === "\\" && q === '"') {
        const next = text[i + 1] ?? "";
        value += next === "n" ? "\n" : next === "t" ? "\t" : next;
        i += 2;
        continue;
      }
      value += c;
      i++;
    }
  };
  // Returns a string, an array of strings, or undefined for any other value.
  const readValue = (): string | string[] | undefined => {
    const c = text[i];
    if (c === '"' || c === "'") return readString();
    if (c === "[") {
      i++;
      const items: (string | string[] | undefined)[] = [];
      for (;;) {
        skipSpace(true);
        if (i >= n) throw error("unterminated array");
        if (text[i] === "]") {
          i++;
          break;
        }
        items.push(readValue());
        skipSpace(true);
        if (text[i] === ",") i++;
        else if (text[i] !== "]") throw error("expected ',' or ']' in array");
      }
      return items.every((v) => typeof v === "string") ? (items as string[]) : undefined;
    }
    if (c === "{") {
      let depth = 0;
      while (i < n) {
        const d = text[i]!;
        if (d === '"' || d === "'") {
          readString();
          continue;
        }
        if (d === "\n") line++;
        if (d === "{") depth++;
        if (d === "}" && --depth === 0) {
          i++;
          return undefined;
        }
        i++;
      }
      throw error("unterminated inline table");
    }
    const start = i;
    while (i < n && !/[,\]}\n#]/.test(text[i]!)) i++;
    if (text.slice(start, i).trim() === "") throw error("missing value");
    return undefined;
  };
  const readKey = (stop: RegExp): string => {
    const parts: string[] = [];
    for (;;) {
      skipSpace(false);
      if (text[i] === '"' || text[i] === "'") parts.push(readString());
      else {
        const start = i;
        while (i < n && /[A-Za-z0-9_-]/.test(text[i]!)) i++;
        if (i === start) throw error("expected a key");
        parts.push(text.slice(start, i));
      }
      skipSpace(false);
      if (text[i] === ".") i++;
      else if (i < n && stop.test(text[i]!)) return parts.join(".");
      else throw error("malformed key");
    }
  };

  for (;;) {
    skipSpace(true);
    if (i >= n) break;
    if (text[i] === "[") {
      const array = text[i + 1] === "[";
      i += array ? 2 : 1;
      const name = readKey(/\]/);
      i += array ? 2 : 1;
      table = array ? new Map() : (tables.get(name) ?? new Map());
      tableName = array ? `[[${name}]]` : name;
      if (!array) tables.set(name, table);
    } else {
      const key = readKey(/=/);
      i++;
      skipSpace(false);
      const value = readValue();
      if (value !== undefined && !key.includes(".")) table.set(key, value);
      else if (value !== undefined) {
        // A dotted key such as `pytest.ini_options.addopts` under `[tool]` sets a key in a sub-table.
        const parts = key.split(".");
        const target = [tableName, ...parts.slice(0, -1)].filter((p) => p !== "").join(".");
        const sub = tables.get(target) ?? new Map<string, string | string[]>();
        tables.set(target, sub);
        sub.set(parts[parts.length - 1]!, value);
      }
    }
    skipSpace(false);
    if (i < n && text[i] !== "\n") throw error("expected end of line");
  }
  return tables;
}

/** Matches a name against a glob with `*`, `?` and `[...]` / `[!...]`, like Python's fnmatch. */
function globMatch(pattern: string, name: string): boolean {
  let source = "";
  for (let k = 0; k < pattern.length; k++) {
    const c = pattern[k]!;
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[" && pattern.indexOf("]", k + 2) > 0) {
      const end = pattern.indexOf("]", k + 2);
      let body = pattern.slice(k + 1, end);
      if (body.startsWith("!")) body = `^${body.slice(1)}`;
      source += `[${body.replace(/\\/g, "\\\\")}]`;
      k = end;
    } else source += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "s").test(name);
}
