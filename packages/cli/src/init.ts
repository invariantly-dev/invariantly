import { constants, access as realAccess, lstat as realLstat, open as realOpen, readdir as realReaddir, readFile as realReadFile, rename as realRename, stat, unlink as realUnlink } from "node:fs/promises";
import { unlinkSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, parseDocument, type YAMLMap } from "yaml";
import { checkSources, DEFAULT_PROMPT_URL, loadPrompt, MAX_PRINTED, printable } from "./analyze.js";
import { checkRegistryText, type CheckResult, type TestScan } from "./check.js";
import { isCi, type Probe } from "./doctor.js";
import { GitError, openRepo } from "./git.js";
import { DEFAULT_LINK_PROMPT_URL, draftOrder, LINK_DRAFT_NAME, loadLinkPrompt, targetLine, verifyLinks, type KeptLink } from "./link.js";
import { mergeDrafts, type LinksDraft } from "./merge.js";
import { buildDraft, checkDraft, DRAFT_FLAGS, DRAFT_MODE, DRAFT_NAME, filterCandidates, nextIds, REGISTRY_NAME, sourceNotes, type DraftData } from "./propose.js";
import { describeFailure, exitCodeFor, runAgents, type RunnerDeps, type RunnerFailure, type Spawner } from "./runner.js";
import { loadScopePrompt, REPLACED, resolveScope, SCOPE_MESSAGES, withScopePrompt, type Scope } from "./scope.js";
import type { Problem } from "./validate.js";

// `invariantly init [dir]` (.ai/specs/2026-12-13-init.md, "invariantly init"; PR 2 of its phasing).
// From no registry to a checked `invariants.yaml` in one command: the propose analysis with no
// registry (prompt candidates-v3, propose's filters, ids and statuses), a first write of the
// rules-only registry, then `link`'s analysis unchanged (prompt link-v1 byte for byte, reading the
// file just written) and `apply`'s merge (`mergeDrafts`) of the verified links, written to a
// temporary file renamed over `invariants.yaml` (owner answer Q5 C, "write twice").
// Not exported from the package.
// Promises: INV-26 (creates no file but invariants.yaml and, while it runs, its temporary file;
// creates invariants.yaml only where nothing exists and with no rule approved; replaces it at most
// once, only with verified links added and only while it is the file it wrote; never opens a path
// named in an agent's output), INV-27 (exit codes and output), INV-12 (no agent, no notice and no
// file in CI), INV-11, INV-13 and INV-15 (through the runner and its own messages). It reuses the
// analysis, filter and verification code of `propose` and `link`, not their write paths: INV-19 and
// INV-21 are unchanged. Both writes happen here, outside the runner (INV-13): the first after the
// propose runner call returned and before the link runner call starts, the second after the link
// runner call returned.
// File-system use: `stat` of [dir], `openRepo` (read-only), `readdir` of the root, `lstat` of
// invariants.yaml, of the temporary path and of the two draft names (never opened), `access` of the
// root, `check`'s read-only scan of the test files (before the first agent, before the second, and
// on the final file), reads of the package's own prompt files, `lstat` of the segments of
// in-repository sources, one exclusive create of invariants.yaml, re-reads of invariants.yaml, one
// exclusive create of the temporary file and one `rename` of it onto invariants.yaml, and `unlink`
// of its own temporary file (or of the invariants.yaml it created, when writing it failed).
// With `--scope <dir>` (.ai/specs/2026-12-17-directory-scope.md) a strict subdirectory takes the place of
// the work-tree root in all of the above (INV-34; scope.ts): only that directory gets a registry,
// whatever exists above or beside it. Without it nothing changes.

export const INIT_TEMP_NAME = ".invariants.yaml.init.tmp";
/** The only flags a file is ever opened with for writing: exclusive create, never following a link. */
export const INIT_FLAGS = DRAFT_FLAGS;
export const INIT_MODE = DRAFT_MODE;

export type { Probe, Spawner };

interface Identity {
  dev: number | bigint;
  ino: number | bigint;
}

interface EntryStat extends Identity {
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface InitHandle {
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
  sync(): Promise<void>;
  stat(): Promise<Identity>;
  close(): Promise<void>;
}

/** File-system seams. Tests replace single calls to simulate a failing write or rename. */
export interface InitFs {
  /** Never follows a symlink. */
  lstat(path: string): Promise<EntryStat>;
  readdir(path: string): Promise<string[]>;
  access(path: string, mode: number): Promise<void>;
  readFile(path: string): Promise<Buffer>;
  /** Opens for writing; always called with `INIT_FLAGS`. */
  open(path: string, flags: number, mode: number): Promise<InitHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface InitDeps {
  /** Runner seams, passed straight to `runAgents`; give all three or none. `env` also decides CI. */
  env?: Record<string, string | undefined>;
  probe?: Probe;
  spawner?: Spawner;
  fs?: Partial<InitFs>;
  /** Receives each stderr line as it happens, so the notice appears before the long run. */
  stderr?: (line: string) => void;
  /** Unit seam: where the prompt files are read from. The command uses `dist/prompts/`. */
  promptUrls?: { candidates?: URL; link?: URL };
  /** Unit seam only; the command has no timeout flag and uses the runner's default. */
  timeoutMs?: number;
  /** Unit seam only, to force the merge to fail; the command uses `mergeDrafts`. */
  merge?: typeof mergeDrafts;
  /**
   * Called with a cleanup while the temporary file exists; returns the function that removes the
   * handler again. The command removes the temporary file on SIGINT / SIGTERM and exits 130 / 143.
   */
  onInterrupt?: (cleanup: () => void) => () => void;
}

export interface InitResult {
  exitCode: 0 | 1 | 2;
  /** Lines for stdout; empty on every failure. */
  stdout: string[];
}

const defaultFs: InitFs = {
  lstat: (p) => realLstat(p),
  readdir: (p) => realReaddir(p),
  access: (p, mode) => realAccess(p, mode),
  readFile: (p) => realReadFile(p),
  open: (p, flags, mode) => realOpen(p, flags, mode),
  rename: (a, b) => realRename(a, b),
  unlink: (p) => realUnlink(p),
};

const path = (p: string) => printable(p, MAX_PRINTED);
const code40 = (code: string) => printable(code, 40);

/** Every message `init` writes itself; agent text reaches them only through `printable()`. */
export const MESSAGES = {
  notFound: (dir: string) => [`✖ init: ${path(dir)} does not exist`],
  notDirectory: (dir: string) => [`✖ init: ${path(dir)} is not a directory`],
  unreadable: (dir: string, code: string) => [`✖ init: cannot read ${path(dir)} (${code40(code)})`],
  gitError: (message: string) => [`✖ init: ${printable(message, MAX_PRINTED)}`],
  nothingToAnalyse: (root: string) => [`✖ init: nothing to analyse in ${path(root)}: it holds only .git`],
  registryExists: (scope?: Scope) => [
    scope === undefined
      ? "✖ init: invariants.yaml already exists: run invariantly propose for new rules, invariantly link for test links, and invariantly apply to merge a reviewed draft."
      : `✖ init: ${scope.name}/invariants.yaml already exists: run ${scope.command("propose")} for new rules, ${scope.command("link")} for test links, and ${scope.command("apply")} to merge a reviewed draft.`,
  ],
  registryUnchecked: (file: string, code: string) => [`✖ init: cannot check whether ${path(file)} exists (${code40(code)}); nothing was written`],
  leftover: (temp: string) => [`✖ init: ${path(temp)} exists, left by an interrupted init; delete it, then run init again. Nothing was written.`],
  tempUnchecked: (temp: string, code: string) => [`✖ init: cannot check whether ${path(temp)} exists (${code40(code)}); nothing was written`],
  notWritable: (root: string) => [`✖ init: ${path(root)} is not writable; nothing was written`],
  scanFailed: (code: string) => [`✖ init: cannot read the test files (${code40(code)}); nothing was written`],
  brokenInstall: (file: string) => [`✖ init: cannot read the prompt file ${path(file)}; the installation is broken`, "  Reinstall @invariantly/cli."],
  leftoverDraft: (draft: string) => `⚠ ${path(draft)} exists: not used by init; delete it after you have reviewed invariants.yaml`,
  notice: (root: string) => [
    `ℹ init: running the \`claude\` CLI you installed and signed in to, read-only, on ${path(root)}`,
    "  It reads files in this repository and sends their content to the model provider through that CLI.",
    "  You are responsible for staying within your own agreement with the provider.",
    `  Two agents, one after the other, no retries, each stopped after 15 min. Only ${REGISTRY_NAME} is created.`,
  ],
  step1: () => "step 1 of 2: finding promises (up to 15 minutes)",
  step2: (count: number) => `step 2 of 2: finding tests for ${count} rule(s) (up to 15 minutes)`,
  noneLeft: (scope?: Scope) => [
    "✖ init: no rule was found (no candidate was left after removing those outside the repository, empty, too long or repeated); nothing was written",
    scope === undefined
      ? "  Write a first rule by hand in invariants.yaml (see docs/format.md), then use invariantly link and invariantly apply."
      : `  Write a first rule by hand in ${scope.name}/invariants.yaml (see docs/format.md), then use ${scope.command("link")} and ${scope.command("apply")}.`,
  ],
  registryInvalid: (problems: readonly Problem[]) => [
    "✖ init: the registry did not pass validation; nothing was written",
    ...problems.map((p) => `  ${p.path || "(file)"}  ${printable(p.message, MAX_PRINTED)}`),
  ],
  appeared: (file: string) => [`✖ init: ${path(file)} appeared while the agent ran; it was left alone and nothing was written`],
  createFailed: (file: string, code: string) => [`✖ init: cannot create ${path(file)} (${code40(code)}); nothing was written`],
  writeFailed: (file: string, code: string, cleanup: Cleanup) => [`✖ init: writing ${path(file)} failed (${code40(code)})`, FIRST_CLEANUP[cleanup]],
  /** Q4: every failure after the first write leaves the rules-only registry and exits 0 with this warning. */
  linkFailed: (reason: string, scope?: Scope) => [
    `⚠ link step failed (${printable(reason, 200)}): no test is linked`,
    scope === undefined ? `  Next: invariantly link, then invariantly apply ${LINK_DRAFT_NAME}` : `  Next: ${scope.command("link")}, then, after you reviewed its draft, ${scope.command("apply")}`,
  ],
  registryChanged: (scope?: Scope) => [
    scope === undefined
      ? `⚠ invariants.yaml changed while init ran: links not written; run invariantly link, then invariantly apply ${LINK_DRAFT_NAME}.`
      : `⚠ ${scope.name}/invariants.yaml changed while init ran: links not written; run ${scope.command("link")}, then, after you reviewed its draft, ${scope.command("apply")}.`,
  ],
  tempCleanup: (temp: string, cleanup: Cleanup) => (cleanup === "removed" || cleanup === "gone" ? [] : [`⚠ ${TEMP_CLEANUP[cleanup](path(temp))}`]),
  /** The fixed header of the written file, without the `#` that YAML adds. */
  header: (rulesPrompt: string, linkPrompt?: string) => [
    linkPrompt === undefined
      ? `Registry written by \`invariantly init\`, prompt ${printable(rulesPrompt, 200)}. No test is linked yet.`
      : `Registry written by \`invariantly init\`, prompts ${printable(rulesPrompt, 200)} and ${printable(linkPrompt, 200)}.`,
    "No rule is approved yet: review each rule and set status: approved only on the rules you accept.",
    "Rules with status to-confirm were inferred from code and may describe a bug.",
    ...(linkPrompt === undefined
      ? []
      : [
          "Each tests: entry was proposed by an agent. invariantly checked only that the test exists and is active,",
          "not that it fails when the rule is broken: keep a link only if the test really checks the rule.",
        ]),
    "The agent misses rules: add the missing ones yourself. Never give a rule an id that a deleted rule had.",
  ],
};

type Cleanup = "removed" | "gone" | "replaced" | "unchecked";
const FIRST_CLEANUP: Record<Cleanup, string> = {
  removed: "  The partly written file was removed. Nothing else in the repository was changed.",
  gone: "  The partly written file is no longer there. Nothing else in the repository was changed.",
  replaced: "  Another file now has that name; it was left alone. Nothing else in the repository was changed.",
  unchecked: "  The partly written file could not be checked, so it was not removed: delete it yourself. Nothing else in the repository was changed.",
};
const TEMP_CLEANUP: Record<"replaced" | "unchecked", (temp: string) => string> = {
  replaced: (temp) => `another file now has the name ${temp}; it was left alone`,
  unchecked: (temp) => `${temp} could not be checked, so it was not removed: delete it yourself`,
};

const codeOf = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
};
const urlPath = (url: URL) => (url.protocol === "file:" ? decodeURIComponent(url.pathname) : String(url));
const sameFile = (a: Identity, b: Identity) => BigInt(a.dev) === BigInt(b.dev) && BigInt(a.ino) === BigInt(b.ino);

function runnerDeps(deps: InitDeps): RunnerDeps | undefined {
  const given = [deps.env, deps.probe, deps.spawner].filter((seam) => seam !== undefined).length;
  if (given === 0) return undefined;
  if (given !== 3) throw new Error("init: env, probe and spawner must be given together");
  return { env: deps.env!, probe: deps.probe!, spawner: deps.spawner! };
}

/** The real interrupt handling: while the temporary file exists, SIGINT / SIGTERM remove it before the process ends. */
function processInterrupt(cleanup: () => void): () => void {
  const onInt = () => {
    cleanup();
    process.exit(130);
  };
  const onTerm = () => {
    cleanup();
    process.exit(143);
  };
  process.once("SIGINT", onInt);
  process.once("SIGTERM", onTerm);
  return () => {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  };
}

/** The runner's own first line, without its `✖ claude runner: ` prefix: the reason in `⚠ link step failed (…)`. */
function failureReason(failure: RunnerFailure): string {
  return (describeFailure(failure)[0] ?? failure.kind).replace(/^✖ claude runner: /, "");
}

/** The comment lines at the very top of a YAML text, before its first non-comment line, without `#` and one following space. */
export function leadingComment(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("#")) break;
    out.push(line.replace(/^# ?/, ""));
  }
  return out;
}

/**
 * Replaces the header comment of a registry text this run built, through the `yaml` Document API.
 * The parser attaches a leading comment to the document, the top-level map or its first key,
 * depending on the text; all three are cleared before the new header is set, so the old header is
 * replaced, never stacked. Returns undefined when the data would change, or when the output's
 * leading comment block is not exactly `header` (neither happens for text `yaml` itself wrote).
 */
export function withHeader(text: string, header: readonly string[]): string | undefined {
  const doc = parseDocument(text);
  const top = doc.contents as YAMLMap;
  doc.commentBefore = null;
  top.commentBefore = null;
  const first = top.items[0];
  if (first !== undefined) {
    const key = first.key as { commentBefore?: string | null } | null;
    if (key !== null && typeof key === "object") key.commentBefore = null;
  }
  top.commentBefore = header.map((line) => ` ${line}`).join("\n");
  const out = doc.toString({ lineWidth: 0 });
  if (!isDeepStrictEqual(parse(out), parse(text))) return undefined;
  return isDeepStrictEqual(leadingComment(out), [...header]) ? out : undefined;
}

/** The ids of every marker the scan found, linked or naming no rule. */
function markerIds(result: CheckResult): string[] {
  return [...new Set([...result.links.filter((l) => l.via === "marker").map((l) => l.id), ...result.unknownMarkers.map((m) => m.id)])];
}

/** The scan placeholder: `check` needs a valid registry; the scan of test files does not depend on its rules. */
const PLACEHOLDER = "version: 0\nrules:\n  - { id: INV-01, statement: s, source: s, rationale: s }\n";

/** The whole command. Writes stderr through `deps.stderr`; returns stdout and the exit code. */
export async function init(dir: string, options: { schema: object; scope?: string }, deps: InitDeps = {}): Promise<InitResult> {
  const say = (lines: readonly string[]) => {
    for (const line of lines) (deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`)))(line);
  };
  const fail = (exitCode: 1 | 2, lines: string[]): InitResult => {
    say(lines);
    return { exitCode, stdout: [] };
  };
  const seams = runnerDeps(deps);
  const env = seams?.env ?? process.env;
  let fs: InitFs = { ...defaultFs, ...deps.fs };

  // 1a. CI first: nothing is stat'ed, read or started, and no notice is printed (INV-12).
  if (isCi(env.CI)) return fail(2, describeFailure({ kind: "ci", ci: env.CI }));

  // 1b. The directory, then the work-tree root that contains it.
  const target = resolve(dir);
  try {
    if (!(await stat(target)).isDirectory()) return fail(2, MESSAGES.notDirectory(target));
  } catch (error) {
    const code = codeOf(error);
    return fail(2, code === "ENOENT" || code === "ENOTDIR" ? MESSAGES.notFound(target) : MESSAGES.unreadable(target, code));
  }
  let root: string;
  let scope: Scope | undefined;
  try {
    const repo = await openRepo(target);
    root = repo.root;
    if (options.scope !== undefined) {
      const resolved = await resolveScope(options.scope, repo);
      if (!resolved.ok) return fail(2, SCOPE_MESSAGES.invalid("init", options.scope, resolved.reason));
      scope = resolved.scope;
      if (scope !== undefined) root = scope.dir;
    }
  } catch (error) {
    if (error instanceof GitError) return fail(2, MESSAGES.gitError(error.message));
    return fail(2, MESSAGES.unreadable(target, codeOf(error)));
  }
  try {
    const entries = await fs.readdir(root);
    if (scope !== undefined && entries.length === 0) return fail(2, SCOPE_MESSAGES.empty("init", scope.name));
    if (entries.every((name) => name === ".git")) return fail(2, MESSAGES.nothingToAnalyse(root));
  } catch (error) {
    return fail(2, MESSAGES.unreadable(root, codeOf(error)));
  }

  if (scope !== undefined) {
    // Reads never follow a link, and every call first checks that the selected directory is still there.
    const selected = scope;
    fs = scope.guard({ ...defaultFs, readFile: (p: string) => selected.readRegular(p), ...deps.fs });
  }

  // 1c. Nothing may exist at invariants.yaml (a file, an empty file, a directory, a link): only `lstat`ed, never opened or followed.
  const registryPath = join(root, REGISTRY_NAME);
  const tempPath = join(root, INIT_TEMP_NAME);
  try {
    await fs.lstat(registryPath);
    return fail(2, MESSAGES.registryExists(scope));
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.registryUnchecked(registryPath, codeOf(error)));
  }
  // A leftover temporary file means an earlier init was interrupted.
  try {
    await fs.lstat(tempPath);
    return fail(2, MESSAGES.leftover(tempPath));
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.tempUnchecked(tempPath, codeOf(error)));
  }

  // 1d. The root must be writable before any provider usage is spent (advisory; the writes handle every error).
  try {
    await fs.access(root, constants.W_OK);
  } catch {
    return fail(2, MESSAGES.notWritable(root));
  }

  // 1e. `check`'s scan of the test files, read-only: unreadable test files stop the run, and markers decide the first id.
  let markers: string[];
  try {
    markers = markerIds((await checkRegistryText(PLACEHOLDER, registryPath, options.schema)).result);
  } catch (error) {
    return fail(2, MESSAGES.scanFailed(codeOf(error)));
  }

  // 1f. Both prompts, before any agent starts: a broken install stops here.
  const candidatesUrl = deps.promptUrls?.candidates ?? DEFAULT_PROMPT_URL;
  const linkUrl = deps.promptUrls?.link ?? DEFAULT_LINK_PROMPT_URL;
  let rulesPrompt: { prompt: string; promptVersion: string };
  let linkPrompt: { text: string; version: string };
  try {
    rulesPrompt = await loadPrompt(candidatesUrl);
  } catch {
    return fail(2, MESSAGES.brokenInstall(urlPath(candidatesUrl)));
  }
  try {
    linkPrompt = await loadLinkPrompt(linkUrl);
  } catch {
    return fail(2, MESSAGES.brokenInstall(urlPath(linkUrl)));
  }

  if (scope !== undefined) {
    try {
      // The same instruction, in the same place, as `propose --scope` and `link --scope`.
      const instruction = await loadScopePrompt();
      const rules = withScopePrompt({ text: rulesPrompt.prompt, version: rulesPrompt.promptVersion }, instruction);
      rulesPrompt = { prompt: rules.text, promptVersion: rules.version };
      linkPrompt = withScopePrompt(linkPrompt, instruction);
    } catch {
      return fail(2, SCOPE_MESSAGES.brokenInstall("init"));
    }
  }

  // Leftover drafts are not read, used or deleted; one warning each.
  for (const name of [DRAFT_NAME, LINK_DRAFT_NAME]) {
    const draft = join(root, name);
    if (await fs.lstat(draft).then(() => true, () => false)) say([MESSAGES.leftoverDraft(draft)]);
  }

  // 2. Step 1 of 2: the propose analysis with no registry. The notice is printed once, before the first agent.
  say(MESSAGES.notice(root));
  if (scope !== undefined) {
    say([SCOPE_MESSAGES.selected(scope.name), ...SCOPE_MESSAGES.bestEffort()]);
    if (!scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("init", scope.name));
  }
  say([MESSAGES.step1()]);
  const runOptions = deps.timeoutMs === undefined ? { cwd: root } : { cwd: root, timeoutMs: deps.timeoutMs };
  const first = seams === undefined ? await runAgents([{ prompt: rulesPrompt.prompt }], runOptions) : await runAgents([{ prompt: rulesPrompt.prompt }], runOptions, seams);
  if (!first.ok) return fail(exitCodeFor(first.failure) as 1 | 2, describeFailure(first.failure));

  const place = new Map(first.candidates.map((c, i) => [c, i + 1] as const));
  const sources = await checkSources(root, first.candidates, { lstat: (p: string) => fs.lstat(p) });
  const filtered = filterCandidates(sources.kept, undefined, (c) => place.get(c)!);
  const warnings = [...sources.warnings, ...filtered.warnings];
  if (filtered.kept.length === 0) return fail(1, [...warnings.map((w) => `⚠ ${w}`), ...MESSAGES.noneLeft(scope)]);
  say(warnings.map((w) => `⚠ ${w}`));

  // Ids start above the highest marker, so a leftover marker cannot cover a new, unrelated rule.
  const built = buildDraft(filtered.kept, { ids: markers, statements: new Map() }, rulesPrompt.promptVersion, sourceNotes(filtered.kept, sources.warnings, (c) => place.get(c)!));
  const rulesText = withHeader(built.text, MESSAGES.header(rulesPrompt.promptVersion));
  const problems = rulesText === undefined ? [{ path: "", message: "the header could not be set without changing the data" }] : checkRegistry(rulesText, built.data, options.schema);
  if (problems.length > 0) return fail(1, MESSAGES.registryInvalid(problems));
  const rulesBytes = Buffer.from(rulesText!, "utf8");

  // 3. First write: one exclusive create of invariants.yaml. From here on a valid registry exists and every failure leaves it (Q4).
  const created = await writeExclusive(registryPath, rulesBytes, fs);
  if (created.kind === "exists") return fail(2, MESSAGES.appeared(registryPath));
  if (created.kind === "create-failed") return fail(2, MESSAGES.createFailed(registryPath, created.code));
  if (created.kind === "write-failed") return fail(2, MESSAGES.writeFailed(registryPath, created.code, created.cleanup));
  const written = { identity: created.identity, bytes: rulesBytes };

  let finalText = rulesText!;
  let linked: KeptLink[] = [];
  let changed = false;
  const step2 = await linkStep();
  if (step2 !== undefined) say(step2);

  // 6. The static check in-process, read-only, on what init wrote; the summary counts come from it.
  let checked: CheckResult | undefined;
  try {
    checked = (await checkRegistryText(finalText, registryPath, options.schema)).result;
  } catch {
    checked = undefined;
  }
  return { exitCode: 0, stdout: summary(built.data, linked, checked, changed, scope) };

  /** Steps 4–5. Returns the warning lines when the links are not written, undefined otherwise. */
  async function linkStep(): Promise<string[] | undefined> {
    if (scope !== undefined && !scope.intact()) return MESSAGES.linkFailed(REPLACED, scope);
    // 4. The file must still be the one written; the link analysis reads it, exactly as `link` does.
    if (!(await unchanged(registryPath, written, fs))) {
      changed = true;
      return MESSAGES.registryChanged(scope);
    }
    let scan: TestScan;
    let targets: string[];
    const ids = built.data.rules.map((r) => r.id);
    try {
      const result = await checkRegistryText(rulesText!, registryPath, options.schema);
      if (result.scan === undefined) return MESSAGES.linkFailed("the registry did not pass validation", scope);
      scan = result.scan;
      const uncovered = new Set(result.result.untested.map((u) => u.id));
      targets = ids.filter((id) => uncovered.has(id));
    } catch (error) {
      return MESSAGES.linkFailed(`cannot read the test files: ${codeOf(error)}`, scope);
    }
    if (targets.length === 0) return undefined;
    say([MESSAGES.step2(targets.length)]);
    // Never start the second agent in a directory that is no longer the one selected.
    if (scope !== undefined && !scope.intact()) return MESSAGES.linkFailed(REPLACED, scope);
    const job = { prompt: `${linkPrompt.text}${targetLine(targets)}`, output: "links" as const };
    const second = seams === undefined ? await runAgents([job], runOptions) : await runAgents([job], runOptions, seams);
    if (!second.ok) return MESSAGES.linkFailed(failureReason(second.failure), scope);
    const verified = verifyLinks(second.links, { ids, targets, scan, schema: options.schema });
    say(verified.warnings.map((w) => `⚠ ${w}`));
    const ordered = draftOrder(verified.kept, targets);
    if (ordered.length === 0) return undefined;

    // 5. The same merge `apply` uses, on the registry with its final header; then a temporary file and one rename.
    const headed = withHeader(rulesText!, MESSAGES.header(rulesPrompt.promptVersion, linkPrompt.version));
    if (headed === undefined) return MESSAGES.linkFailed("the merged registry did not pass validation", scope);
    const draft: LinksDraft = {
      kind: "links",
      label: "init",
      links: targets
        .filter((id) => ordered.some((l) => l.id === id))
        .map((id, i) => ({ id, path: `/links/${i}`, tests: ordered.filter((l) => l.id === id).map((l, j) => ({ test: l.test, reason: l.reason, path: `/links/${i}/tests/${j}` })) })),
    };
    const merged = (deps.merge ?? mergeDrafts)({ registry: headed, drafts: [draft], scan, schema: options.schema });
    if (!merged.ok) return MESSAGES.linkFailed("the merged registry did not pass validation", scope);
    // The merge keeps comments: the file still carries exactly one header, the linked one.
    if (!isDeepStrictEqual(leadingComment(merged.text), MESSAGES.header(rulesPrompt.promptVersion, linkPrompt.version))) {
      return MESSAGES.linkFailed("the merged registry did not keep its header", scope);
    }
    const bytes = Buffer.from(merged.text, "utf8");

    const temp = await writeExclusive(tempPath, bytes, fs);
    if (temp.kind === "exists") return MESSAGES.linkFailed(`${INIT_TEMP_NAME} appeared while init ran; it was left alone`, scope);
    if (temp.kind === "create-failed") return MESSAGES.linkFailed(`cannot create ${INIT_TEMP_NAME}: ${temp.code}`, scope);
    if (temp.kind === "write-failed") return [...MESSAGES.linkFailed(`writing ${INIT_TEMP_NAME} failed: ${temp.code}`, scope), ...MESSAGES.tempCleanup(tempPath, temp.cleanup)];
    const release = (deps.onInterrupt ?? processInterrupt)(() => {
      if (scope === undefined || scope.intact()) removeOwnSync(tempPath, temp.identity);
    });
    try {
      if (!(await unchanged(registryPath, written, fs))) {
        changed = true;
        return [...MESSAGES.registryChanged(scope), ...MESSAGES.tempCleanup(tempPath, await removeOwn(tempPath, temp.identity, fs))];
      }
      try {
        await fs.rename(tempPath, registryPath);
      } catch (error) {
        return [...MESSAGES.linkFailed(`replacing invariants.yaml failed: ${codeOf(error)}`, scope), ...MESSAGES.tempCleanup(tempPath, await removeOwn(tempPath, temp.identity, fs))];
      }
    } finally {
      release();
    }
    finalText = merged.text;
    linked = ordered;
    return undefined;
  }
}

/** The rules-only registry in memory: valid (schema, duplicate ids), parses to exactly the data built, unique statements, and no rule `approved`. */
/**
 * Exported for tests only (not part of the package): real input never reaches the `approved`
 * checks, because `buildDraft` assigns only `proposed` and `to-confirm`; they guard INV-26 against a
 * future change there. The data built and the text to be written are each checked on their own.
 */
export function checkRegistry(text: string, data: DraftData, schema: object): Problem[] {
  const problems = checkDraft(text, data, [], schema);
  data.rules.forEach((rule, i) => {
    if ((rule.status as string) === "approved") problems.push({ path: `/rules/${i}/status`, message: "init never writes a rule as approved (in the rules built)" });
  });
  const parsed = parse(text) as { rules?: Array<{ status?: unknown }> } | null;
  parsed?.rules?.forEach((rule, i) => {
    if (rule.status === "approved") problems.push({ path: `/rules/${i}/status`, message: "init never writes a rule as approved (in the text to write)" });
  });
  return problems;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function summary(data: DraftData, linked: readonly KeptLink[], checked: CheckResult | undefined, changed: boolean, scope?: Scope): string[] {
  const out: string[] = [];
  const where = scope === undefined ? REGISTRY_NAME : `${scope.name}/${REGISTRY_NAME}`;
  if (linked.length > 0) {
    out.push(`Test links written to ${where}: ${plural(linked.length, "link")} for ${plural(new Set(linked.map((l) => l.id)).size, "rule")}`);
    let previous = "";
    for (const l of linked) {
      if (l.id !== previous) {
        out.push(`  ${l.id}`);
        previous = l.id;
      }
      out.push(`    ${printable(l.test, MAX_PRINTED)}`, `      ${printable(l.reason, MAX_PRINTED)}`);
    }
    out.push("");
  }
  const ids = data.rules.map((r) => r.id);
  const range = ids.length === 1 ? ids[0]! : `${ids[0]} to ${ids.at(-1)}`;
  const proposed = data.rules.filter((r) => r.status === "proposed").length;
  const toConfirm = data.rules.filter((r) => r.status === "to-confirm").length;
  out.push(`✔ ${where} written: ${plural(ids.length, "rule")} (${range}): ${proposed} proposed, ${toConfirm} to-confirm, none approved`);
  if (checked !== undefined) {
    const untested = checked.untested.map((u) => u.id);
    out.push(`  Rules with an active test:  ${checked.ruleCount - untested.length}`);
    out.push(`  Rules without a test (${untested.length}):${untested.length === 0 ? "  none" : `  ${untested.join(", ")}`}`);
    const unknown = [...new Set(checked.unknownMarkers.map((m) => m.id))];
    if (unknown.length > 0) out.push(`  Markers naming no rule (${unknown.length}):  ${unknown.join(", ")}`);
  }
  out.push(`  Rules still to review:      ${ids.length} (set status: approved on the rules you accept)`);
  if (linked.length > 0) out.push("  Every link was found by an agent: keep one only if the test really checks the rule.");
  if (checked !== undefined && !checked.ok) {
    out.push("  invariantly check exits 1 until every rule has an active test and every marker names a rule:");
    out.push(scope === undefined
      ? `  link a test with invariantly link and invariantly apply ${LINK_DRAFT_NAME}, or mark one with [INV-NN].`
      : `  link a test with ${scope.command("link")} and ${scope.command("apply")}, or mark one with [INV-NN].`);
  }
  if (changed) out.push("  invariants.yaml changed after init wrote it; these counts are for the file init wrote.");
  out.push(scope === undefined ? "Next: npx @invariantly/cli check" : `Next: npx @invariantly/cli check ${scope.argument(join(scope.dir, REGISTRY_NAME))}`);
  return out;
}

/** Whether the entry at `path` is still a regular file with the identity and the bytes written. */
async function unchanged(path: string, written: { identity: Identity; bytes: Buffer }, fs: InitFs): Promise<boolean> {
  try {
    const now = await fs.lstat(path);
    if (!now.isFile() || now.isSymbolicLink() || !sameFile(now, written.identity)) return false;
    return (await fs.readFile(path)).equals(written.bytes);
  } catch {
    return false;
  }
}

type WriteOutcome =
  | { kind: "ok"; identity: Identity }
  | { kind: "exists" }
  | { kind: "create-failed"; code: string }
  | { kind: "write-failed"; code: string; cleanup: Cleanup };

/** One exclusive create, one write of the whole buffer, fsync, close. On a failed write, removes only its own file. */
async function writeExclusive(path: string, bytes: Buffer, fs: InitFs): Promise<WriteOutcome> {
  let handle: InitHandle;
  try {
    handle = await fs.open(path, INIT_FLAGS, INIT_MODE);
  } catch (error) {
    return codeOf(error) === "EEXIST" ? { kind: "exists" } : { kind: "create-failed", code: codeOf(error) };
  }
  let identity: Identity | undefined;
  let closed = false;
  try {
    identity = await handle.stat();
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
      if (bytesWritten <= 0) throw Object.assign(new Error("short write"), { code: "EIO" });
      offset += bytesWritten;
    }
    await handle.sync();
    closed = true;
    await handle.close();
    return { kind: "ok", identity };
  } catch (error) {
    if (!closed) await handle.close().catch(() => {});
    return { kind: "write-failed", code: codeOf(error), cleanup: await removeOwn(path, identity, fs) };
  }
}

/** Deletes `path` only when the entry there is still the file this run created. */
async function removeOwn(path: string, identity: Identity | undefined, fs: InitFs): Promise<Cleanup> {
  if (identity === undefined) return "unchecked";
  try {
    let now: EntryStat;
    try {
      now = await fs.lstat(path);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return "gone";
      throw error;
    }
    if (!sameFile(now, identity)) return "replaced";
    await fs.unlink(path);
    return "removed";
  } catch {
    return "unchecked";
  }
}

/** `removeOwn` for a signal handler, which cannot wait: the temporary file only, only while it is the file this run created. */
function removeOwnSync(path: string, identity: Identity): void {
  try {
    if (sameFile(lstatSync(path), identity)) unlinkSync(path);
  } catch {
    // Nothing more can be done while the process ends.
  }
}
