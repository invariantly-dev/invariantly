import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { expectedIdentity } from "../dist/report.js";
import { stamp } from "../dist/stamp.js";
import { quietRepo } from "./quiet-git.js";

// `check --report` and report provenance (.ai/specs/2026-12-14-report-provenance.md, phase 2: advisory).

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/reports/", import.meta.url));
const fsPreload = fileURLToPath(new URL("./fixtures/fs-trace.mjs", import.meta.url));
const importPreload = fileURLToPath(new URL("./fixtures/import-trace.mjs", import.meta.url));
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The environment without the three variables `check` may read, so a run inside GitHub Actions gives the same output. */
const { GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _r, GITHUB_RUN_ATTEMPT: _n, ...localEnv } = process.env;
const ciEnv = { ...localEnv, GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "1" };

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = localEnv) {
  const result = spawnSync(process.execPath, [bin, "check", ...args], { cwd, encoding: "utf8", timeout: 10_000, env });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function project(prefix: string, registry: string, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  directories.push(root);
  writeFileSync(join(root, "invariants.yaml"), registry);
  for (const [pathname, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, pathname)), { recursive: true });
    writeFileSync(join(root, pathname), content);
  }
  return root;
}

const rules = (ids: string[], links: Record<string, string> = {}) => "version: 0\nrules:\n" + ids.map((id) =>
  `  - id: ${id}\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n`
  + (links[id] ? `    tests:\n      - ${JSON.stringify(links[id])}\n` : "")).join("");

const templates = (dir: string, names: string[]) => Object.fromEntries(names.map((name) =>
  [`tests/${name}`, readFileSync(join(fixtures, dir, "tests", name + ".template"), "utf8")]));

const vitestProject = () => project("invariantly-provenance-vitest-", rules(Array.from({ length: 8 }, (_, i) => `INV-${101 + i}`)),
  templates("vitest/project", ["included-outcomes.test.js", "included-parameters.test.js", "excluded.test.js"]));
const pytestProject = () => {
  const source = readFileSync(join(fixtures, "pytest/project/tests/test_outcomes.py"), "utf8")
    .replace("def test_parameter(", '@pytest.mark.invariant("INV-111")\ndef test_parameter(')
    .replace("def test_setup_error(", '@pytest.mark.invariant("INV-112")\ndef test_setup_error(')
    .replace("def test_integration(", '@pytest.mark.invariant("INV-113")\ndef test_integration(');
  const root = project("invariantly-provenance-pytest-", rules(["INV-110", "INV-111", "INV-112", "INV-113"]), {
    "other.test.js": 'test("[INV-110] JavaScript", () => {});', "tests/test_outcomes.py": source,
  });
  cpSync(join(fixtures, "pytest/project/pytest.ini"), join(root, "pytest.ini"));
  return root;
};
const surplusNames = readdirSync(join(fixtures, "vitest/surplus/project/tests"), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".js.template")).map((name) => name.slice(0, -".template".length).replaceAll("\\", "/"));
const surplusProject = () => project("invariantly-provenance-surplus-",
  rules(["INV-01", "INV-02"], { "INV-01": "tests/orders.test.js::refund 1", "INV-02": "tests/control.test.js::refund 1" }),
  templates("vitest/surplus/project", surplusNames));

const primaryRoot = "/tmp/invariantly-vitest-report-fixtures/primary";
const alternateRoot = "/tmp/invariantly-vitest-report-fixtures/alternate";
const surplusRoot = "/tmp/invariantly-vitest-surplus-fixtures/project";
const report = (name: string) => join(fixtures, name);

/** Every report fixture, in the setups the existing tests use. */
const CASES: { name: string; setup: () => string; args: string[] }[] = [
  { name: "vitest full.json", setup: vitestProject, args: ["--report", report("vitest/full.json"), "--report-root", primaryRoot] },
  { name: "vitest full.xml", setup: vitestProject, args: ["--report", report("vitest/full.xml")] },
  { name: "vitest alternate-root.json", setup: vitestProject, args: ["--report", report("vitest/alternate-root.json"), "--report-root", alternateRoot] },
  { name: "vitest shards", setup: vitestProject, args: ["--report", report("vitest/shard-1-of-2.json"), "--report", report("vitest/shard-2-of-2.json"), "--report-root", primaryRoot] },
  { name: "pytest xunit2 + integration", setup: pytestProject, args: ["--report", report("pytest/xunit2.xml"), "--report", report("pytest/integration.xml")] },
  { name: "pytest xunit1", setup: pytestProject, args: ["--report", report("pytest/xunit1.xml")] },
  ...["files.json", "files.xml", "each.json", "each.xml", "projects.json", "projects.xml", "each-projects.json", "each-projects.xml"].map((input) => ({
    name: `vitest surplus/${input}`, setup: surplusProject, args: ["--report", report(`vitest/surplus/${input}`), "--report-root", surplusRoot],
  })),
  { name: "empty report", setup: () => project("invariantly-provenance-empty-", rules(["INV-101"]), {
    "a.test.ts": 'it("[INV-101] counts", () => {});', "empty.json": '{"testResults":[]}',
  }), args: ["--report", "empty.json"] },
  { name: "invalid registry", setup: () => project("invariantly-provenance-invalid-", "version: 0\nrules: invalid\n", {
    "empty.json": '{"testResults":[]}',
  }), args: ["--report", "empty.json"] },
  { name: "unmapped report (exit 2)", setup: () => project("invariantly-provenance-unmapped-", rules(["INV-101"]), {
    "a.test.ts": 'it("[INV-101] counts", () => {});',
  }), args: ["--report", report("vitest/full.json")] },
];

/**
 * The output with the provenance additions of phase 2 taken out: the one `Provenance:` summary line and the
 * `provenance` fields of `--json`; and the additive `--json` fields of `--require-execution` (`notCovered`,
 * `executionRequired`; .ai/specs/2026-12-15-check-report-require-execution.md, asserted on their own below).
 * Everything else must stay byte-identical to the output recorded before phase 2.
 */
function withoutProvenance(output: { status: number | null; stdout: string; stderr: string }, root: string) {
  const strip = (text: string) => text.split("\n").filter((line) => !line.startsWith("Provenance: ")).join("\n");
  let stdout = output.stdout;
  if (stdout.startsWith("{")) {
    const doc = JSON.parse(stdout) as { provenance?: unknown; reports?: { provenance?: unknown }[]; notCovered?: unknown; executionRequired?: unknown };
    delete doc.provenance;
    delete doc.notCovered;
    delete doc.executionRequired;
    for (const entry of doc.reports ?? []) delete entry.provenance;
    stdout = `${JSON.stringify(doc, null, 2)}\n`;
  }
  const normalize = (text: string) => text.replaceAll(root, "<project>").replaceAll(fixtures, "<fixtures>/");
  return { status: output.status, stdout: normalize(strip(stdout)), stderr: normalize(strip(output.stderr)) };
}

describe("characterization: check --report without sidecars", () => {
  it("precondition: the temporary directory is not inside a git repository (otherwise HEAD would be found)", () => {
    const probe = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: tmpdir(), encoding: "utf8" });
    expect(probe.status, `TMPDIR ${tmpdir()} is inside a git repository; run the tests with TMPDIR outside one`).not.toBe(0);
  });

  it.each(CASES)("[INV-08] [INV-23] $name: same exit code and output as before provenance, locally and in a CI run", ({ setup, args }) => {
    const root = setup();
    const raw = [[], ["--json"]].map((flags) => run(root, [...args, ...flags]));
    const outputs = raw.map((output) => withoutProvenance(output, root));
    expect(outputs).toMatchSnapshot();
    // The only human addition is one `Provenance:` line, printed with the Executed summary (not for exit 2 or an invalid registry).
    const summary = /^Executed: /m.test(raw[0]!.stdout + raw[0]!.stderr);
    expect(`${raw[0]!.stdout}${raw[0]!.stderr}`.split("\n").filter((line) => line.startsWith("Provenance: "))).toEqual(
      summary ? [`Provenance: not checked for ${args.filter((arg) => arg === "--report").length} reports (no manifest; see invariantly stamp)`] : [],
    );
    // With --json the only additions are the provenance fields: no sidecar, no repository, no CI run here.
    if (raw[1]!.status !== 2) {
      const doc = JSON.parse(raw[1]!.stdout) as { provenance: unknown; reports: { provenance: { status: string; olderThanCommit: null } }[] };
      expect(doc.provenance).toEqual({ required: false, commit: null, run: null });
      expect(doc.reports.map(({ provenance }) => [provenance.status, provenance.olderThanCommit])).toEqual(doc.reports.map(() => ["missing", null]));
      // Without --require-execution: the not-covered rules are listed, the flag is reported off, and `ok` is unchanged.
      const facts = doc as unknown as { executionRequired: boolean; notCovered: { id: string }[]; ruleFacts: { id: string; linked: boolean; executed: string }[] };
      expect(facts.executionRequired).toBe(false);
      expect(facts.notCovered.map(({ id }) => id)).toEqual(facts.ruleFacts.filter((rule) => rule.linked && rule.executed === "unknown").map(({ id }) => id));
    }
    // In a CI run (GITHUB_ACTIONS=true) outside a git repository nothing else changes either.
    expect([[], ["--json"]].map((flags) => withoutProvenance(run(root, [...args, ...flags], ciEnv), root))).toEqual(outputs);
  });
});

// ---------------------------------------------------------------------------------------------
// The measurement's scenario as a synthetic two-commit project (fixtures/reports/provenance/GENERATED.md).

const COMMIT_A = "2026-12-14T09:59:16Z";
const COMMIT_B = "2026-12-14T14:11:05Z";
const COMMIT_C = "2026-12-14T14:12:06Z";
const TITLE = "[INV-01] pays a refund at most once";
const provenanceFixtures = join(fixtures, "provenance");
/** Tests that start several CLI processes get an explicit budget. */
const SLOW = 60_000;

interface Scenario {
  dir: string;
  a: string;
  b: string;
  c: string;
  checkout(commit: string): void;
}

/** A quiet git repository: A (test active), B (the test becomes a runtime skip), C (docs only); HEAD at B; reports in `reports/`. */
function scenario(): Scenario {
  const dir = mkdtempSync(join(tmpdir(), "invariantly-provenance-repo-"));
  directories.push(dir);
  const git = (date: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir, encoding: "utf8", env: { ...localEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git(COMMIT_A, "init", "-q");
  quietRepo((...args: string[]) => git(COMMIT_A, ...args));
  writeFileSync(join(dir, "invariants.yaml"), rules(["INV-01"]).replace("An order is paid before shipment.", "A refund is paid at most once."));
  mkdirSync(join(dir, "test"));
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "test/refund.test.ts"), `import { it } from "vitest";\nit(${JSON.stringify(TITLE)}, () => {});\n`);
  writeFileSync(join(dir, "docs/status.md"), "# Status\n");
  git(COMMIT_A, "add", "-A");
  git(COMMIT_A, "commit", "-q", "-m", "A");
  const a = git(COMMIT_A, "rev-parse", "HEAD");
  writeFileSync(join(dir, "test/refund.test.ts"), `import { it } from "vitest";\nit.skipIf(!process.env.REFUND_DB)(${JSON.stringify(TITLE)}, () => {});\n`);
  git(COMMIT_B, "commit", "-q", "-am", "B");
  const b = git(COMMIT_B, "rev-parse", "HEAD");
  writeFileSync(join(dir, "docs/status.md"), "# Status\n\nOne more line.\n");
  git(COMMIT_C, "commit", "-q", "-am", "C");
  const c = git(COMMIT_C, "rev-parse", "HEAD");
  mkdirSync(join(dir, "reports"));
  for (const name of ["A.json", "B.json", "A.xml", "B.xml"]) cpSync(join(provenanceFixtures, name), join(dir, "reports", name));
  const checkout = (commit: string) => { git(COMMIT_C, "checkout", "-q", "--detach", commit); };
  checkout(b);
  return { dir, a, b, c, checkout };
}

const ciRun = (id: string, attempt = "1") => ({ GITHUB_ACTIONS: "true", GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt });

/** `invariantly stamp` in-process at `commit` (then back at B), as the test job of run `run` would. */
async function stampAt(s: Scenario, commit: string, report: string, run?: Record<string, string>) {
  s.checkout(commit);
  try {
    return await stamp([report], { env: run ?? {}, cwd: s.dir, tool: "@invariantly/cli@test" });
  } finally {
    s.checkout(s.b);
  }
}

interface Provenance { status: string; commit: string | null; run: unknown; reasons: string[]; startTime: string | null; olderThanCommit: boolean | null }
interface Doc { ok: boolean; reports: { path: string; provenance: Provenance }[]; provenance: unknown; warnings: { code: string; message: string; path: string }[] }

/** `check --report …` in the scenario, human and `--json`, with the given environment, plus the run without sidecars. */
function check(s: Scenario, reports: string[], ci?: Record<string, string>) {
  const env = { ...localEnv, ...ci };
  const args = reports.flatMap((report) => ["--report", report]);
  const human = run(s.dir, args, env);
  const json = run(s.dir, [...args, "--json"], env);
  return { human, json, doc: JSON.parse(json.stdout) as Doc };
}

/** The same invocation with every sidecar moved away: the 0.0.12 behaviour (see the characterization above). */
function withoutSidecars(s: Scenario, reports: string[], ci?: Record<string, string>) {
  const moved = reports.map((report) => join(s.dir, `${report}.provenance.json`)).filter((path) => existsSync(path));
  for (const path of moved) renameSync(path, `${path}.away`);
  try {
    return run(s.dir, [...reports.flatMap((report) => ["--report", report]), "--json"], { ...localEnv, ...ci });
  } finally {
    for (const path of moved) renameSync(`${path}.away`, path);
  }
}

const codes = (doc: Doc) => doc.warnings.map(({ code }) => code).filter((code) => code.startsWith("report-provenance") || code === "report-older-than-commit");

describe.each(["json", "xml"] as const)("the Measured table in advisory mode (%s reports)", (ext) => {
  const A = `reports/A.${ext}`;
  const B = `reports/B.${ext}`;

  it("[INV-08] cases 1-3, 5, 9, 10: stamped reports keep 0.0.12's exit code and warn only for the stale one", async () => {
    const s = scenario();
    expect((await stampAt(s, s.a, A, ciRun("101"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);

    // Case 1: B at B in run 102/1: match; the rule was skipped at B, so exit 1 as in 0.0.12.
    const one = check(s, [B], ciRun("102"));
    expect(one.json.status).toBe(1);
    expect(withoutSidecars(s, [B], ciRun("102")).status).toBe(1);
    expect(one.doc.reports[0]!.provenance).toEqual({
      status: "match", commit: s.b, run: { provider: "github", id: "102", attempt: "1" }, reasons: [],
      startTime: "2026-12-14T14:11:09.614Z", olderThanCommit: false,
    });
    expect(one.doc.provenance).toEqual({ required: false, commit: s.b, run: { provider: "github", id: "102", attempt: "1" } });
    expect(codes(one.doc)).toEqual([]);
    expect(one.human.status).toBe(1);
    expect(one.human.stderr).toContain(`Provenance: 1 of 1 reports match this commit (${s.b.slice(0, 7)}) and run (102 attempt 1)\n`);

    // Case 2: B + A at B: the 0.0.12 false green stays (exit 0), now with two warnings for A.
    for (const order of [[B, A], [A, B]]) {
      const two = check(s, order, ciRun("102"));
      expect(two.json.status).toBe(0);
      expect(withoutSidecars(s, order, ciRun("102")).status).toBe(0);
      const stale = two.doc.reports.find((report) => report.path === A)!.provenance;
      expect(stale).toMatchObject({ status: "mismatch", commit: s.a, reasons: ["commit", "run"], olderThanCommit: true });
      expect(two.doc.reports.find((report) => report.path === B)!.provenance.status).toBe("match");
      expect(codes(two.doc)).toEqual(["report-provenance-mismatch", "report-older-than-commit"]);
      expect(two.doc.warnings.filter(({ path }) => path === A).map(({ message }) => message)).toEqual(expect.arrayContaining([
        `${A}: provenance mismatch: commit ${s.a.slice(0, 7)} ≠ HEAD ${s.b.slice(0, 7)}; run 101 ≠ 102; its evidence still counts (use --require-provenance to refuse it)`,
        `${A}: report started 2026-12-14T14:10:10.522Z, before the HEAD commit ${s.b.slice(0, 7)} was committed 2026-12-14T14:11:05.000Z; its evidence still counts`,
      ]));
      expect(two.human.status).toBe(0);
      expect(two.human.stderr).toContain(`⚠ ${A}: provenance mismatch: commit ${s.a.slice(0, 7)} ≠ HEAD ${s.b.slice(0, 7)}; run 101 ≠ 102`);
      expect(two.human.stdout).toContain(`Provenance: 1 of 2 reports match this commit (${s.b.slice(0, 7)}) and run (102 attempt 1); 1 mismatch\n`);
    }

    // Case 3: A alone at B.
    const three = check(s, [A], ciRun("102"));
    expect(three.json.status).toBe(0);
    expect(withoutSidecars(s, [A], ciRun("102")).status).toBe(0);
    expect(three.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["commit", "run"], olderThanCommit: true });
    expect(codes(three.doc)).toEqual(["report-provenance-mismatch", "report-older-than-commit"]);

    // Case 5: B (an artifact of run 102) checked in run 103: run mismatch, fresh, exit 1 as in 0.0.12.
    const five = check(s, [B], ciRun("103"));
    expect(five.json.status).toBe(1);
    expect(five.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["run"], olderThanCommit: false });
    expect(codes(five.doc)).toEqual(["report-provenance-mismatch"]);

    // Case 9: a re-run of the check job (attempt 2) at the same commit: attempt 1 ≤ 2 matches (Q7).
    const nine = check(s, [B], ciRun("102", "2"));
    expect(nine.json.status).toBe(1);
    expect(nine.doc.reports[0]!.provenance.status).toBe("match");
    expect(codes(nine.doc)).toEqual([]);
    // The human line says the matching report came from an earlier attempt; the status stays `match`.
    expect(nine.human.stderr).toContain(`Provenance: 1 of 1 reports match this commit (${s.b.slice(0, 7)}) and run (102 attempt 2); 1 from an earlier attempt\n`);
    // The other way round (manifest attempt 3, check in attempt 2) is an `attempt` mismatch. stamp refuses to
    // re-label the same report bytes with another attempt, so the sidecar is removed first.
    rmSync(join(s.dir, `${B}.provenance.json`));
    expect((await stampAt(s, s.b, B, ciRun("102", "3"))).exitCode).toBe(0);
    const later = check(s, [B], ciRun("102", "2"));
    expect(later.json.status).toBe(1);
    expect(later.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["attempt"] });
    expect(later.doc.warnings.find(({ code }) => code === "report-provenance-mismatch")?.message).toContain("attempt 3 > 2");

    // Case 10: local (no run identity): only the commit is compared; the run in the manifest is not; no heuristic.
    const ten = check(s, [B]);
    expect(ten.json.status).toBe(1);
    expect(ten.doc.reports[0]!.provenance).toMatchObject({ status: "match", olderThanCommit: null });
    expect(ten.doc.provenance).toEqual({ required: false, commit: s.b, run: null });
    expect(ten.human.stderr).toContain(`Provenance: 1 of 1 reports match this commit (${s.b.slice(0, 7)}); run not compared\n`);
  }, SLOW);

  it("[INV-08] case 4: a copy of A cannot be stamped at B; without a sidecar it is missing and, in CI, older than HEAD", async () => {
    const s = scenario();
    cpSync(join(s.dir, A), join(s.dir, `reports/copy.${ext}`));
    const refused = await stampAt(s, s.b, `reports/copy.${ext}`, ciRun("102"));
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr.join("\n")).toContain("before HEAD was committed 2026-12-14T14:11:05.000Z");
    expect(existsSync(join(s.dir, `reports/copy.${ext}.provenance.json`))).toBe(false);
    const four = check(s, [`reports/copy.${ext}`], ciRun("102"));
    expect(four.json.status).toBe(0);
    expect(four.doc.reports[0]!.provenance).toMatchObject({ status: "missing", commit: null, run: null, reasons: [], olderThanCommit: true });
    expect(codes(four.doc)).toEqual(["report-older-than-commit"]);
    expect(four.human.stdout).toContain("Provenance: not checked for 1 reports (no manifest; see invariantly stamp)\n");
  }, SLOW);

  it("[INV-08] case 6: at A, A and a newer B from another commit: both mismatch, the heuristic is silent, exit as without sidecars", async () => {
    const s = scenario();
    expect((await stampAt(s, s.a, A, ciRun("101"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    s.checkout(s.a);
    const six = check(s, [A, B], ciRun("105"));
    expect(six.json.status).toBe(withoutSidecars(s, [A, B], ciRun("105")).status);
    expect(six.json.status).toBe(0);
    expect(six.doc.reports.map((report) => [report.provenance.status, report.provenance.reasons, report.provenance.olderThanCommit])).toEqual([
      ["mismatch", ["run"], false], ["mismatch", ["commit", "run"], false],
    ]);
    expect(codes(six.doc)).toEqual(["report-provenance-mismatch", "report-provenance-mismatch"]);
    expect(six.human.stdout).toContain(`Provenance: 0 of 2 reports match this commit (${s.a.slice(0, 7)}) and run (105 attempt 1); 2 mismatch\n`);
  }, SLOW);

  it("[INV-08] case 7: an old report with its start time rewritten and stamped at B matches (not tamper-proof, by design)", async () => {
    const s = scenario();
    const path = join(s.dir, A);
    const text = readFileSync(path, "utf8");
    writeFileSync(path, ext === "json"
      ? text.replace('"startTime":1797257410522', `"startTime":${Date.parse("2026-12-14T14:11:30.000Z")}`)
      : text.replace('timestamp="2026-12-14T14:10:10.522Z"', 'timestamp="2026-12-14T14:11:30.000Z"'));
    expect((await stampAt(s, s.b, A, ciRun("102"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    const seven = check(s, [B, A], ciRun("102"));
    expect(seven.json.status).toBe(0);
    expect(seven.doc.reports.map((report) => report.provenance.status)).toEqual(["match", "match"]);
    expect(codes(seven.doc)).toEqual([]);
  }, SLOW);

  it("[INV-08] case 8: B checked at a later docs-only commit C: mismatch and older than HEAD, exit 1 as in 0.0.12", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    s.checkout(s.c);
    const eight = check(s, [B], ciRun("104"));
    expect(eight.json.status).toBe(1);
    expect(withoutSidecars(s, [B], ciRun("104")).status).toBe(1);
    expect(eight.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["commit", "run"], olderThanCommit: true });
    expect(codes(eight.doc)).toEqual(["report-provenance-mismatch", "report-older-than-commit"]);
  }, SLOW);

  it("[INV-08] a report changed after stamping is a hash mismatch; the exit code stays", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    // One more trailing newline: the same entries, other bytes.
    writeFileSync(join(s.dir, B), readFileSync(join(s.dir, B), "utf8") + "\n");
    const changed = check(s, [B], ciRun("102"));
    expect(changed.json.status).toBe(1);
    expect(changed.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["hash"] });
    expect(changed.doc.warnings.find(({ code }) => code === "report-provenance-mismatch")?.message).toMatch(/report changed after stamping \(sha256 [0-9a-f]{7} ≠ [0-9a-f]{7}\)/);
  }, SLOW);
});

describe("the Delta scenarios without a sidecar (Q8 as answered, D35)", () => {
  it("[INV-08] local run, report written before the last commit: no warning, olderThanCommit null, exit as without provenance", () => {
    const s = scenario();
    s.checkout(s.c);
    const local = check(s, ["reports/B.json"]);
    expect(local.json.status).toBe(1);
    expect(local.doc.reports[0]!.provenance).toEqual({
      status: "missing", commit: null, run: null, reasons: [], startTime: "2026-12-14T14:11:09.614Z", olderThanCommit: null,
    });
    expect(codes(local.doc)).toEqual([]);
    expect(local.human.stderr).not.toMatch(/older|provenance mismatch/);
  }, SLOW);

  it("[INV-08] in a CI run the same report gets report-older-than-commit and still counts", () => {
    const s = scenario();
    s.checkout(s.c);
    const ci = check(s, ["reports/A.json"], ciRun("104"));
    expect(ci.json.status).toBe(0);
    expect(ci.doc.ok).toBe(true);
    expect(ci.doc.reports[0]!.provenance).toMatchObject({ status: "missing", olderThanCommit: true });
    expect(codes(ci.doc)).toEqual(["report-older-than-commit"]);
    expect(ci.human.stderr).toContain(`⚠ reports/A.json: report started 2026-12-14T14:10:10.522Z, before the HEAD commit ${s.c.slice(0, 7)} was committed 2026-12-14T14:12:06.000Z; its evidence still counts\n`);
    // Strict mode never refuses a report for its start time alone, so this warning gets no --require-provenance hint.
    expect(ci.doc.warnings.find(({ code }) => code === "report-older-than-commit")?.message).not.toContain("--require-provenance");
  }, SLOW);

  it("[INV-08] GITHUB_ACTIONS=true without GITHUB_RUN_ID: no run identity, so no heuristic and no run comparison", () => {
    const s = scenario();
    s.checkout(s.c);
    const odd = check(s, ["reports/A.json"], { GITHUB_ACTIONS: "true" });
    expect(odd.json.status).toBe(0);
    expect(odd.doc.provenance).toEqual({ required: false, commit: s.c, run: null });
    expect(odd.doc.reports[0]!.provenance.olderThanCommit).toBeNull();
    expect(codes(odd.doc)).toEqual([]);
  }, SLOW);
});

describe("pytest JUnit fixtures", () => {
  it("[INV-08] stamped pytest reports match in the run that stamped them and mismatch at a later commit, exit codes unchanged", async () => {
    const root = pytestProject();
    const git = (date: string, ...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
        cwd: root, encoding: "utf8", env: { ...localEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    // The fixtures started 2026-12-12T20:19:38+01:00 (19:19:38Z); the commit is earlier, the next one later.
    git("2026-12-12T19:00:00Z", "init", "-q");
    quietRepo((...args: string[]) => git("2026-12-12T19:00:00Z", ...args));
    git("2026-12-12T19:00:00Z", "add", "-A");
    git("2026-12-12T19:00:00Z", "commit", "-q", "-m", "first");
    const first = git("2026-12-12T19:00:00Z", "rev-parse", "HEAD");
    const names = ["xunit2.xml", "integration.xml"];
    for (const name of names) cpSync(join(fixtures, "pytest", name), join(root, name));
    const stamped = await stamp(names, { env: ciRun("7"), cwd: root, tool: "@invariantly/cli@test" });
    expect(stamped.exitCode, stamped.stderr.join("\n")).toBe(0);
    const args = names.flatMap((name) => ["--report", name]);
    const env = { ...localEnv, ...ciRun("7") };
    const same = run(root, [...args, "--json"], env);
    const doc = JSON.parse(same.stdout) as Doc;
    expect(same.status).toBe(1);
    expect(doc.reports.map((report) => report.provenance)).toEqual([
      { status: "match", commit: first, run: { provider: "github", id: "7", attempt: "1" }, reasons: [], startTime: "2026-12-12T19:19:38.225Z", olderThanCommit: false },
      { status: "match", commit: first, run: { provider: "github", id: "7", attempt: "1" }, reasons: [], startTime: "2026-12-12T19:19:38.410Z", olderThanCommit: false },
    ]);
    expect(codes(doc)).toEqual([]);
    git("2026-12-13T08:00:00Z", "commit", "-q", "--allow-empty", "-m", "later");
    const later = run(root, [...args, "--json"], { ...localEnv, ...ciRun("8") });
    expect(later.status).toBe(1);
    expect(codes(JSON.parse(later.stdout) as Doc)).toEqual([
      "report-provenance-mismatch", "report-older-than-commit", "report-provenance-mismatch", "report-older-than-commit",
    ]);
    // The same invocation without sidecars: same exit code.
    for (const name of names) rmSync(join(root, `${name}.provenance.json`));
    expect(run(root, [...args, "--json"], { ...localEnv, ...ciRun("8") }).status).toBe(1);
  }, SLOW);
});

describe("sidecars that cannot be used", () => {
  /** A project in a git repository with one passing report, stamped; `damage` then changes the sidecar. */
  async function damaged(damage: (sidecar: string, dir: string) => void) {
    const s = scenario();
    expect((await stampAt(s, s.a, "reports/A.json", ciRun("101"))).exitCode).toBe(0);
    s.checkout(s.a);
    const sidecar = join(s.dir, "reports/A.json.provenance.json");
    damage(sidecar, s.dir);
    const trace = join(s.dir, "..", `${s.dir.split(/[\\/]/).at(-1)}-fs.jsonl`);
    directories.push(trace);
    const traced = spawnSync(process.execPath, ["--import", fsPreload, bin, "check", "--report", "reports/A.json", "--json"], {
      cwd: s.dir, encoding: "utf8", timeout: 10_000, env: { ...localEnv, ...ciRun("101"), INVARIANTLY_FS_TRACE: trace },
    });
    const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; call: string; path: string });
    return { s, sidecar, status: traced.status, doc: JSON.parse(traced.stdout) as Doc, stderr: traced.stderr, entries };
  }

  const cases: { name: string; damage: (sidecar: string, dir: string) => void; detail: string; opened: boolean; skip?: boolean }[] = [
    { name: "a symbolic link", detail: "is a symbolic link", opened: false, skip: process.platform === "win32", damage: (sidecar, dir) => {
      renameSync(sidecar, join(dir, "elsewhere.json"));
      symlinkSync(join(dir, "elsewhere.json"), sidecar);
    } },
    { name: "a directory", detail: "is not a regular file", opened: false, damage: (sidecar) => {
      rmSync(sidecar);
      mkdirSync(sidecar);
      writeFileSync(join(sidecar, "inner.json"), "{}");
    } },
    { name: "oversized", detail: "exceeds 64 KiB", opened: false, damage: (sidecar) => {
      const manifest = JSON.parse(readFileSync(sidecar, "utf8")) as Record<string, unknown>;
      writeFileSync(sidecar, JSON.stringify({ ...manifest, padding: "x".repeat(64 * 1024) }));
    } },
    { name: "not valid JSON", detail: "is not valid UTF-8 JSON", opened: true, damage: (sidecar) => writeFileSync(sidecar, '{"invariantlyProvenance": 1,') },
    { name: "not a manifest", detail: "commit is not a 40-character hex id", opened: true, damage: (sidecar) => writeFileSync(sidecar, '{"invariantlyProvenance": 1, "commit": "HEAD"}') },
  ];

  it.each(cases)("[INV-08] [INV-23] a sidecar that is $name is a malformed-manifest warning and is never read further; exit unchanged", async ({ damage, detail, opened, skip }) => {
    if (skip) return;
    const { status, doc, entries, sidecar } = await damaged(damage);
    expect(status).toBe(0);
    expect(doc.ok).toBe(true);
    expect(doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", commit: null, run: null, reasons: ["malformed manifest"] });
    expect(doc.warnings.filter(({ code }) => code === "report-provenance-mismatch").map(({ message }) => message)).toEqual([
      `reports/A.json: provenance mismatch: malformed manifest: reports/A.json.provenance.json ${detail}; its evidence still counts (use --require-provenance to refuse it)`,
    ]);
    // The sidecar is inspected without following it; it is opened (read-only) only when it is a regular file within 64 KiB,
    // and nothing under or behind it is opened. (Test discovery may list a directory, as it lists every directory.)
    const opens = entries.filter(({ kind, call }) => kind === "open" || call === "readFile");
    expect(opens.filter(({ path }) => path === sidecar).length).toBe(opened ? 1 : 0);
    expect(opens.filter(({ path }) => path.startsWith(sidecar + "/") || path.startsWith(sidecar + "\\") || path.endsWith("elsewhere.json"))).toEqual([]);
    expect(entries.filter(({ path }) => path === sidecar).every(({ call }) => ["lstat", "open", "readdir"].includes(call))).toBe(true);
    expect(entries.every(({ kind }) => kind !== "write")).toBe(true);
  }, SLOW);

  it("[INV-08] an unknown manifest version is reported as unsupported", async () => {
    const { status, doc } = await damaged((sidecar) => {
      const manifest = JSON.parse(readFileSync(sidecar, "utf8")) as Record<string, unknown>;
      writeFileSync(sidecar, JSON.stringify({ ...manifest, invariantlyProvenance: 2 }));
    });
    expect(status).toBe(0);
    expect(doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["unsupported manifest version"] });
    expect(doc.warnings.find(({ code }) => code === "report-provenance-mismatch")?.message).toContain("unsupported manifest version: reports/A.json.provenance.json version 2");
  }, SLOW);

  it("[INV-08] unknown keys in a manifest are ignored", async () => {
    const { doc } = await damaged((sidecar) => {
      const manifest = JSON.parse(readFileSync(sidecar, "utf8")) as Record<string, unknown>;
      writeFileSync(sidecar, JSON.stringify({ ...manifest, signature: "none", extra: { nested: true } }));
    });
    expect(doc.reports[0]!.provenance.status).toBe("match");
  }, SLOW);

  it("[INV-08] outside a git repository a sidecar cannot be checked: report-provenance-unchecked, exit unchanged", async () => {
    const s = scenario();
    expect((await stampAt(s, s.a, "reports/A.json", ciRun("101"))).exitCode).toBe(0);
    rmSync(join(s.dir, ".git"), { recursive: true, force: true });
    const unchecked = check(s, ["reports/A.json"], ciRun("101"));
    expect(unchecked.json.status).toBe(0);
    expect(unchecked.doc.provenance).toEqual({ required: false, commit: null, run: { provider: "github", id: "101", attempt: "1" } });
    expect(unchecked.doc.reports[0]!.provenance).toMatchObject({ status: "unchecked", commit: s.a, reasons: [], olderThanCommit: null });
    expect(codes(unchecked.doc)).toEqual(["report-provenance-unchecked"]);
    expect(unchecked.doc.warnings.find(({ code }) => code === "report-provenance-unchecked")?.message)
      .toMatch(/^reports\/A\.json: provenance not checked: no HEAD commit to compare with \(no git repository found at or above .*\); its evidence still counts \(use --require-provenance to refuse it\)$/);
    expect(unchecked.human.stdout).toContain("Provenance: 0 of 1 reports match (no HEAD commit to compare with); 1 not checked\n");
  }, SLOW);
});

it("[INV-05] [INV-06] [INV-23] in a repository, check --report also reads only the sidecar and .git, writes nothing and starts no process", async () => {
  const s = scenario();
  expect((await stampAt(s, s.b, "reports/B.json", ciRun("102"))).exitCode).toBe(0);
  const trace = `${s.dir}-fs.jsonl`;
  const imports = `${s.dir}-imports.jsonl`;
  directories.push(trace, imports);
  const traced = spawnSync(process.execPath, ["--import", importPreload, "--import", fsPreload, bin, "check", "--report", "reports/B.json", "--json"], {
    cwd: s.dir, encoding: "utf8", timeout: 10_000,
    env: { ...localEnv, ...ciRun("102"), PATH: "", INVARIANTLY_FS_TRACE: trace, INVARIANTLY_IMPORT_TRACE: imports },
  });
  expect(traced.status, traced.stderr).toBe(1);
  expect((JSON.parse(traced.stdout) as Doc).reports[0]!.provenance.status).toBe("match");
  const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; call: string; path: string; flags?: number });
  const loaded = new Set(readFileSync(imports, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { url: string }).url)
    .filter((url) => url.startsWith("file:")).map((url) => fileURLToPath(url)));
  const pkg = fileURLToPath(new URL("..", import.meta.url));
  const node = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
  const allowed = (path: string, call: string) => (call === "readdir" && (path === s.dir || path.startsWith(s.dir + "/") || path.startsWith(s.dir + "\\")))
    || loaded.has(path) || path === imports || path.startsWith(pkg) || path.startsWith(node)
    || path === s.dir || path === join(s.dir, "invariants.yaml") || path.startsWith(join(s.dir, "test"))
    || path === join(s.dir, "reports/B.json") || path === join(s.dir, "reports/B.json.provenance.json")
    || path === join(s.dir, ".git") || path.startsWith(join(s.dir, ".git") + "/") || path.startsWith(join(s.dir, ".git") + "\\")
    // Probe states (phase 1c): the probe file beside the registry is looked up with `lstat` only (it does not exist here).
    || (path === join(s.dir, "invariants.probes.yaml") && call === "lstat");
  expect(entries.filter(({ path, call }) => !allowed(path, call)).map(({ path }) => path)).toEqual([]);
  // Read-only: no write call, no open with a write flag, no child process.
  expect(entries.every(({ kind }) => ["read", "open", "stat"].includes(kind))).toBe(true);
  for (const { flags, path } of entries.filter(({ kind }) => kind === "open")) expect((flags ?? 0) & 3, path).toBe(0);
  // HEAD, the ref it names and HEAD's commit object are what it opens in .git.
  expect(entries.some(({ path }) => path === join(s.dir, ".git", "HEAD"))).toBe(true);
  // No file under docs/ and no other report is opened; neither is anything a report names.
  expect(entries.filter(({ kind, call }) => kind === "open" || call === "readFile")
    .some(({ path }) => path.startsWith(join(s.dir, "docs")) || path.includes("A.json") || path.endsWith(".xml"))).toBe(false);
  const urls = readFileSync(imports, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { url: string }).url);
  expect(urls.every((url) => !/^node:(net|http|https|http2|tls|dgram|dns)(\/|$)/.test(url))).toBe(true);
  // The fs-trace preload records every child process as kind "spawn" (it imports child_process itself to do so).
  expect(entries.filter(({ kind }) => kind === "spawn")).toEqual([]);
}, SLOW);

it("[INV-23] the expected identity reads only GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT from the environment", async () => {
  const read = new Set<string>();
  const env = new Proxy({ GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "2", GITHUB_TOKEN: "ghs_secret", ANTHROPIC_API_KEY: "sk" } as Record<string, string>, {
    get(target, key) {
      if (typeof key === "string") read.add(key);
      return target[key as string];
    },
    ownKeys() { throw new Error("the environment is never enumerated"); },
  });
  const s = scenario();
  const identity = await expectedIdentity(s.dir, env);
  expect(identity).toEqual({ commit: s.b, committedAt: "2026-12-14T14:11:05.000Z", run: { provider: "github", id: "102", attempt: "2" } });
  expect([...read].sort()).toEqual(["GITHUB_ACTIONS", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID"]);
}, SLOW);


describe("comparison details", () => {
  /** Rewrites one stamped sidecar's manifest. */
  const edit = (s: Scenario, report: string, change: (manifest: { run: { attempt: string }; report: { bytes: number; sha256: string } }) => void) => {
    const path = join(s.dir, `${report}.provenance.json`);
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    change(manifest);
    writeFileSync(path, JSON.stringify(manifest));
  };

  it("[INV-08] compares run attempts as numbers, not as strings (9 ≤ 10 matches, 10 > 9 is an attempt mismatch)", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json", ciRun("102", "9"))).exitCode).toBe(0);
    // As strings, "9" > "10": a string comparison would wrongly call this an attempt mismatch.
    const nine = check(s, ["reports/B.json"], ciRun("102", "10"));
    expect(nine.json.status).toBe(1);
    expect(nine.doc.reports[0]!.provenance).toMatchObject({ status: "match", run: { id: "102", attempt: "9" }, reasons: [] });
    expect(codes(nine.doc)).toEqual([]);

    edit(s, "reports/B.json", (manifest) => { manifest.run.attempt = "10"; });
    // As strings, "10" > "9" is false: a string comparison would wrongly call this a match.
    const ten = check(s, ["reports/B.json"], ciRun("102", "9"));
    expect(ten.json.status).toBe(1);
    expect(ten.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", run: { id: "102", attempt: "10" }, reasons: ["attempt"] });
    expect(ten.doc.warnings.find(({ code }) => code === "report-provenance-mismatch")?.message).toContain("attempt 10 > 9");
  }, SLOW);

  it("[INV-08] a manifest whose sha256 matches but whose report.bytes differs is a hash mismatch", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json", ciRun("102"))).exitCode).toBe(0);
    const size = readFileSync(join(s.dir, "reports/B.json")).length;
    edit(s, "reports/B.json", (manifest) => {
      expect(manifest.report.bytes).toBe(size);
      manifest.report.bytes = size + 1;
    });
    const result = check(s, ["reports/B.json"], ciRun("102"));
    expect(result.json.status).toBe(1);
    expect(result.doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["hash"] });
    expect(codes(result.doc)).toEqual(["report-provenance-mismatch"]);
  }, SLOW);
});

// ---------------------------------------------------------------------------------------------
// Strict mode (.ai/specs/2026-12-14-report-provenance.md, phase 3): `--require-provenance`, `--run-id`, `--run-attempt`.

/** `check --report … --require-provenance` (plus `extra`), human and `--json`; `doc` only when a document was printed. */
function strict(dir: string, reports: string[], ci?: Record<string, string>, extra: string[] = []) {
  const env = { ...localEnv, ...ci };
  const args = [...reports.flatMap((report) => ["--report", report]), "--require-provenance", ...extra];
  const human = run(dir, args, env);
  const json = run(dir, [...args, "--json"], env);
  return { human, json, doc: json.stdout ? JSON.parse(json.stdout) as Doc : undefined };
}

/** A strict refusal: exit 2 and nothing on stdout, with and without `--json`, the same message on stderr; its lines. */
function refusal(result: ReturnType<typeof strict>): string[] {
  expect([result.human.status, result.json.status], result.human.stderr).toEqual([2, 2]);
  expect([result.human.stdout, result.json.stdout]).toEqual(["", ""]);
  expect(result.json.stderr).toBe(result.human.stderr);
  // Nothing was checked: no rule result, no Executed or Provenance summary, no warning.
  expect(result.human.stderr).not.toMatch(/Executed:|Provenance:|⚠|✔/);
  return result.human.stderr.trimEnd().split("\n");
}

/** Not refused: the run went on and its document says provenance was required. */
function accepted(result: ReturnType<typeof strict>): Doc & { provenance: { required: boolean } } {
  expect(result.json.status).not.toBe(2);
  expect(result.human.status).toBe(result.json.status);
  const doc = result.doc! as Doc & { provenance: { required: boolean } };
  expect(doc.provenance.required).toBe(true);
  return doc;
}

const header = (refused: number, total: number) => `✖ --require-provenance: ${refused} of ${total} ${total === 1 ? "report" : "reports"} refused; nothing was checked`;
const MISSING = (path: string) => `${path}: provenance missing: no manifest at ${path}.provenance.json (run invariantly stamp on it in the job that ran the tests)`;

describe.each(["json", "xml"] as const)("the Measured table in strict mode (%s reports)", (ext) => {
  const A = `reports/A.${ext}`;
  const B = `reports/B.${ext}`;

  it("[INV-08] cases 1, 9, 10 pass with provenance required; cases 2, 3, 5 and a later attempt are refused with exit 2", async () => {
    const s = scenario();
    const [a, b] = [s.a.slice(0, 7), s.b.slice(0, 7)];
    expect((await stampAt(s, s.a, A, ciRun("101"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);

    // Case 1: match; the rule was skipped at B, so exit 1 as without --require-provenance.
    const one = strict(s.dir, [B], ciRun("102"));
    const doc = accepted(one);
    expect(one.json.status).toBe(1);
    expect(doc.provenance).toEqual({ required: true, commit: s.b, run: { provider: "github", id: "102", attempt: "1" } });
    expect(doc.reports[0]!.provenance.status).toBe("match");
    expect(one.human.stderr).toContain(`Provenance: required; 1 of 1 reports match this commit (${b}) and run (102 attempt 1)\n`);

    // Case 2: B + A, in either order: A is refused with its reasons, B is not named; exit 2, no document.
    for (const order of [[B, A], [A, B]]) {
      expect(refusal(strict(s.dir, order, ciRun("102")))).toEqual([header(1, 2), `${A}: provenance mismatch: commit ${a} ≠ HEAD ${b}; run 101 ≠ 102`]);
    }
    // Case 3: A alone.
    expect(refusal(strict(s.dir, [A], ciRun("102")))).toEqual([header(1, 1), `${A}: provenance mismatch: commit ${a} ≠ HEAD ${b}; run 101 ≠ 102`]);
    // Case 5: B, an artifact of run 102, checked in run 103.
    expect(refusal(strict(s.dir, [B], ciRun("103")))).toEqual([header(1, 1), `${B}: provenance mismatch: run 102 ≠ 103`]);

    // Case 9: a re-run of the check job (attempt 2) at the same commit: attempt 1 ≤ 2.
    const nine = strict(s.dir, [B], ciRun("102", "2"));
    expect(accepted(nine).reports[0]!.provenance.status).toBe("match");
    expect(nine.json.status).toBe(1);
    expect(nine.human.stderr).toContain(`Provenance: required; 1 of 1 reports match this commit (${b}) and run (102 attempt 2); 1 from an earlier attempt\n`);

    // Case 10: local, no run identity: the commit alone decides.
    const ten = strict(s.dir, [B]);
    expect(accepted(ten).provenance).toEqual({ required: true, commit: s.b, run: null });
    expect(ten.json.status).toBe(1);
    expect(ten.human.stderr).toContain(`Provenance: required; 1 of 1 reports match this commit (${b}); run not compared\n`);

    // A manifest from a later attempt than this run's is refused (stamp does not re-label the same bytes, so the
    // sidecar is removed first).
    rmSync(join(s.dir, `${B}.provenance.json`));
    expect((await stampAt(s, s.b, B, ciRun("102", "3"))).exitCode).toBe(0);
    expect(refusal(strict(s.dir, [B], ciRun("102", "2")))).toEqual([header(1, 1), `${B}: provenance mismatch: attempt 3 > 2`]);
  }, SLOW);

  it("[INV-08] case 4: a copy of A that stamp refused has no manifest and is refused as missing", async () => {
    const s = scenario();
    const copy = `reports/copy.${ext}`;
    cpSync(join(s.dir, A), join(s.dir, copy));
    expect((await stampAt(s, s.b, copy, ciRun("102"))).exitCode).toBe(2);
    expect(refusal(strict(s.dir, [copy], ciRun("102")))).toEqual([header(1, 1), MISSING(copy)]);
  }, SLOW);

  it("[INV-08] case 6: at A, A and a newer B from another commit: both refused, each with its reasons", async () => {
    const s = scenario();
    expect((await stampAt(s, s.a, A, ciRun("101"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    s.checkout(s.a);
    expect(refusal(strict(s.dir, [A, B], ciRun("105")))).toEqual([
      header(2, 2), `${A}: provenance mismatch: run 101 ≠ 105`, `${B}: provenance mismatch: commit ${s.b.slice(0, 7)} ≠ HEAD ${s.a.slice(0, 7)}; run 102 ≠ 105`,
    ]);
  }, SLOW);

  it("[INV-08] case 7: an old report with its start time rewritten and stamped at B passes strict mode too (not tamper-proof, by design)", async () => {
    const s = scenario();
    const path = join(s.dir, A);
    const text = readFileSync(path, "utf8");
    writeFileSync(path, ext === "json"
      ? text.replace('"startTime":1797257410522', `"startTime":${Date.parse("2026-12-14T14:11:30.000Z")}`)
      : text.replace('timestamp="2026-12-14T14:10:10.522Z"', 'timestamp="2026-12-14T14:11:30.000Z"'));
    expect((await stampAt(s, s.b, A, ciRun("102"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    const seven = strict(s.dir, [B, A], ciRun("102"));
    expect(seven.json.status).toBe(0);
    expect(accepted(seven).reports.map((report) => report.provenance.status)).toEqual(["match", "match"]);
    expect(seven.human.stdout).toContain(`Provenance: required; 2 of 2 reports match this commit (${s.b.slice(0, 7)}) and run (102 attempt 1)\n`);
  }, SLOW);

  it("[INV-08] case 8: B checked at a later docs-only commit C is refused (a report belongs to one commit)", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    s.checkout(s.c);
    expect(refusal(strict(s.dir, [B], ciRun("104")))).toEqual([header(1, 1), `${B}: provenance mismatch: commit ${s.b.slice(0, 7)} ≠ HEAD ${s.c.slice(0, 7)}; run 102 ≠ 104`]);
  }, SLOW);

  it("[INV-08] a report changed after stamping is refused as a hash mismatch", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, B, ciRun("102"))).exitCode).toBe(0);
    writeFileSync(join(s.dir, B), readFileSync(join(s.dir, B), "utf8") + "\n");
    const lines = refusal(strict(s.dir, [B], ciRun("102")));
    expect(lines[0]).toBe(header(1, 1));
    expect(lines[1]).toMatch(new RegExp(`^${B.replace(".", "\\.")}: provenance mismatch: report changed after stamping \\(sha256 [0-9a-f]{7} ≠ [0-9a-f]{7}\\)$`));
  }, SLOW);
});

describe("strict mode: sets of reports", () => {
  it("[INV-08] one of two reports refused: only it is named, with its reason; the good report alone passes with exit 0", async () => {
    const s = scenario();
    expect((await stampAt(s, s.a, "reports/A.json", ciRun("101"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, "reports/B.json", ciRun("102"))).exitCode).toBe(0);
    s.checkout(s.a);
    const lines = refusal(strict(s.dir, ["reports/A.json", "reports/B.json"], ciRun("101")));
    expect(lines).toEqual([header(1, 2), `reports/B.json: provenance mismatch: commit ${s.b.slice(0, 7)} ≠ HEAD ${s.a.slice(0, 7)}; run 102 ≠ 101`]);
    expect(lines.some((line) => line.startsWith("reports/A.json"))).toBe(false);
    // Without --require-provenance the same pair exits 0 (advisory): the refusal is strict mode's alone.
    expect(run(s.dir, ["--report", "reports/A.json", "--report", "reports/B.json"], { ...localEnv, ...ciRun("101") }).status).toBe(0);
    const good = strict(s.dir, ["reports/A.json"], ciRun("101"));
    expect(good.json.status).toBe(0);
    expect(accepted(good).ok).toBe(true);
    expect(good.human.stdout).toContain(`Provenance: required; 1 of 1 reports match this commit (${s.a.slice(0, 7)}) and run (101 attempt 1)\n`);
  }, SLOW);

  it("[INV-08] a report with zero entries still needs provenance: refused without a manifest, accepted with a matching one", async () => {
    const s = scenario();
    writeFileSync(join(s.dir, "reports/empty.json"), '{"testResults":[]}');
    expect(refusal(strict(s.dir, ["reports/empty.json"], ciRun("102")))).toEqual([header(1, 1), MISSING("reports/empty.json")]);
    expect((await stampAt(s, s.b, "reports/empty.json", ciRun("102"))).exitCode).toBe(0);
    const stamped = strict(s.dir, ["reports/empty.json"], ciRun("102"));
    expect(accepted(stamped).reports[0]!.provenance.status).toBe("match");
    expect(stamped.json.status).toBe(run(s.dir, ["--report", "reports/empty.json"], { ...localEnv, ...ciRun("102") }).status);
    expect(stamped.doc!.warnings.map(({ code }) => code)).toContain("report-empty");
  }, SLOW);

  it("[INV-08] the refusal comes before the registry is checked: an invalid registry with a refused report exits 2, with matching reports 1", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json", ciRun("102"))).exitCode).toBe(0);
    writeFileSync(join(s.dir, "invariants.yaml"), "version: 0\nrules: invalid\n");
    expect(refusal(strict(s.dir, ["reports/A.json"], ciRun("102")))).toEqual([header(1, 1), MISSING("reports/A.json")]);
    const invalid = strict(s.dir, ["reports/B.json"], ciRun("102"));
    expect(invalid.json.status).toBe(1);
    expect(accepted(invalid).ok).toBe(false);
    expect(invalid.doc!.reports[0]!.provenance.status).toBe("match");
  }, SLOW);
});

describe("strict mode and the CI run identity", () => {
  it("[INV-08] GITHUB_ACTIONS=true without a usable GITHUB_RUN_ID or GITHUB_RUN_ATTEMPT is refused, never a silent commit-only pass", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json")).exitCode).toBe(0);
    // Advisory mode keeps phase 2's reading: no run identity, the commit decides, exit as before.
    expect(run(s.dir, ["--report", "reports/B.json"], { ...localEnv, GITHUB_ACTIONS: "true" }).status).toBe(1);
    expect(refusal(strict(s.dir, ["reports/B.json"], { GITHUB_ACTIONS: "true" }))).toEqual([
      "✖ --require-provenance: the CI run to compare with is unknown; nothing was checked",
      "CI run unknown: GITHUB_ACTIONS is true but GITHUB_RUN_ID is not set; pass --run-id",
    ]);
    expect(refusal(strict(s.dir, ["reports/B.json"], { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "abc" }))).toEqual([
      "✖ --require-provenance: the CI run to compare with is unknown; nothing was checked",
      "CI run unknown: GITHUB_RUN_ID/GITHUB_RUN_ATTEMPT: run attempt must be a positive whole number",
    ]);
    // Every problem in one run: an unknown run and a refused report together.
    expect(refusal(strict(s.dir, ["reports/B.json", "reports/A.json"], { GITHUB_ACTIONS: "true" }))).toEqual([
      "✖ --require-provenance: 1 of 2 reports refused and the CI run to compare with is unknown; nothing was checked",
      "CI run unknown: GITHUB_ACTIONS is true but GITHUB_RUN_ID is not set; pass --run-id",
      MISSING("reports/A.json"),
    ]);
    // --run-id supplies the run instead (as in stamp); B was stamped without one, so it is a run mismatch, not an unknown run.
    expect(refusal(strict(s.dir, ["reports/B.json"], { GITHUB_ACTIONS: "true" }, ["--run-id", "7"]))).toEqual([header(1, 1), "reports/B.json: provenance mismatch: run none ≠ 7"]);
  }, SLOW);

  it("[INV-08] --run-id and --run-attempt: match, run mismatch, default attempt 1, precedence over GITHUB_RUN_ID, provider cli", async () => {
    const s = scenario();
    const stamped = await stamp(["reports/B.json"], { runId: "ci-555", runAttempt: "3", env: {}, cwd: s.dir, tool: "@invariantly/cli@test" });
    expect(stamped.exitCode, stamped.stderr.join("\n")).toBe(0);
    const match = strict(s.dir, ["reports/B.json"], undefined, ["--run-id", "ci-555", "--run-attempt", "3"]);
    expect(match.json.status).toBe(1);
    expect(accepted(match).provenance).toEqual({ required: true, commit: s.b, run: { provider: "cli", id: "ci-555", attempt: "3" } });
    expect(match.doc!.reports[0]!.provenance.status).toBe("match");
    expect(match.human.stderr).toContain(`Provenance: required; 1 of 1 reports match this commit (${s.b.slice(0, 7)}) and run (ci-555 attempt 3)\n`);
    // The options win over the environment of a GitHub run.
    const over = strict(s.dir, ["reports/B.json"], ciRun("102", "1"), ["--run-id", "ci-555", "--run-attempt", "3"]);
    expect(accepted(over).provenance).toEqual({ required: true, commit: s.b, run: { provider: "cli", id: "ci-555", attempt: "3" } });
    expect(refusal(strict(s.dir, ["reports/B.json"], ciRun("102", "3")))).toEqual([header(1, 1), "reports/B.json: provenance mismatch: run ci-555 ≠ 102"]);
    // Run mismatch, and --run-attempt defaults to 1.
    expect(refusal(strict(s.dir, ["reports/B.json"], undefined, ["--run-id", "ci-556", "--run-attempt", "3"]))).toEqual([header(1, 1), "reports/B.json: provenance mismatch: run ci-555 ≠ ci-556"]);
    expect(refusal(strict(s.dir, ["reports/B.json"], undefined, ["--run-id", "ci-555"]))).toEqual([header(1, 1), "reports/B.json: provenance mismatch: attempt 3 > 1"]);
    // Without --require-provenance the options set the expected run too; the result stays advisory.
    const advisory = run(s.dir, ["--report", "reports/B.json", "--run-id", "ci-556", "--json"]);
    expect(advisory.status).toBe(1);
    const doc = JSON.parse(advisory.stdout) as Doc;
    expect(doc.provenance).toEqual({ required: false, commit: s.b, run: { provider: "cli", id: "ci-556", attempt: "1" } });
    expect(doc.warnings.find(({ code }) => code === "report-provenance-mismatch")?.message)
      .toBe("reports/B.json: provenance mismatch: run ci-555 ≠ ci-556; its evidence still counts (use --require-provenance to refuse it)");
  }, SLOW);

  it("[INV-08] --run-attempt is compared as a number: 9 ≤ 10 matches, 10 > 9 is refused", async () => {
    const s = scenario();
    const stampWith = async (attempt: string) => {
      // stamp does not re-label the same report bytes with another attempt; remove the sidecar first.
      rmSync(join(s.dir, "reports/B.json.provenance.json"), { force: true });
      expect((await stamp(["reports/B.json"], { runId: "77", runAttempt: attempt, env: {}, cwd: s.dir, tool: "@invariantly/cli@test" })).exitCode).toBe(0);
    };
    await stampWith("9");
    expect(accepted(strict(s.dir, ["reports/B.json"], undefined, ["--run-id", "77", "--run-attempt", "10"])).reports[0]!.provenance.status).toBe("match");
    await stampWith("10");
    expect(refusal(strict(s.dir, ["reports/B.json"], undefined, ["--run-id", "77", "--run-attempt", "9"]))).toEqual([header(1, 1), "reports/B.json: provenance mismatch: attempt 10 > 9"]);
  }, SLOW);
});

describe("strict mode locally, without CI", () => {
  it("[INV-08] a commit-only match passes; a missing sidecar is refused", async () => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json")).exitCode).toBe(0);
    const local = strict(s.dir, ["reports/B.json"]);
    expect(local.json.status).toBe(1);
    expect(accepted(local).provenance).toEqual({ required: true, commit: s.b, run: null });
    expect(local.doc!.reports[0]!.provenance).toMatchObject({ status: "match", run: null });
    expect(refusal(strict(s.dir, ["reports/B.json", "reports/A.json"]))).toEqual([header(1, 2), MISSING("reports/A.json")]);
  }, SLOW);

  it.each([
    { name: "no .git at all", damage: (dir: string) => rmSync(join(dir, ".git"), { recursive: true, force: true }), problem: /no git repository found at or above .*/ },
    { name: "an unreadable .git/HEAD", damage: (dir: string) => writeFileSync(join(dir, ".git/HEAD"), "garbage\n"), problem: /ref HEAD is not readable \(unexpected content\)/ },
  ])("[INV-08] $name: a stamped report cannot be checked (unchecked) and is refused", async ({ damage, problem }) => {
    const s = scenario();
    expect((await stampAt(s, s.b, "reports/B.json")).exitCode).toBe(0);
    damage(s.dir);
    const lines = refusal(strict(s.dir, ["reports/B.json"]));
    expect(lines[0]).toBe(header(1, 1));
    expect(lines[1]).toMatch(new RegExp(`^reports/B\\.json: provenance not checked: no HEAD commit to compare with \\(${problem.source}\\)$`));
    expect(lines).toHaveLength(2);
    // Advisory mode: the same report counts, with the warning and its hint.
    const advisory = run(s.dir, ["--report", "reports/B.json"]);
    expect(advisory.status).toBe(1);
    expect(advisory.stderr).toMatch(/⚠ reports\/B\.json: provenance not checked: .*; its evidence still counts \(use --require-provenance to refuse it\)\n/);
  }, SLOW);
});

describe("strict mode: usage", () => {
  const cli = (cwd: string, args: string[]) => {
    const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", timeout: 10_000, env: localEnv });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  it.each([
    [["--require-provenance"], "--require-provenance requires --report"],
    [["--require-provenance", "--json"], "--require-provenance requires --report"],
    [["--run-id", "5"], "--run-id requires --report"],
    [["--run-attempt", "2"], "--run-attempt requires --report"],
    [["--run-id", "5", "--require-provenance"], "--require-provenance requires --report"],
    [["--require-provenance", "--report-root", "x"], "--report-root requires --report"],
    [["--report", "r.json", "--run-attempt", "2"], "--run-attempt requires --run-id"],
    [["--report", "r.json", "--require-provenance", "--run-attempt", "2"], "--run-attempt requires --run-id"],
    [["--report", "r.json", "--run-id", "has space"], "--run-id/--run-attempt: run id must be 1 to 128 printable ASCII characters without spaces"],
    [["--report", "r.json", "--run-id="], "--run-id/--run-attempt: run id must be 1 to 128 printable ASCII characters without spaces"],
    [["--report", "r.json", "--run-id", "x".repeat(129)], "--run-id/--run-attempt: run id must be 1 to 128 printable ASCII characters without spaces"],
    [["--report", "r.json", "--run-id", "5", "--run-attempt", "0"], "--run-id/--run-attempt: run attempt must be a positive whole number"],
    [["--report", "r.json", "--run-id", "5", "--run-attempt", "abc"], "--run-id/--run-attempt: run attempt must be a positive whole number"],
    [["--report", "r.json", "--run-id", "5", "--run-attempt=-1", "--require-provenance"], "--run-id/--run-attempt: run attempt must be a positive whole number"],
  ])("[INV-04] [INV-08] check %j: exit 2, %s, nothing on stdout, before any file is read", (args, message) => {
    // r.json does not exist: the usage error comes first.
    const root = project("invariantly-strict-usage-", rules(["INV-101"]), { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    expect(cli(root, ["check", ...args])).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it("[INV-04] every other command rejects the new flags exactly as before they existed", () => {
    const root = project("invariantly-strict-other-", rules(["INV-101"]), {});
    for (const args of [
      ["validate", "--require-provenance"], ["validate", "--run-id", "1"], ["validate", "--run-id"], ["doctor", "--run-attempt", "1"],
      ["stamp", "--require-provenance"], ["--require-provenance"],
    ]) {
      const flag = args.find((arg) => arg.startsWith("--"))!;
      const result = cli(root, args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.split("\n")[0]).toMatch(new RegExp(`^Unknown option '${flag}'`));
      // The usage error prints the original help text, which does not list the strict-provenance flags.
      expect(result.stderr).toContain("Usage:");
      expect(result.stderr).not.toContain("--require-provenance  ");
    }
  });

  it("[INV-04] --help lists --require-provenance, --run-id and --run-attempt and the new exit-2 case, without overclaiming", () => {
    const help = cli(tmpdir(), ["--help"]);
    expect(help.status).toBe(0);
    const flags = help.stdout.slice(help.stdout.indexOf("    --require-provenance"), help.stdout.indexOf("  invariantly doctor"));
    expect(flags).toContain("--run-id <id>, --run-attempt <n>");
    expect(flags).toContain("Requires --report.");
    expect(help.stdout).toContain("with --require-provenance also\n            a report whose provenance is missing, does not match or cannot be checked).");
    expect(flags).not.toMatch(/verif|attest|tamper/i);
  });
});

describe("no CI run to compare with: the run is not compared", () => {
  const RUNS = (paths: string[][]) => `reports were stamped in different CI runs: ${paths.map(([id, ...p]) => `${id} (${p.join(", ")})`).join(", ")}; the run was not compared (no CI run identity; pass --run-id to compare one); their evidence still counts`;
  const runsDiffer = (doc: Doc) => doc.warnings.filter(({ code }) => code === "report-runs-differ");

  it("[INV-08] reports stamped in different runs: one report-runs-differ warning listing the ids, advisory and strict alike; exit codes unchanged", async () => {
    const s = scenario();
    const reports = ["reports/B.json", "reports/B.xml"];
    expect((await stampAt(s, s.b, reports[0]!, ciRun("102"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, reports[1]!, ciRun("103", "2"))).exitCode).toBe(0);

    const advisory = check(s, reports);
    expect(advisory.json.status).toBe(withoutSidecars(s, reports).status);
    expect(advisory.doc.reports.map((r) => r.provenance.status)).toEqual(["match", "match"]);
    expect(runsDiffer(advisory.doc)).toEqual([{ code: "report-runs-differ", path: "reports/B.json", message: RUNS([["102", "reports/B.json"], ["103", "reports/B.xml"]]) }]);
    expect(advisory.human.status).toBe(advisory.json.status);
    expect(advisory.human.stderr).toContain(`⚠ ${RUNS([["102", "reports/B.json"], ["103", "reports/B.xml"]])}\n`);
    expect(`${advisory.human.stdout}${advisory.human.stderr}`).toContain(`Provenance: 2 of 2 reports match this commit (${s.b.slice(0, 7)}); run not compared\n`);

    // Strict mode does not refuse for it: no run was asked for.
    const required = strict(s.dir, reports);
    expect(accepted(required).reports.map((r) => r.provenance.status)).toEqual(["match", "match"]);
    expect(required.json.status).toBe(advisory.json.status);
    expect(runsDiffer(required.doc!)).toHaveLength(1);
    expect(`${required.human.stdout}${required.human.stderr}`).toContain(`Provenance: required; 2 of 2 reports match this commit (${s.b.slice(0, 7)}); run not compared\n`);

    // With a CI run to compare with, the run is compared instead: a mismatch, no report-runs-differ, no "run not compared".
    const ci = check(s, reports, ciRun("102"));
    expect(runsDiffer(ci.doc)).toEqual([]);
    expect(ci.doc.reports.map((r) => r.provenance.status)).toEqual(["match", "mismatch"]);
    expect(`${ci.human.stdout}${ci.human.stderr}`).not.toContain("run not compared");
  }, SLOW);

  it("[INV-08] reports stamped in the same run, or without a run: no report-runs-differ warning", async () => {
    const s = scenario();
    const reports = ["reports/B.json", "reports/B.xml"];
    expect((await stampAt(s, s.b, reports[0]!, ciRun("102"))).exitCode).toBe(0);
    expect((await stampAt(s, s.b, reports[1]!, ciRun("102", "2"))).exitCode).toBe(0);
    const same = check(s, reports);
    expect(runsDiffer(same.doc)).toEqual([]);
    expect(`${same.human.stdout}${same.human.stderr}`).toContain(`Provenance: 2 of 2 reports match this commit (${s.b.slice(0, 7)}); run not compared\n`);

    // One manifest without a run and one with: a single run id is named, so nothing differs.
    rmSync(join(s.dir, `${reports[1]}.provenance.json`));
    expect((await stampAt(s, s.b, reports[1]!)).exitCode).toBe(0);
    expect(runsDiffer(check(s, reports).doc)).toEqual([]);

    // No manifest at all: the line says no manifest, not "run not compared".
    for (const report of reports) rmSync(join(s.dir, `${report}.provenance.json`));
    const none = check(s, reports);
    expect(runsDiffer(none.doc)).toEqual([]);
    expect(`${none.human.stdout}${none.human.stderr}`).toContain("Provenance: not checked for 2 reports (no manifest; see invariantly stamp)\n");
  }, SLOW);
});
