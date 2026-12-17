import { createHash } from "node:crypto";
import { lstat as realLstat, readdir as realReaddir, readFile, realpath, stat } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { toJsonReport, type Candidate } from "./candidates.js";
import { isCi, type Probe } from "./doctor.js";
import { GitError, openRepo } from "./git.js";
import type { LocalClient, LocalEndpoint } from "./local-http.js";
import type { Plan, PlanFs } from "./local-plan.js";
import type { LocalFailure, LocalNoticeFacts, LocalPassReport, LocalSelection } from "./local-runner.js";
import type { ToolFs } from "./local-tools.js";
import { describeFailure, exitCodeFor, runAgents, type RunnerDeps, type Spawner } from "./runner.js";
import { loadScopePrompt, resolveScope, SCOPE_MESSAGES, withScopePrompt, type Scope } from "./scope.js";

// `invariantly analyze [dir] [--json] [--scope <dir>]` (issue #68, E03-S02; .ai/specs/2026-12-11-analyze.md).
// Level 0 of the propose flow: one read-only agent job through the merged runner, then a
// preview of the candidate rules it found. Not exported from the package.
// Promises: INV-17 (this process writes nothing and never opens a path named in the agent's
// output), INV-18 (exit codes and output), INV-12 (no agent and no notice in CI),
// INV-11 and INV-15 (through the runner and its own messages).
// File-system use: `stat` of [dir], `openRepo` (read-only), `readdir` of the root, a read of the
// package's own prompt file, and `lstat` of the segments of in-repository sources. Nothing else.
// With `--runner local` (experimental; .ai/specs/2026-12-15-local-runner.md, phase 1) the job runs
// through local-runner.ts instead of the `claude` runner, loaded only then: it also reads the
// package's `local-system-v3` prompt, and the local runner's own read-only tools read files of the
// work tree (INV-31). Never a fallback from one runner to the other (INV-30).
// With `--runner local --passes <n>` (experimental; .ai/specs/2026-12-16-local-runner-directed-passes.md)
// local-plan.ts makes the plan from the work tree (no model, no connection), the passes run one after
// another, and their candidates are merged in pass order with exact duplicates dropped (merge.ts's
// pure `normaliseStatement`); `--plan-only` prints the plan and connects nowhere (INV-33). The plan's
// walk reads the work tree read-only (`lstat`, `readdir`, the first 8 KiB of each file). Without
// `--passes`, nothing here changes.
// With `--scope <dir>` (.ai/specs/2026-12-17-directory-scope.md) a strict subdirectory takes the place of
// the work-tree root everywhere below (INV-34; scope.ts): the agent's cwd, the source check, the tools
// and the plan. Without it, or with the root itself, nothing here changes.

export const PROMPT_NAME = "candidates-v3";
export const DEFAULT_PROMPT_URL = new URL("./prompts/candidates-v3.md", import.meta.url);
/** Longest agent string printed in human output. */
export const MAX_PRINTED = 2_000;
/** Longest source quoted in a warning. */
export const MAX_SOURCE_IN_WARNING = 200;

// Re-exported for callers that build the seams (tests, #70).
export type { Probe, Spawner };

export interface SourceFs {
  /** Never follows a symlink; only `isSymbolicLink()` is used. */
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
}

export interface AnalyzeDeps {
  /** Runner seams, passed straight to `runAgents`; give all three or none. `env` also decides CI. */
  env?: Record<string, string | undefined>;
  probe?: Probe;
  spawner?: Spawner;
  lstat?: SourceFs["lstat"];
  readdir?: (path: string) => Promise<string[]>;
  /** Receives each stderr line as it happens, so the notice appears before the long run. */
  stderr?: (line: string) => void;
  /** Unit seam: where the prompt is read from. The command uses `dist/prompts/candidates-v3.md`. */
  promptUrl?: URL;
  /** Unit seam only; the command has no timeout flag for the `claude` runner and uses its default. */
  timeoutMs?: number;
  /** Local runner seams (unit tests): the HTTP client, the tools' file system, the platform, the system prompt. */
  localClient?: (endpoint: LocalEndpoint, key: string | undefined) => LocalClient;
  /** Unit seam: the local runner's clock. */
  now?: () => number;
  toolFs?: ToolFs;
  platform?: string;
  systemPromptUrl?: URL;
  /** Passes mode seams (unit tests): the plan's file system and the pass prompt. */
  planFs?: PlanFs;
  passPromptUrl?: URL;
}

export interface AnalyzeOptions {
  json: boolean;
  /** `--runner local` and its flags; absent means the default `claude` runner, unchanged. */
  local?: LocalSelection;
  /** `--passes <n>` (with `--runner local` only); absent means one job, unchanged. */
  passes?: unknown;
  /** `--plan-only` (with `--passes` only): print the plan, connect nowhere. */
  planOnly?: boolean;
  /** `--scope <dir>`, as given; absent selects the whole work tree, unchanged. */
  scope?: string;
}

export interface AnalyzeResult {
  exitCode: 0 | 1 | 2;
  /** Lines for stdout; empty on every failure. */
  stdout: string[];
}

/** Every message `analyze` writes itself; agent text reaches them only through `printable()`. */
export const MESSAGES = {
  notFound: (dir: string) => [`✖ analyze: ${printable(dir, MAX_PRINTED)} does not exist`],
  notDirectory: (dir: string) => [`✖ analyze: ${printable(dir, MAX_PRINTED)} is not a directory`],
  unreadable: (dir: string, code: string) => [`✖ analyze: cannot read ${printable(dir, MAX_PRINTED)} (${printable(code, 40)})`],
  gitError: (message: string) => [`✖ analyze: ${printable(message, MAX_PRINTED)}`],
  nothingToAnalyse: (root: string) => [`✖ analyze: nothing to analyse in ${printable(root, MAX_PRINTED)}: it holds only .git`],
  brokenInstall: (path: string) => [
    `✖ analyze: cannot read the prompt file ${printable(path, MAX_PRINTED)}; the installation is broken`,
    "  Reinstall @invariantly/cli.",
  ],
  notice: (root: string) => [
    `ℹ analyze: running the \`claude\` CLI you installed and signed in to, read-only, on ${printable(root, MAX_PRINTED)}`,
    "  It reads files in this repository and sends their content to the model provider through that CLI.",
    "  You are responsible for staying within your own agreement with the provider.",
    "  One agent, no retries, stopped after 15 min. Nothing is written.",
  ],
  localNotice: (root: string, facts: LocalNoticeFacts) => [
    `ℹ analyze: sending content of ${printable(root, MAX_PRINTED)} to the model server you named: ${printable(facts.endpoint, MAX_PRINTED)}, model ${printable(facts.model, 200)}`,
    "  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.",
    facts.keySent ? "  API key: sent (from INVARIANTLY_LOCAL_API_KEY)" : "  API key: none (INVARIANTLY_LOCAL_API_KEY not set)",
    `  Context: ${facts.context} tokens (--context; set it to the context your server loaded); about ${Math.floor(facts.budgetBytes / 1024)} KiB of the repository can be read in this run.`,
    // `--final-answer plain` only; the default `schema` notice is unchanged.
    ...(facts.finalAnswer === "plain" ? ["  Final answer: plain (no server-enforced schema; validated by invariantly)"] : []),
    "  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).",
    `  One agent, no retries, stopped after ${facts.timeoutMs / 60_000} min. Nothing is written.`,
  ],
  /** Passes mode only; the single-pass notice above is unchanged byte for byte. */
  localPassesNotice: (root: string, facts: LocalNoticeFacts, plan: { budgets: string; passes: string; hash: string; total: string; skipped: string; timeoutTotal: string }) => [
    `ℹ analyze: sending content of ${printable(root, MAX_PRINTED)} to the model server you named: ${printable(facts.endpoint, MAX_PRINTED)}, model ${printable(facts.model, 200)}`,
    "  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.",
    facts.keySent ? "  API key: sent (from INVARIANTLY_LOCAL_API_KEY)" : "  API key: none (INVARIANTLY_LOCAL_API_KEY not set)",
    `  Context: ${facts.context} tokens (--context; set it to the context your server loaded); about ${plan.budgets} of the repository can be read in each pass.`,
    ...(facts.finalAnswer === "plain" ? ["  Final answer: plain (no server-enforced schema; validated by invariantly)"] : []),
    `  Passes: ${plan.passes}, one after another (${plan.hash}); at most ${plan.total} of repository text in this run.`,
    `  Skipped: ${plan.skipped} (see --plan-only).`,
    "  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).",
    `  One pass at a time, no retries, each pass stopped after ${facts.timeoutMs / 60_000} min (at most ${plan.timeoutTotal} in total). Nothing is written.`,
  ],
  noPassUsable: (failed: number, passes: number) => [`✖ analyze: no pass produced a usable candidate (${failed} of ${passes} passes failed); nothing was used`],
  statementRepeated: (n: number, m: number) => `statement-repeated: candidate ${n}: same statement as candidate ${m}; dropped`,
  noneUsed: () => ["✖ analyze: every candidate named a source outside the repository; none was used"],
  header: (root: string) => [`Candidate rules for ${printable(root, MAX_PRINTED)}: a draft to review; nothing was written`],
  summary: (count: number, promptVersion: string) => [
    `✔ ${count} candidate rule(s), prompt ${printable(promptVersion, 100)}. Nothing was written.`,
    "  Rules the agent missed must come from you.",
  ],
  sourceOutside: (n: number, source: string) => `source-outside: candidate ${n}: source "${quote(source)}" is outside the repository; dropped`,
  sourceMissing: (n: number, source: string) => `source-missing: candidate ${n}: source "${quote(source)}" was not found in the repository; kept`,
  sourceSymlink: (n: number, source: string) => `source-unverified: candidate ${n}: source "${quote(source)}" goes through a symbolic link; not followed`,
  sourceUnchecked: (n: number, source: string, code: string) =>
    `source-unverified: candidate ${n}: source "${quote(source)}" could not be checked (${printable(code, 40)}); kept`,
};

const quote = (source: string) => printable(source, MAX_SOURCE_IN_WARNING);

const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const LINE_BREAKS = /[\t\r\n]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const BIDI = /[؜‎‏‪-‮⁦-⁩]/g;

/**
 * Agent text made safe for a terminal: ANSI CSI and OSC sequences removed, tab, CR and LF turned
 * into a space, every other C0 and C1 control and the bidirectional controls removed, runs of
 * spaces collapsed, and the result cut to `max` characters, the last one `…`.
 */
export function printable(text: string, max: number = MAX_PRINTED): string {
  const clean = text
    .replace(CSI, "")
    .replace(OSC, "")
    .replace(LINE_BREAKS, " ")
    .replace(CONTROL, "")
    .replace(BIDI, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join("")}…` : clean;
}

/** The versioned prompt: its text and `candidates-v3+<first 12 hex digits of its SHA-256>`. */
export async function loadPrompt(url: URL = DEFAULT_PROMPT_URL): Promise<{ prompt: string; promptVersion: string }> {
  const bytes = await readFile(url);
  return { prompt: bytes.toString("utf8"), promptVersion: `${PROMPT_NAME}+${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}` };
}

const LINE_SUFFIX = /:\d+(?:-\d+)?$/;
const SOURCE_CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** True when `source` (without a line suffix) is outside the repository by its text alone. */
function lexicallyOutside(path: string): boolean {
  if (path === "" || SOURCE_CONTROL.test(path) || path.includes("\\")) return true;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return true;
  const normal = posix.normalize(path);
  return normal === ".." || normal.startsWith("../");
}

/**
 * Checks each candidate's `source` without opening it (spec Q3, step 8). Outside by its text:
 * dropped, with no file-system call. Inside: `lstat` of each segment from the root; a symlink
 * segment stops the walk (kept, `source-unverified`), a missing one too (kept, `source-missing`).
 */
export async function checkSources(root: string, candidates: readonly Candidate[], fs: SourceFs): Promise<{ kept: Candidate[]; warnings: string[] }> {
  const kept: Candidate[] = [];
  const warnings: string[] = [];
  for (const [i, candidate] of candidates.entries()) {
    const n = i + 1;
    const path = candidate.source.replace(LINE_SUFFIX, "");
    if (lexicallyOutside(path)) {
      warnings.push(MESSAGES.sourceOutside(n, candidate.source));
      continue;
    }
    const segments = posix.normalize(path).split("/").filter((s) => s !== "" && s !== ".");
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      try {
        if ((await fs.lstat(current)).isSymbolicLink()) {
          warnings.push(MESSAGES.sourceSymlink(n, candidate.source));
          break;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        warnings.push(code === "ENOENT" || code === "ENOTDIR" ? MESSAGES.sourceMissing(n, candidate.source) : MESSAGES.sourceUnchecked(n, candidate.source, typeof code === "string" ? code : "unknown error"));
        break;
      }
    }
    kept.push(candidate);
  }
  return { kept, warnings };
}

function humanReport(root: string, promptVersion: string, candidates: readonly Candidate[]): string[] {
  const out = [...MESSAGES.header(root), ""];
  for (const [i, c] of candidates.entries()) {
    const pad = " ".repeat(`${i + 1}. `.length);
    out.push(`${i + 1}. ${printable(c.statement)}`);
    out.push(`${pad}source:   ${printable(c.source)} (${printable(c.sourceKind)})`);
    out.push(`${pad}lens:     ${printable(c.lens)}`);
    out.push(`${pad}why:      ${printable(c.rationale)}`);
    c.evidence.forEach((item, j) => out.push(`${pad}${j === 0 ? "evidence: " : "          "}${printable(item)}`));
    out.push("");
  }
  out.push(...MESSAGES.summary(candidates.length, promptVersion));
  return out;
}

function runnerDeps(deps: AnalyzeDeps): RunnerDeps | undefined {
  const given = [deps.env, deps.probe, deps.spawner].filter((seam) => seam !== undefined).length;
  if (given === 0) return undefined;
  if (given !== 3) throw new Error("analyze: env, probe and spawner must be given together");
  return { env: deps.env!, probe: deps.probe!, spawner: deps.spawner! };
}

/** The whole command. Writes stderr through `deps.stderr`; returns stdout and the exit code. */
export async function analyze(dir: string, options: AnalyzeOptions, deps: AnalyzeDeps = {}): Promise<AnalyzeResult> {
  const say = (lines: string[]) => {
    for (const line of lines) (deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`)))(line);
  };
  const fail = (exitCode: 1 | 2, lines: string[]): AnalyzeResult => {
    say(lines);
    return { exitCode, stdout: [] };
  };
  const local = options.local;
  const seams = local === undefined ? runnerDeps(deps) : undefined;
  const env = seams?.env ?? deps.env ?? process.env;

  // 1. CI first: nothing is stat'ed, read, started or contacted, and no notice is printed (INV-12).
  // With --runner local, the runner's own options come right after (endpoint policy, model,
  // --timeout, --context, --final-answer, the INVARIANTLY_LOCAL_API_KEY check), before anything else happens.
  let localRunner: typeof import("./local-runner.js") | undefined;
  let passes: { n: number; context: number } | undefined;
  if (local !== undefined) {
    localRunner = await import("./local-runner.js");
    // `--plan-only` needs no endpoint and no model; when given, they are validated like any other run.
    // The stand-ins below are never contacted or printed: --plan-only opens no connection.
    const selection = options.planOnly === true ? { ...local, endpoint: local.endpoint ?? "http://127.0.0.1/v1", model: local.model ?? "plan-only" } : local;
    const checked = localRunner.validateLocalOptions(selection, env, deps.platform ?? process.platform);
    if (!checked.ok) return fail(localRunner.localExitCodeFor(checked.failure), localRunner.describeLocalFailure(checked.failure));
    // Then --passes (and --plan-only, which needs it), before anything is read.
    if (options.passes !== undefined || options.planOnly === true) {
      const { parsePasses, MIN_PASSES, MAX_PASSES } = await import("./local-plan.js");
      const n = parsePasses(options.passes);
      const badOptions = (reason: string) => fail(2, localRunner!.describeLocalFailure({ runner: "local", kind: "bad-options", reason }));
      if (options.passes === undefined) return badOptions("--plan-only needs --passes");
      if (n === undefined) return badOptions(`--passes must be a whole number from ${MIN_PASSES} to ${MAX_PASSES}`);
      if (options.planOnly === true && options.json) return badOptions("--plan-only prints the plan for people and takes no --json");
      passes = { n, context: checked.options.context };
    }
  } else if (isCi(env.CI)) return fail(2, describeFailure({ kind: "ci", ci: env.CI }));
  else if (options.passes !== undefined || options.planOnly === true) return fail(2, ["✖ analyze: --passes and --plan-only work only with --runner local"]);

  // 2. The directory, then the work-tree root that contains it.
  const target = resolve(dir);
  try {
    if (!(await stat(target)).isDirectory()) return fail(2, MESSAGES.notDirectory(target));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return fail(2, code === "ENOENT" || code === "ENOTDIR" ? MESSAGES.notFound(target) : MESSAGES.unreadable(target, String(code ?? "unknown error")));
  }
  let root: string;
  let scope: Scope | undefined;
  try {
    const repo = await openRepo(target);
    root = repo.root;
    if (options.scope !== undefined) {
      const resolved = await resolveScope(options.scope, repo);
      if (!resolved.ok) return fail(2, SCOPE_MESSAGES.invalid("analyze", options.scope, resolved.reason));
      scope = resolved.scope;
      if (scope !== undefined) root = scope.dir;
    }
  } catch (error) {
    if (error instanceof GitError) return fail(2, MESSAGES.gitError(error.message));
    return fail(2, MESSAGES.unreadable(target, String((error as NodeJS.ErrnoException).code ?? "unknown error")));
  }
  try {
    const entries = await (deps.readdir ?? ((path: string) => realReaddir(path)))(root);
    if (scope !== undefined && entries.length === 0) return fail(2, SCOPE_MESSAGES.empty("analyze", scope.name));
    if (entries.every((name) => name === ".git")) return fail(2, MESSAGES.nothingToAnalyse(root));
  } catch (error) {
    return fail(2, MESSAGES.unreadable(root, String((error as NodeJS.ErrnoException).code ?? "unknown error")));
  }

  // 3. The versioned prompt; a missing file means a broken install.
  const promptUrl = deps.promptUrl ?? DEFAULT_PROMPT_URL;
  let prompt: string;
  let promptVersion: string;
  try {
    ({ prompt, promptVersion } = await loadPrompt(promptUrl));
  } catch {
    return fail(2, MESSAGES.brokenInstall(promptUrl.protocol === "file:" ? decodeURIComponent(promptUrl.pathname) : String(promptUrl)));
  }

  if (scope !== undefined) {
    try {
      ({ text: prompt, version: promptVersion } = withScopePrompt({ text: prompt, version: promptVersion }, await loadScopePrompt()));
    } catch {
      return fail(2, SCOPE_MESSAGES.brokenInstall("analyze"));
    }
    const selected = scope;
    deps = { ...deps, lstat: selected.guard({ lstat: deps.lstat ?? ((path: string) => realLstat(path)) }).lstat };
    if (localRunner !== undefined) {
      // The tools and the plan read through the same seams as before, confined to the selected directory.
      const { realToolFs } = await import("./local-tools.js");
      const { realPlanFs } = await import("./local-plan.js");
      deps = { ...deps, toolFs: selected.confine(deps.toolFs ?? realToolFs()), planFs: selected.confine(deps.planFs ?? realPlanFs()) };
    }
  }

  if (localRunner !== undefined && local !== undefined && passes !== undefined) {
    return analyzePasses(localRunner, root, prompt, promptVersion, local, passes, options, deps, say, fail, env, scope);
  }
  if (localRunner !== undefined && local !== undefined) return analyzeLocal(localRunner, root, prompt, promptVersion, local, options, deps, say, fail, env, scope);

  // 4. The notice, then one agent job with the runner's defaults.
  say(MESSAGES.notice(root));
  if (scope !== undefined) {
    say([SCOPE_MESSAGES.selected(scope.name), ...SCOPE_MESSAGES.bestEffort()]);
    if (!scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("analyze", scope.name));
  }
  const runOptions = deps.timeoutMs === undefined ? { cwd: root } : { cwd: root, timeoutMs: deps.timeoutMs };
  const result = seams === undefined ? await runAgents([{ prompt }], runOptions) : await runAgents([{ prompt }], runOptions, seams);
  if (!result.ok) return fail(exitCodeFor(result.failure) as 1 | 2, describeFailure(result.failure));

  // 5. Sources: checked, never opened.
  if (scope !== undefined && !scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("analyze", scope.name));
  const { kept, warnings } = await checkSources(root, result.candidates, { lstat: deps.lstat ?? ((path: string) => realLstat(path)) });
  if (kept.length === 0) return fail(1, [...warnings.map((w) => `⚠ ${w}`), ...MESSAGES.noneUsed()]);

  // 6. Output.
  if (options.json) return { exitCode: 0, stdout: [JSON.stringify(toJsonReport({ promptVersion, candidates: kept, warnings }), null, 2)] };
  say(warnings.map((w) => `⚠ ${w}`));
  return { exitCode: 0, stdout: humanReport(root, promptVersion, kept) };
}

/** The local runner's notice lines for a selected directory; none without one. */
const localScope = (scope: Scope | undefined) => (scope === undefined ? [] : [SCOPE_MESSAGES.selected(scope.name), SCOPE_MESSAGES.confined()]);

/** Steps 4–6 with `--runner local`: the same job, sources check and output; only the runner differs. */
async function analyzeLocal(
  runner: typeof import("./local-runner.js"),
  root: string,
  prompt: string,
  promptVersion: string,
  local: LocalSelection,
  options: AnalyzeOptions,
  deps: AnalyzeDeps,
  say: (lines: string[]) => void,
  fail: (exitCode: 1 | 2, lines: string[]) => AnalyzeResult,
  env: Record<string, string | undefined>,
  scope: Scope | undefined,
): Promise<AnalyzeResult> {
  const systemUrl = deps.systemPromptUrl ?? runner.DEFAULT_SYSTEM_URL;
  let system: Awaited<ReturnType<typeof runner.loadSystemPrompt>>;
  try {
    system = await runner.loadSystemPrompt(systemUrl);
  } catch {
    return fail(2, MESSAGES.brokenInstall(systemUrl.protocol === "file:" ? decodeURIComponent(systemUrl.pathname) : String(systemUrl)));
  }
  const result = await runner.runLocalAgents([{ prompt }], { cwd: root, selection: local, system }, {
    env,
    platform: deps.platform,
    fs: deps.toolFs,
    client: deps.localClient,
    now: deps.now,
    onReady: (facts) => say([...MESSAGES.localNotice(root, facts), ...localScope(scope)]),
    // Progress on stderr only, in invariantly's own words and numbers; stdout and --json are unchanged.
    onProgress: (event) => say([runner.describeProgress(event)]),
  });
  if (!result.ok) return fail(runner.localExitCodeFor(result.failure as LocalFailure), runner.describeLocalFailure(result.failure));

  const version = `${promptVersion}+${system.version}`;
  if (scope !== undefined && !scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("analyze", scope.name));
  const { kept, warnings } = await checkSources(root, result.candidates, { lstat: deps.lstat ?? ((path: string) => realLstat(path)) });
  const all = [...result.warnings, ...warnings];
  if (kept.length === 0) return fail(1, [...all.map((w) => `⚠ ${w}`), ...MESSAGES.noneUsed()]);
  if (options.json) return { exitCode: 0, stdout: [JSON.stringify(toJsonReport({ promptVersion: version, candidates: kept, warnings: all }), null, 2)] };
  say(all.map((w) => `⚠ ${w}`));
  return { exitCode: 0, stdout: humanReport(root, version, kept) };
}

const hours = (minutes: number) => (minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`);

/**
 * Steps 4–6 with `--runner local --passes <n>` (spec 2026-12-16): the plan, then `--plan-only` or the
 * passes one after another, then `checkSources` over the merged candidates, exact duplicates dropped,
 * and the output with `passes[]` in `--json`.
 */
async function analyzePasses(
  runner: typeof import("./local-runner.js"),
  root: string,
  prompt: string,
  promptVersion: string,
  local: LocalSelection,
  passes: { n: number; context: number },
  options: AnalyzeOptions,
  deps: AnalyzeDeps,
  say: (lines: string[]) => void,
  fail: (exitCode: 1 | 2, lines: string[]) => AnalyzeResult,
  env: Record<string, string | undefined>,
  scope: Scope | undefined,
): Promise<AnalyzeResult> {
  const planner = await import("./local-plan.js");
  const { makeScope } = await import("./local-tools.js");
  const broken = (url: URL) => fail(2, MESSAGES.brokenInstall(url.protocol === "file:" ? decodeURIComponent(url.pathname) : String(url)));
  const systemUrl = deps.systemPromptUrl ?? runner.DEFAULT_SYSTEM_URL;
  let system: Awaited<ReturnType<typeof runner.loadSystemPrompt>>;
  try {
    system = await runner.loadSystemPrompt(systemUrl);
  } catch {
    return broken(systemUrl);
  }
  const passUrl = deps.passPromptUrl ?? runner.DEFAULT_PASS_URL;
  let passPrompt: Awaited<ReturnType<typeof runner.loadPassPrompt>>;
  try {
    passPrompt = await runner.loadPassPrompt(passUrl);
  } catch {
    return broken(passUrl);
  }
  const badOptions = (reason: string, extra: Partial<LocalFailure> = {}) => fail(2, runner.describeLocalFailure({ runner: "local", kind: "bad-options", reason, ...extra }));
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return badOptions("the work tree cannot be read");
  }

  // The plan: no model, no connection.
  const made = await planner.makePlan(realRoot, passes.n, deps.planFs);
  if (!made.ok) return badOptions(made.reason);
  const plan: Plan = made.plan;
  const of = plan.passes.length;
  const jobs = plan.passes.map((p) => ({
    prompt,
    pass: {
      index: p.index,
      of,
      kind: p.kind,
      files: p.files.length,
      message: runner.passMessage(passPrompt, { index: p.index, of, kind: p.kind }, p.prefixes),
      scope: makeScope(p.files),
    },
  }));

  if (options.planOnly === true) {
    // Each pass's read budget, computed exactly as a run would; a pass that does not fit is bad-options.
    const budgets: number[] = [];
    for (const job of jobs) {
      const planned = runner.planJob(job, "candidates", system, passes.context);
      if (!planned.ok) return fail(2, runner.describeLocalFailure(planned.failure));
      budgets.push(planned.plan.budget);
    }
    say(localScope(scope));
    return { exitCode: 0, stdout: planner.describePlan(plan, budgets, passes.context) };
  }

  const result = await runner.runLocalPasses(jobs, { cwd: root, selection: local, system }, {
    env,
    platform: deps.platform,
    fs: deps.toolFs,
    client: deps.localClient,
    now: deps.now,
    onReady: (facts) => {
      const budgets = facts.passBudgets ?? [facts.budgetBytes];
      say([...MESSAGES.localPassesNotice(root, facts, {
        budgets: planner.budgetRange(budgets),
        passes: planner.passCount(plan, false),
        hash: plan.hash,
        total: planner.formatSize(budgets.reduce((sum, b) => sum + b, 0)),
        skipped: planner.describeSkipped(plan, false),
        timeoutTotal: hours((facts.timeoutMs / 60_000) * of),
      }), ...localScope(scope)]);
    },
    onProgress: (event) => say([runner.describeProgress(event)]),
  });
  // A server or environment failure: the run stopped; nothing from any pass is used.
  if (!result.ok) return fail(runner.localExitCodeFor(result.failure), runner.describeLocalFailure(result.failure));

  // Merge: pass order, then the model's order within a pass; sources checked; exact duplicates dropped.
  const merged = result.reports.flatMap((r) => r.candidates.map((candidate) => ({ candidate, pass: r.index })));
  const origin = new Map(merged.map((m, i) => [m.candidate, { position: i + 1, pass: m.pass }]));
  if (scope !== undefined && !scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("analyze", scope.name));
  const { kept, warnings } = await checkSources(root, merged.map((m) => m.candidate), { lstat: deps.lstat ?? ((path: string) => realLstat(path)) });
  const { normaliseStatement } = await import("./merge.js");
  const first = new Map<string, number>();
  const final: Candidate[] = [];
  const repeated: string[] = [];
  for (const candidate of kept) {
    const { position } = origin.get(candidate)!;
    const key = normaliseStatement(candidate.statement);
    const earlier = first.get(key);
    if (earlier !== undefined) {
      repeated.push(MESSAGES.statementRepeated(position, earlier));
      continue;
    }
    first.set(key, position);
    final.push(candidate);
  }
  const all = [...result.warnings, ...warnings, ...repeated];
  if (final.length === 0) {
    const failed = result.reports.filter((r) => r.status !== "ok").length;
    const timedOut = result.reports.some((r) => r.status === "timeout");
    return fail(timedOut ? 2 : 1, [...all.map((w) => `⚠ ${w}`), ...MESSAGES.noPassUsable(failed, of)]);
  }

  const version = `${promptVersion}+${system.version}+${passPrompt.version}+${plan.hash}`;
  if (options.json) {
    const report = { ...toJsonReport({ promptVersion: version, candidates: final, warnings: all }), passes: passesField(plan, result.reports, final, origin, planner.cleanPath) };
    return { exitCode: 0, stdout: [JSON.stringify(report, null, 2)] };
  }
  say(all.map((w) => `⚠ ${w}`));
  return { exitCode: 0, stdout: humanReport(root, version, final) };
}

/** `passes[]` of `analyze --json` (passes mode only): one entry per planned pass. */
function passesField(
  plan: Plan,
  reports: readonly LocalPassReport[],
  final: readonly Candidate[],
  origin: ReadonlyMap<Candidate, { position: number; pass: number }>,
  clean: (path: string) => string,
) {
  return plan.passes.map((p) => {
    const r = reports.find((report) => report.index === p.index)!;
    return {
      index: p.index,
      kind: p.kind,
      scope: p.prefixes.slice(0, 5).map(clean),
      files: p.files.length,
      status: r.status,
      candidates: final.filter((c) => origin.get(c)?.pass === p.index).length,
      bytesRead: r.bytesRead,
      turns: r.turns,
      outOfScope: r.outOfScope,
      correction: r.correction,
    };
  });
}
