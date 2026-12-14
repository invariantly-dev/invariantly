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
 * `provenance` fields of `--json`. Everything else must stay byte-identical to the output recorded before phase 2.
 */
function withoutProvenance(output: { status: number | null; stdout: string; stderr: string }, root: string) {
  const strip = (text: string) => text.split("\n").filter((line) => !line.startsWith("Provenance: ")).join("\n");
  let stdout = output.stdout;
  if (stdout.startsWith("{")) {
    const doc = JSON.parse(stdout) as { provenance?: unknown; reports?: { provenance?: unknown }[] };
    delete doc.provenance;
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
    // The other way round (manifest attempt 3, check in attempt 2) is an `attempt` mismatch.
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
    expect(ten.human.stderr).toContain(`Provenance: 1 of 1 reports match this commit (${s.b.slice(0, 7)})\n`);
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
    expect(ci.human.stderr).toContain(`⚠ reports/A.json: report started 2026-12-14T14:10:10.522Z, before the HEAD commit ${s.c.slice(0, 7)} was committed 2026-12-14T14:12:06.000Z; its evidence still counts`);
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
    || path === join(s.dir, ".git") || path.startsWith(join(s.dir, ".git") + "/") || path.startsWith(join(s.dir, ".git") + "\\");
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
