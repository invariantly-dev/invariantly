import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "../src/analyze.js";
import { MESSAGES as PROPOSE, type ReportInput } from "../src/propose.js";
import { MESSAGES as LINK } from "../src/link.js";
import { MESSAGES as INIT } from "../src/init.js";
import { SCOPE_MESSAGES, type Scope } from "../src/scope.js";
import { report, type DoctorResult } from "../src/doctor.js";
import { describeFailure, FAILURE_KINDS, type RunnerFailure } from "../src/runner.js";

// INV-15: invariantly's docs, help text and CLI messages never promise, recommend or
// advertise subscription use of an agent CLI, and the README says the user is
// responsible for staying within their own agreement with the provider.
// Website copy lives outside this repository and is checked by hand before release.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = join(pkgDir, "..", "..");
const DENY = /subscri|claude\.ai|\b(pro|max|team) plan\b|claude (pro|max)\b|no api key (needed|required)|your (claude|anthropic) account|your (existing )?plan\b|free with your/i;
const TEXT_EXTENSIONS = new Set([".md", ".svg", ".txt", ".json", ".yaml", ".yml", ".html"]);

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : TEXT_EXTENSIONS.has(extname(name)) ? [path] : [];
  });
}

/** Every line of a text with its origin, so a failure names where the wording is. */
const lines = (origin: string, text: string) => text.split("\n").map((line, i) => ({ origin: `${origin}:${i + 1}`, line }));

function scannedTexts() {
  const docs = [join(repoRoot, "README.md"), join(repoRoot, "SECURITY.md"), ...filesUnder(join(repoRoot, "docs")), ...filesUnder(join(repoRoot, "skills"))];
  const help = spawnSync(process.execPath, [join(pkgDir, "dist", "index.js"), "--help"], { encoding: "utf8" });
  expect(help.status).toBe(0);
  const description = (JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { description: string }).description;
  const failures: RunnerFailure[] = FAILURE_KINDS.flatMap((kind) => [
    { kind },
    { kind, ci: "true", reason: "`--version` exited with code 1", exitCode: 1, timeoutMs: 900_000, detail: "schema" },
    { kind, signal: "SIGSEGV", reportedError: true, startError: "EACCES", detail: "too-large" },
  ]);
  const statuses: DoctorResult[] = [
    { status: "available", path: "/usr/local/bin/claude", version: "2.1.211 (Claude Code)" },
    { status: "missing" },
    { status: "unusable", path: "/usr/local/bin/claude", reason: "`--version` exited with code 1" },
    { status: "ci", ci: "true" },
    { status: "unsupported-platform" },
  ];
  return [
    ...docs.flatMap((file) => lines(file.slice(repoRoot.length + 1), readFileSync(file, "utf8"))),
    ...lines("invariantly --help", help.stdout),
    ...lines("package.json description", description),
    ...failures.flatMap((f) => lines(`describeFailure(${f.kind})`, describeFailure(f).join("\n"))),
    ...statuses.flatMap((s) => {
      const r = report(s);
      return lines(`doctor report(${s.status})`, [...r.stdout, ...r.stderr].join("\n"));
    }),
  ];
}

describe("no subscription advertising", () => {
  it("[INV-15] no doc, help text or runner/doctor message matches the deny-list", () => {
    const texts = scannedTexts();
    expect(texts.length).toBeGreaterThan(100);
    const hits = texts.filter(({ line }) => DENY.test(line)).map(({ origin, line }) => `${origin}: ${line}`);
    expect(hits).toEqual([]);
  });

  it("[INV-15] no doc, help text or message names, recommends or ranks a model or a model server product", () => {
    const PRODUCTS = /llama|ollama|lm ?studio|vllm|qwen|mistral|mixtral|gemma|deepseek|\bgpt-?\d|\bphi-?\d|recommended model|best model/i;
    const hits = scannedTexts().filter(({ line }) => PRODUCTS.test(line)).map(({ origin, line }) => `${origin}: ${line}`);
    expect(hits).toEqual([]);
  });

  it("[INV-15] the analyze notice and every analyze message match no deny-list pattern", () => {
    const root = "/home/user/repo";
    const texts = [
      ...MESSAGES.notice(root),
      ...MESSAGES.notFound(root),
      ...MESSAGES.notDirectory(root),
      ...MESSAGES.unreadable(root, "EACCES"),
      ...MESSAGES.gitError(`no git repository found at or above ${root}`),
      ...MESSAGES.nothingToAnalyse(root),
      ...MESSAGES.brokenInstall("/usr/lib/node_modules/@invariantly/cli/dist/prompts/candidates-v3.md"),
      ...MESSAGES.noneUsed(),
      ...MESSAGES.header(root),
      ...MESSAGES.summary(3, "candidates-v3+529e7e6776cd"),
      MESSAGES.sourceOutside(1, "../x.md"),
      MESSAGES.sourceMissing(2, "docs/gone.md"),
      MESSAGES.sourceSymlink(3, "link/file.md"),
      MESSAGES.sourceUnchecked(4, "locked/y", "EACCES"),
      ...MESSAGES.localNotice(root, { endpoint: "http://127.0.0.1:8080/v1", model: "local-model", keySent: true, context: 32768, budgetBytes: 50_856, timeoutMs: 3_600_000, finalAnswer: "schema" }),
      ...MESSAGES.localNotice(root, { endpoint: "http://localhost:11434/v1", model: "local-model", keySent: false, context: 16384, budgetBytes: 9_000, timeoutMs: 60_000, finalAnswer: "plain" }),
      ...MESSAGES.localPassesNotice(root, { endpoint: "http://127.0.0.1:8080/v1", model: "local-model", keySent: false, context: 32768, budgetBytes: 50_000, timeoutMs: 3_600_000, finalAnswer: "plain", passBudgets: [50_000, 49_000] }, {
        budgets: "47–48 KiB", passes: "2 (fewer than --passes 4: the tree is small)", hash: "plan-v1+3f2a9c41b0de", total: "97 KiB", skipped: "1 lockfile, 2 binary", timeoutTotal: "2 h",
      }),
      ...MESSAGES.noPassUsable(2, 3),
      MESSAGES.statementRepeated(3, 1),
    ];
    expect(Object.keys(MESSAGES)).toHaveLength(18);
    expect(texts.length).toBeGreaterThan(14);
    expect(texts.filter((line) => DENY.test(line))).toEqual([]);
    expect(MESSAGES.notice(root).join(" ")).toMatch(/you are responsible for staying within your own agreement with the provider/i);
  });

  it("[INV-15] every --scope message and the scope prompt match no deny-list pattern, and promise no isolation of the installed CLI", () => {
    const scope = { name: "packages/a", command: (command: string) => `invariantly ${command} --scope packages/a` } as Scope;
    const texts = [
      ...SCOPE_MESSAGES.invalid("analyze", "../x", "it is outside the work tree"),
      ...SCOPE_MESSAGES.empty("analyze", "packages/a"),
      ...SCOPE_MESSAGES.replaced("init", "packages/a"),
      SCOPE_MESSAGES.leftover(".invariants.yaml.apply.tmp"),
      ...SCOPE_MESSAGES.brokenInstall("link"),
      SCOPE_MESSAGES.selected("packages/a"),
      ...SCOPE_MESSAGES.bestEffort(),
      SCOPE_MESSAGES.confined(),
      SCOPE_MESSAGES.applyAfterReview(scope),
      SCOPE_MESSAGES.retry(scope, "apply"),
      ...readFileSync(join(pkgDir, "prompts", "scope-v1.md"), "utf8").split("\n"),
    ];
    expect(Object.keys(SCOPE_MESSAGES)).toHaveLength(10);
    expect(texts.filter((line) => DENY.test(line))).toEqual([]);
    expect(SCOPE_MESSAGES.bestEffort().join(" ")).toMatch(/cannot enforce/);
  });

  it("[INV-15] the propose notice, every propose message and the draft header match no deny-list pattern", () => {
    const root = "/home/user/repo";
    const draft = `${root}/invariants.proposed.yaml`;
    const report = (hasRegistry: boolean): ReportInput => ({
      draft,
      promptVersion: "candidates-v3+529e7e6776cd+skip-registry-v1+39605bb6eb1e",
      data: { version: 0, rules: [{ id: "INV-19", statement: "s", source: "README.md", rationale: "r", status: "proposed" }, { id: "INV-20", statement: "t", source: "a.ts", rationale: "r", status: "to-confirm" }] },
      rules: [
        { statement: "s", source: "README.md", sourceKind: "documented", evidence: ["README.md:1 x"], rationale: "r", lens: "7" },
        { statement: "t", source: "a.ts", sourceKind: "code-only", evidence: ["a.ts:1 x"], rationale: "r", lens: "other" },
      ],
      removed: { covered: 1, repeated: 1, outside: 1, empty: 1, tooLong: 1 },
      hasRegistry,
    });
    const texts = [
      ...PROPOSE.notFound(root),
      ...PROPOSE.notDirectory(root),
      ...PROPOSE.unreadable(root, "EACCES"),
      ...PROPOSE.gitError(`no git repository found at or above ${root}`),
      ...PROPOSE.nothingToAnalyse(root),
      ...PROPOSE.draftExists(draft),
      ...PROPOSE.draftUnchecked(draft, "EACCES"),
      ...PROPOSE.notWritable(root),
      ...PROPOSE.registryUnreadable(`${root}/invariants.yaml`, "EISDIR"),
      ...PROPOSE.registryInvalid(`${root}/invariants.yaml`, 2),
      ...PROPOSE.brokenInstall("/usr/lib/node_modules/@invariantly/cli/dist/prompts/skip-registry-v1.md"),
      ...PROPOSE.notice(root),
      ...PROPOSE.noneLeft(),
      ...PROPOSE.draftInvalid([{ path: "/rules/0/id", message: "duplicate id INV-19 (first used at /rules/1/id)" }]),
      ...PROPOSE.draftAppeared(draft),
      ...PROPOSE.createFailed(draft, "EACCES"),
      ...(["removed", "gone", "replaced", "unchecked"] as const).flatMap((c) => PROPOSE.writeFailed(draft, "ENOSPC", c)),
      ...PROPOSE.written(draft),
      PROPOSE.valueEmpty(1, "statement"),
      PROPOSE.valueTooLong(1, "statement"),
      PROPOSE.statementCovered(2, "INV-01"),
      PROPOSE.statementRepeated(3, 1),
      ...(["missing", "symlink"] as const).map((kind) => PROPOSE.sourceNote({ kind })),
      PROPOSE.sourceNote({ kind: "unchecked", code: "EACCES" }),
      ...PROPOSE.draftHeader("candidates-v3+529e7e6776cd+skip-registry-v1+39605bb6eb1e"),
      ...PROPOSE.report(report(true)),
      ...PROPOSE.report(report(false)),
    ];
    expect(Object.keys(PROPOSE)).toHaveLength(25);
    expect(texts.length).toBeGreaterThan(40);
    expect(texts.filter((line) => DENY.test(line))).toEqual([]);
    expect(texts.filter((line) => line.includes("%"))).toEqual([]);
    expect(PROPOSE.notice(root).join(" ")).toMatch(/you are responsible for staying within your own agreement with the provider/i);
  });

  it("[INV-15] the link notice, every link message and the draft header match no deny-list pattern", () => {
    const root = "/home/user/repo";
    const draft = `${root}/invariants.links.proposed.yaml`;
    const test = "tests/a.test.ts::orders > rejects a negative amount";
    const texts = [
      ...LINK.notFound(root),
      ...LINK.notDirectory(root),
      ...LINK.unreadable(root, "EACCES"),
      ...LINK.gitError(`no git repository found at or above ${root}`),
      ...LINK.nothingToAnalyse(root),
      ...LINK.draftExists(draft),
      ...LINK.draftUnchecked(draft, "EACCES"),
      ...LINK.notWritable(root),
      ...LINK.registryMissing(),
      ...LINK.registryUnreadable(`${root}/invariants.yaml`, "EISDIR"),
      ...LINK.registryInvalid(`${root}/invariants.yaml`, 2),
      ...LINK.scanFailed("EACCES"),
      ...LINK.nothingToLink(),
      ...LINK.brokenInstall("/usr/lib/node_modules/@invariantly/cli/dist/prompts/link-v1.md"),
      ...LINK.notice(root),
      ...LINK.draftInvalid([{ path: "/links/0/tests/0/test", message: "is not a verified link" }]),
      ...LINK.draftAppeared(draft),
      ...LINK.createFailed(draft, "EACCES"),
      ...(["removed", "gone", "replaced", "unchecked"] as const).flatMap((c) => LINK.writeFailed(draft, "ENOSPC", c)),
      ...LINK.written(draft),
      ...LINK.noneKept(),
      LINK.unknownRule(1, "INV-99"),
      LINK.notTarget(2, "INV-01"),
      ...(["invalid", "suite", "absent"] as const).map((why) => LINK.linkNotFound(3, test, why)),
      ...(["inactive", "outside", "fault"] as const).map((why) => LINK.inactive(4, test, why)),
      LINK.ambiguous(5, test, 2),
      LINK.reasonMissing(6),
      LINK.reasonTooLong(7),
      LINK.repeated(8, 1),
      ...LINK.draftHeader("link-v1+d3ec421eddca"),
      LINK.noTestFound(["INV-04", "INV-06"]),
      LINK.noTestFound([]),
    ];
    expect(Object.keys(LINK)).toHaveLength(31);
    expect(texts.length).toBeGreaterThan(40);
    expect(texts.filter((line) => DENY.test(line))).toEqual([]);
    expect(texts.filter((line) => line.includes("%"))).toEqual([]);
    expect(LINK.notice(root).join(" ")).toMatch(/you are responsible for staying within your own agreement with the provider/i);
  });

  it("[INV-15] the init notice, every init message and the registry header match no deny-list pattern", () => {
    const root = "/home/someone/repo";
    const file = `${root}/invariants.yaml`;
    const texts = [
      ...INIT.notFound(root),
      ...INIT.notDirectory(root),
      ...INIT.unreadable(root, "EACCES"),
      ...INIT.gitError(`no git repository found at or above ${root}`),
      ...INIT.nothingToAnalyse(root),
      ...INIT.registryExists(),
      ...INIT.registryUnchecked(file, "EACCES"),
      ...INIT.leftover(`${root}/.invariants.yaml.init.tmp`),
      ...INIT.tempUnchecked(`${root}/.invariants.yaml.init.tmp`, "EACCES"),
      ...INIT.notWritable(root),
      ...INIT.scanFailed("EACCES"),
      ...INIT.brokenInstall("/usr/lib/node_modules/@invariantly/cli/dist/prompts/link-v1.md"),
      INIT.leftoverDraft(`${root}/invariants.proposed.yaml`),
      ...INIT.notice(root),
      INIT.step1(),
      INIT.step2(42),
      ...INIT.noneLeft(),
      ...INIT.registryInvalid([{ path: "/rules/0/id", message: "must look like INV-01" }]),
      ...INIT.appeared(file),
      ...INIT.createFailed(file, "EACCES"),
      ...(["removed", "gone", "replaced", "unchecked"] as const).flatMap((c) => INIT.writeFailed(file, "ENOSPC", c)),
      ...INIT.linkFailed("the agent's output could not be used (not valid JSON)"),
      ...INIT.registryChanged(),
      ...(["removed", "gone", "replaced", "unchecked"] as const).flatMap((c) => INIT.tempCleanup(`${root}/.invariants.yaml.init.tmp`, c)),
      ...INIT.header("candidates-v3+529e7e6776cd"),
      ...INIT.header("candidates-v3+529e7e6776cd", "link-v1+d3ec421eddca"),
    ];
    expect(Object.keys(INIT)).toHaveLength(25);
    expect(texts.length).toBeGreaterThan(40);
    expect(texts.filter((line) => DENY.test(line))).toEqual([]);
    expect(INIT.notice(root).join(" ")).toMatch(/you are responsible for staying within your own agreement with the provider/i);
  });

  it("[INV-15] the deny-list catches the wording it exists for", () => {
    for (const bad of ["Use your Claude Pro subscription", "works with your Max plan", "No API key needed!", "free with your Claude account", "sign in at claude.ai"]) {
      expect(DENY.test(bad), bad).toBe(true);
    }
  });

  it("[INV-15] the README says commands that use AI run the CLI you installed and signed in to, and that the provider agreement is yours", () => {
    const readme = readFileSync(join(repoRoot, "README.md"), "utf8").replace(/\s+/g, " ");
    expect(readme).toMatch(/commands that use AI\W* run the `claude` CLI you installed and signed in to/i);
    expect(readme).toMatch(/you are responsible for staying within your own agreement with the provider/i);
  });
});
