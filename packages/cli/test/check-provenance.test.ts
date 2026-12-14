import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// `check --report` and report provenance (.ai/specs/2026-12-14-report-provenance.md, phase 2: advisory).

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/reports/", import.meta.url));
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
  it.each(CASES)("[INV-08] [INV-23] $name: same exit code and output as before provenance, locally and in a CI run", ({ setup, args }) => {
    const root = setup();
    const outputs = [[], ["--json"]].map((flags) => withoutProvenance(run(root, [...args, ...flags]), root));
    expect(outputs).toMatchSnapshot();
    // In a CI run (GITHUB_ACTIONS=true) outside a git repository nothing else changes either.
    expect([[], ["--json"]].map((flags) => withoutProvenance(run(root, [...args, ...flags], ciEnv), root))).toEqual(outputs);
  });
});
