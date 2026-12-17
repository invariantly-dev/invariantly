import { createHash } from "node:crypto";
import { constants, access as realAccess, lstat as realLstat, open as realOpen, readdir as realReaddir, readFile, stat, unlink as realUnlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Document, isScalar, parse, Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { MAX_PRINTED, printable } from "./analyze.js";
import type { ProposedLink } from "./candidates.js";
import { checkRegistryText, linkFile, type TestScan } from "./check.js";
import { isCi, type Probe } from "./doctor.js";
import { GitError, openRepo } from "./git.js";
import { cleanValue, DRAFT_FLAGS, DRAFT_MODE, REGISTRY_NAME, type DraftHandle } from "./propose.js";
import { describeFailure, exitCodeFor, runAgents, type RunnerDeps, type Spawner } from "./runner.js";
import { bindDraft, loadScopePrompt, resolveScope, SCOPE_MESSAGES, withScopePrompt, type Scope } from "./scope.js";
import { validateText, type Problem } from "./validate.js";

// `invariantly link [dir] [--json]` (issue #108; .ai/specs/2026-12-12-link-tests-to-rules.md, phase 2).
// Asks the user's agent CLI, read-only, to propose registry links (`<file>::<name>`) for the rules
// that have no active test, verifies every proposed link against invariantly's own `check` scan,
// and writes the surviving links with their reasons to `<root>/invariants.links.proposed.yaml`, a
// draft the owner reviews and copies by hand. Not exported from the package.
// Promises: INV-21 (creates no file but the draft, exclusively and only from verified links; changes
// and deletes nothing else; never opens a path named in the agent's output), INV-22 (exit codes and
// output), INV-12 (no agent, no notice and no file in CI), INV-11, INV-13 and INV-15 (through the
// runner and its own messages).
// File-system use: `stat` of [dir], `openRepo` (read-only), `readdir` of the root, `lstat` of the
// draft path and of invariants.yaml, `access` of the root, one read of invariants.yaml, the `check`
// scan of the test files under the root (read-only, before the agent starts), a read of the
// package's own prompt file, and, after the agent ran, one exclusive create of the draft. Nothing
// else: a path the agent names is only compared, as a string, with identifiers the scan built.
// With `--scope <dir>` (.ai/specs/2026-12-17-directory-scope.md) a strict subdirectory takes the place of
// the work-tree root in all of the above (INV-34; scope.ts), and the draft carries `draftScope`, so
// `apply` refuses it for any other registry. Without it nothing changes.

export const LINK_DRAFT_NAME = "invariants.links.proposed.yaml";
export const LINK_PROMPT_NAME = "link-v1";
export const DEFAULT_LINK_PROMPT_URL = new URL("./prompts/link-v1.md", import.meta.url);
/** Longest reason a kept link may have after cleaning, in characters; a longer one drops the link. */
export const MAX_REASON = 300;
/** Longest agent string quoted in a warning. */
const MAX_IN_WARNING = 200;

export type { Probe, Spawner };

export interface LinkDeps {
  /** Runner seams, passed straight to `runAgents`; give all three or none. `env` also decides CI. */
  env?: Record<string, string | undefined>;
  probe?: Probe;
  spawner?: Spawner;
  /** Never follows a symlink. Used for the draft path, invariants.yaml and the cleanup check. */
  lstat?: (path: string) => Promise<{ isSymbolicLink(): boolean; dev: number | bigint; ino: number | bigint }>;
  readdir?: (path: string) => Promise<string[]>;
  access?: (path: string, mode: number) => Promise<void>;
  open?: (path: string, flags: number, mode: number) => Promise<DraftHandle>;
  unlink?: (path: string) => Promise<void>;
  /** Receives each stderr line as it happens, so the notice appears before the long run. */
  stderr?: (line: string) => void;
  /** Unit seam: where the prompt is read from. The command uses `dist/prompts/link-v1.md`. */
  promptUrl?: URL;
  /** Unit seam only; the command has no timeout flag and uses the runner's default. */
  timeoutMs?: number;
  /** Unit seam only, to force step 12 to fail; the command uses `checkLinkDraft` below. */
  checkDraft?: typeof checkLinkDraft;
}

export interface LinkResult {
  exitCode: 0 | 1 | 2;
  /** Lines for stdout; empty on every failure. */
  stdout: string[];
}

/** A link that survived verification: `test` is invariantly's own identifier, `reason` the cleaned agent text. */
export interface KeptLink {
  id: string;
  test: string;
  reason: string;
}

export interface LinkDraftData {
  links: Array<{ id: string; tests: Array<{ test: string; reason: string }> }>;
  no_test_found: string[];
}

/** The `--json` document of `link`. */
export interface LinkJsonReport {
  schemaVersion: 1;
  /** `null` only when no rule was a target and no agent was started. */
  promptVersion: string | null;
  targets: string[];
  links: KeptLink[];
  noTestFound: string[];
  skipped: Array<{ id: string; why: "covered" }>;
  warnings: string[];
}

const path = (p: string) => printable(p, MAX_PRINTED);
const quoted = (text: string) => printable(text, MAX_IN_WARNING).replace(/"/g, "'");

/** Every message `link` writes itself; agent text reaches them only through `printable()`. */
export const MESSAGES = {
  notFound: (dir: string) => [`✖ link: ${path(dir)} does not exist`],
  notDirectory: (dir: string) => [`✖ link: ${path(dir)} is not a directory`],
  unreadable: (dir: string, code: string) => [`✖ link: cannot read ${path(dir)} (${printable(code, 40)})`],
  gitError: (message: string) => [`✖ link: ${printable(message, MAX_PRINTED)}`],
  nothingToAnalyse: (root: string) => [`✖ link: nothing to analyse in ${path(root)}: it holds only .git`],
  draftExists: (draft: string) => [`✖ link: ${path(draft)} already exists; review it, then move or delete it before running link again`],
  draftUnchecked: (draft: string, code: string) => [`✖ link: cannot check whether ${path(draft)} exists (${printable(code, 40)}); nothing was written`],
  notWritable: (root: string) => [`✖ link: ${path(root)} is not writable; nothing was written`],
  registryMissing: (scope?: Scope) => [scope === undefined
    ? "✖ link: no invariants.yaml: run invariantly propose and approve a registry first"
    : `✖ link: no invariants.yaml in ${scope.name}: run ${scope.command("init")}, or ${scope.command("propose")} and then ${scope.command("apply")}, first`],
  registryUnreadable: (file: string, code: string) => [`✖ link: cannot read ${path(file)} (${printable(code, 40)}); nothing was written`],
  registryInvalid: (file: string, count: number, scope?: Scope) => [
    `✖ link: ${path(file)} is not a valid registry (${count} problem(s)); nothing was written`,
    `  Run \`invariantly validate ${scope === undefined ? path(file) : scope.argument(file)}\` to see the problems, fix them, then run link again.`,
  ],
  scanFailed: (code: string) => [`✖ link: cannot read the test files (${printable(code, 40)}); nothing was written`],
  nothingToLink: () => ["nothing to link: every rule already has an active test"],
  brokenInstall: (file: string) => [`✖ link: cannot read the prompt file ${path(file)}; the installation is broken`, "  Reinstall @invariantly/cli."],
  notice: (root: string) => [
    `ℹ link: running the \`claude\` CLI you installed and signed in to, read-only, on ${path(root)}`,
    "  It reads files in this repository and sends their content to the model provider through that CLI.",
    "  You are responsible for staying within your own agreement with the provider.",
    `  One agent, no retries, stopped after 15 min. Afterwards only ${LINK_DRAFT_NAME} is created.`,
  ],
  draftInvalid: (problems: readonly Problem[]) => [
    "✖ link: the draft did not pass its check; nothing was written",
    ...problems.map((p) => `  ${p.path || "(file)"}  ${printable(p.message, MAX_PRINTED)}`),
  ],
  draftAppeared: (draft: string) => [`✖ link: ${path(draft)} appeared while the agent ran; nothing was written`],
  createFailed: (draft: string, code: string) => [`✖ link: cannot create ${path(draft)} (${printable(code, 40)}); nothing was written`],
  writeFailed: (draft: string, code: string, cleanup: "removed" | "gone" | "replaced" | "unchecked") => [
    `✖ link: writing ${path(draft)} failed (${printable(code, 40)})`,
    cleanup === "removed"
      ? "  The partly written file was removed. Nothing else in the repository was changed."
      : cleanup === "gone"
        ? "  The partly written file is no longer there. Nothing else in the repository was changed."
        : cleanup === "replaced"
          ? "  Another file now has that name; it was left alone. Nothing else in the repository was changed."
          : "  The partly written file could not be checked, so it was not removed: delete it yourself. Nothing else in the repository was changed.",
  ],
  written: (draft: string) => [`✔ link: draft written to ${path(draft)}`],
  noneKept: () => ["ℹ link: no proposed link passed verification; no file was written"],
  /** Step 11 warnings, in this order of checks; the first failing check drops the link. */
  unknownRule: (n: number, id: string) => `link-unknown-rule: link ${n}: "${quoted(id)}" is not a rule in invariants.yaml; dropped`,
  notTarget: (n: number, id: string) => `link-not-target: link ${n}: ${id} already has an active test; dropped`,
  linkNotFound: (n: number, test: string, why: "invalid" | "suite" | "absent") =>
    `link-not-found: link ${n}: "${quoted(test)}" ${
      why === "invalid" ? "is not a valid test identifier" : why === "suite" ? "names a suite, not a test" : "names no test invariantly found"
    }; dropped`,
  inactive: (n: number, test: string, why: "inactive" | "outside" | "fault") =>
    `link-inactive: link ${n}: "${quoted(test)}" ${
      why === "inactive"
        ? "is skipped, todo, expected to fail, or deselected by the project's default test configuration"
        : why === "outside"
          ? "is in a file outside the test set (not a test file, or excluded by discovery or the pytest configuration)"
          : "is in a file that supplies no coverage (lexical fault)"
    }; dropped`,
  ambiguous: (n: number, test: string, count: number) => `link-ambiguous: link ${n}: "${quoted(test)}" matches ${count} tests; dropped`,
  reasonMissing: (n: number) => `reason-missing: link ${n}: the reason is empty after removing control characters; dropped`,
  reasonTooLong: (n: number) => `reason-too-long: link ${n}: the reason is longer than ${MAX_REASON} characters; dropped`,
  repeated: (n: number, m: number) => `link-repeated: link ${n}: same rule and test as link ${m}; dropped`,
  /** The fixed header of the draft, without the `#` that YAML adds. */
  draftHeader: (promptVersion: string, scope?: Scope) => [
    `Draft test links written by \`invariantly link\`, prompt ${printable(promptVersion, 200)}.`,
    "This is not a registry. invariantly checked that each test exists and is active; it did not check",
    "that the test fails when the rule is broken. Keep a link only if you agree with its reason.",
    ...(scope !== undefined ? [`Written for the directory ${scope.name}; test paths are relative to it.`, SCOPE_MESSAGES.applyAfterReview(scope)] : [
    "For each link you accept, copy only the value of `test`, as a string, into that rule's `tests:` list",
    "in invariants.yaml; `reason` stays here in the draft for review. For example, in invariants.yaml:",
    "  tests:",
    '    - "tests/orders.test.ts::orders > rejects a negative amount"',
    "Then run `invariantly check`.",
    ]),
  ],
  noTestFound: (ids: readonly string[]) => `No test found for: ${ids.length === 0 ? "none" : ids.join(", ")}`,
};

/** Plain scalars YAML 1.1 resolves to a boolean, null or number; the same set `propose` quotes. */
const YAML_1_1_AMBIGUOUS = /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~|[-+]?(?:\.[0-9_]+|[0-9][0-9_]*(?:[.:][0-9_]*)*)(?:[eE][-+]?[0-9]+)?|0x[0-9a-fA-F_]+|0b[01_]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/** The schema's own pattern for a `tests` entry, so a proposal is held to exactly what the registry accepts. */
function identifierPattern(schema: object): RegExp | undefined {
  const pattern = (schema as { $defs?: { rule?: { properties?: { tests?: { items?: { pattern?: unknown } } } } } }).$defs?.rule?.properties?.tests?.items?.pattern;
  return typeof pattern === "string" ? new RegExp(pattern, "u") : undefined;
}

export interface VerifyInput {
  /** Every rule id in the registry. */
  ids: readonly string[];
  /** The target rule ids. */
  targets: readonly string[];
  scan: TestScan;
  schema: object;
}

export interface VerifyResult {
  kept: KeptLink[];
  warnings: string[];
}

/**
 * Step 11: checks each proposed link against the registry and invariantly's own scan, in the agent's
 * order. A link is looked up only in the index the scan built; no path it names is ever opened.
 */
export function verifyLinks(proposed: readonly ProposedLink[], input: VerifyInput): VerifyResult {
  const ids = new Set(input.ids);
  const targets = new Set(input.targets);
  const pattern = identifierPattern(input.schema);
  const kept: KeptLink[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  proposed.forEach((link, i) => {
    const n = i + 1;
    if (!ids.has(link.id)) return void warnings.push(MESSAGES.unknownRule(n, link.id));
    if (!targets.has(link.id)) return void warnings.push(MESSAGES.notTarget(n, link.id));
    const written = link.test.normalize("NFC");
    if (pattern === undefined || !pattern.test(written)) return void warnings.push(MESSAGES.linkNotFound(n, link.test, "invalid"));
    const resolution = input.scan.index.resolve(written);
    if (resolution.kind === "none" || resolution.kind === "suite") {
      const rel = linkFile(written);
      if (input.scan.faulted.has(rel)) return void warnings.push(MESSAGES.inactive(n, link.test, "fault"));
      if (!input.scan.inTestSet(rel)) return void warnings.push(MESSAGES.inactive(n, link.test, "outside"));
      return void warnings.push(MESSAGES.linkNotFound(n, link.test, resolution.kind === "suite" ? "suite" : "absent"));
    }
    if (resolution.kind === "resolved" && !resolution.test.active) return void warnings.push(MESSAGES.inactive(n, link.test, "inactive"));
    if (resolution.kind === "ambiguous") return void warnings.push(MESSAGES.ambiguous(n, link.test, resolution.count));
    const test = resolution.test.ref;
    const reason = cleanValue(link.reason);
    if (reason === "") return void warnings.push(MESSAGES.reasonMissing(n));
    if (Array.from(reason).length > MAX_REASON) return void warnings.push(MESSAGES.reasonTooLong(n));
    const key = `${link.id}\0${test.normalize("NFC")}`;
    const earlier = seen.get(key);
    if (earlier !== undefined) return void warnings.push(MESSAGES.repeated(n, earlier));
    seen.set(key, n);
    kept.push({ id: link.id, test, reason });
  });
  return { kept, warnings };
}

/** The kept links in draft order: target rules in registry order, then the agent's order within a rule. */
export function draftOrder(kept: readonly KeptLink[], targets: readonly string[]): KeptLink[] {
  return targets.flatMap((id) => kept.filter((l) => l.id === id));
}

/** Builds the draft data and text through the `yaml` Document API; agent text becomes scalar values only. */
export function buildLinkDraft(kept: readonly KeptLink[], targets: readonly string[], promptVersion: string, scope?: Scope): { text: string; data: LinkDraftData } {
  const ordered = draftOrder(kept, targets);
  const linked = targets.filter((id) => ordered.some((l) => l.id === id));
  const data: LinkDraftData = {
    links: linked.map((id) => ({ id, tests: ordered.filter((l) => l.id === id).map((l) => ({ test: l.test, reason: l.reason })) })),
    no_test_found: targets.filter((id) => !linked.includes(id)),
  };
  const doc = new Document(data);
  const quoteAmbiguous = (map: YAMLMap) => {
    for (const pair of map.items) {
      if (isScalar(pair.value) && typeof pair.value.value === "string" && YAML_1_1_AMBIGUOUS.test(pair.value.value)) pair.value.type = Scalar.QUOTE_DOUBLE;
    }
  };
  for (const rule of (doc.get("links") as YAMLSeq).items as YAMLMap[]) {
    for (const entry of (rule.get("tests") as YAMLSeq).items as YAMLMap[]) quoteAmbiguous(entry);
  }
  (doc.get("no_test_found") as YAMLSeq).flow = true;
  (doc.contents as YAMLMap).commentBefore = MESSAGES.draftHeader(promptVersion, scope).map((line) => ` ${line}`).join("\n");
  return { text: doc.toString({ lineWidth: 0 }), data };
}

/**
 * Step 12: the draft text parses to exactly `data`; every link is one of the verified links, under a
 * target rule, with a non-empty reason of at most MAX_REASON characters, and not repeated; and
 * `no_test_found` is exactly the targets without a link, in registry order.
 */
export function checkLinkDraft(text: string, data: LinkDraftData, kept: readonly KeptLink[], targets: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isDeepStrictEqual(parsed, data)) problems.push({ path: "", message: "the text does not parse to the draft it was built from" });
  const verified = new Set(kept.map((l) => `${l.id}\0${l.test}`));
  const seen = new Set<string>();
  const linked: string[] = [];
  data.links.forEach((rule, i) => {
    if (!targets.includes(rule.id)) problems.push({ path: `/links/${i}/id`, message: `${rule.id} is not a target rule` });
    if (linked.includes(rule.id)) problems.push({ path: `/links/${i}/id`, message: `${rule.id} appears twice` });
    linked.push(rule.id);
    if (rule.tests.length === 0) problems.push({ path: `/links/${i}/tests`, message: "holds no link" });
    rule.tests.forEach((entry, j) => {
      const key = `${rule.id}\0${entry.test}`;
      if (!verified.has(key)) problems.push({ path: `/links/${i}/tests/${j}/test`, message: "is not a verified link" });
      if (seen.has(key)) problems.push({ path: `/links/${i}/tests/${j}/test`, message: "is repeated" });
      seen.add(key);
      const length = Array.from(entry.reason).length;
      if (length === 0 || length > MAX_REASON || entry.reason !== cleanValue(entry.reason)) {
        problems.push({ path: `/links/${i}/tests/${j}/reason`, message: `must be one cleaned line of 1 to ${MAX_REASON} characters` });
      }
    });
  });
  const expected = targets.filter((id) => !linked.includes(id));
  if (!isDeepStrictEqual(data.no_test_found, expected)) problems.push({ path: "/no_test_found", message: "is not the target rules without a link" });
  return problems;
}

/** The prompt's fixed text and `link-v1+<first 12 hex digits of its SHA-256>`. */
export async function loadLinkPrompt(url: URL = DEFAULT_LINK_PROMPT_URL): Promise<{ text: string; version: string }> {
  const bytes = await readFile(url);
  return { text: bytes.toString("utf8"), version: `${LINK_PROMPT_NAME}+${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}` };
}

/** The line invariantly appends to the fixed prompt; ids are schema-checked (`^INV-[0-9]{2,}$`), so no repository free text enters it. */
export function targetLine(targets: readonly string[]): string {
  return `Target rules: ${targets.join(", ")}\n`;
}

function humanReport(draft: string | undefined, promptVersion: string, ordered: readonly KeptLink[], noTestFound: readonly string[], scope?: Scope): string[] {
  const out: string[] = [];
  if (draft !== undefined) {
    const rules = new Set(ordered.map((l) => l.id)).size;
    out.push(`Draft test links written to ${path(draft)}: ${ordered.length} link(s) for ${rules} rule(s), prompt ${printable(promptVersion, 200)}`);
    let previous = "";
    for (const l of ordered) {
      if (l.id !== previous) {
        out.push(`  ${l.id}`);
        previous = l.id;
      }
      out.push(`    ${printable(l.test, MAX_PRINTED)}`, `      ${printable(l.reason, MAX_PRINTED)}`);
    }
    out.push(
      "",
      "This is a draft to review, not a registry:",
      "  - invariantly checked that each test exists and is active, not that it fails when the rule is broken.",
      ...(scope !== undefined ? ["  - Keep a link only if you agree with its reason.", `  - ${SCOPE_MESSAGES.applyAfterReview(scope)}. Nothing else in the repository was changed.`] : [
      "  - Keep a link only if you agree with its reason. For each link you accept, copy only the value of `test`, as a string, into the rule's `tests:` list in invariants.yaml; `reason` stays in the draft for review.",
      "  - Then run `invariantly check` and delete the draft. Nothing else in the repository was changed.",
      ]),
    );
  } else {
    out.push(`No proposed link passed verification, prompt ${printable(promptVersion, 200)}; no file was written.`);
  }
  out.push(MESSAGES.noTestFound(noTestFound));
  return out;
}

function runnerDeps(deps: LinkDeps): RunnerDeps | undefined {
  const given = [deps.env, deps.probe, deps.spawner].filter((seam) => seam !== undefined).length;
  if (given === 0) return undefined;
  if (given !== 3) throw new Error("link: env, probe and spawner must be given together");
  return { env: deps.env!, probe: deps.probe!, spawner: deps.spawner! };
}

const codeOf = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
};
const urlPath = (url: URL) => (url.protocol === "file:" ? decodeURIComponent(url.pathname) : String(url));

/** The whole command. Writes stderr through `deps.stderr`; returns stdout and the exit code. */
export async function link(dir: string, options: { json: boolean; schema: object; scope?: string }, deps: LinkDeps = {}): Promise<LinkResult> {
  const say = (lines: string[]) => {
    for (const line of lines) (deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`)))(line);
  };
  const fail = (exitCode: 1 | 2, lines: string[]): LinkResult => {
    say(lines);
    return { exitCode, stdout: [] };
  };
  const seams = runnerDeps(deps);
  const env = seams?.env ?? process.env;
  let lstat = deps.lstat ?? ((p: string) => realLstat(p));

  // 2. CI first: nothing is stat'ed, read or started, and no notice is printed (INV-12).
  if (isCi(env.CI)) return fail(2, describeFailure({ kind: "ci", ci: env.CI }));

  // 3. The directory, then the work-tree root that contains it.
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
      if (!resolved.ok) return fail(2, SCOPE_MESSAGES.invalid("link", options.scope, resolved.reason));
      scope = resolved.scope;
      if (scope !== undefined) root = scope.dir;
    }
  } catch (error) {
    if (error instanceof GitError) return fail(2, MESSAGES.gitError(error.message));
    return fail(2, MESSAGES.unreadable(target, codeOf(error)));
  }
  try {
    const entries = await (deps.readdir ?? ((p: string) => realReaddir(p)))(root);
    if (scope !== undefined && entries.length === 0) return fail(2, SCOPE_MESSAGES.empty("link", scope.name));
    if (entries.every((name) => name === ".git")) return fail(2, MESSAGES.nothingToAnalyse(root));
  } catch (error) {
    return fail(2, MESSAGES.unreadable(root, codeOf(error)));
  }

  if (scope !== undefined) {
    // From here on every call that could read, write or clean up in the selected directory first checks that it is still there.
    deps = {
      ...deps,
      ...scope.guard({
        lstat,
        access: deps.access ?? ((p: string, mode: number) => realAccess(p, mode)),
        open: deps.open ?? ((p: string, flags: number, mode: number): Promise<DraftHandle> => realOpen(p, flags, mode)),
        unlink: deps.unlink ?? ((p: string) => realUnlink(p)),
      }),
    };
    lstat = deps.lstat!;
  }

  // 4. Nothing may exist at the draft path; the entry is never opened or followed (Q6).
  const draft = join(root, LINK_DRAFT_NAME);
  try {
    await lstat(draft);
    return fail(2, [...MESSAGES.draftExists(draft), ...(scope === undefined ? [] : [`  ${SCOPE_MESSAGES.applyAfterReview(scope)}`])]);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.draftUnchecked(draft, codeOf(error)));
  }

  // 5. The root must be writable before any provider usage is spent (advisory; step 13 handles every write error).
  try {
    await (deps.access ?? ((p: string, mode: number) => realAccess(p, mode)))(root, constants.W_OK);
  } catch {
    return fail(2, MESSAGES.notWritable(root));
  }

  // 6. The registry must exist and be valid; it is read once, and the same text is scanned in step 7.
  const registryFile = join(root, REGISTRY_NAME);
  try {
    await lstat(registryFile);
  } catch (error) {
    return fail(2, codeOf(error) === "ENOENT" ? MESSAGES.registryMissing(scope) : MESSAGES.registryUnreadable(registryFile, codeOf(error)));
  }
  let text: string;
  try {
    // In a selected directory a link to another registry is refused, never read.
    text = scope === undefined ? await readFile(registryFile, "utf8") : (await scope.readRegular(registryFile)).toString("utf8");
  } catch (error) {
    return fail(2, MESSAGES.registryUnreadable(registryFile, codeOf(error)));
  }
  const validated = validateText(text, options.schema, REGISTRY_NAME);
  if (!validated.ok) return fail(2, MESSAGES.registryInvalid(registryFile, validated.problems.length, scope));

  // 7. Coverage from `check`'s own scan (read-only, no network): every rule without an active test is a target.
  let checked: Awaited<ReturnType<typeof checkRegistryText>>;
  try {
    checked = await checkRegistryText(text, registryFile, options.schema);
  } catch (error) {
    return fail(2, MESSAGES.scanFailed(codeOf(error)));
  }
  const scan = checked.scan!;
  const ids = (parse(text) as { rules: Array<{ id: string }> }).rules.map((r) => r.id);
  const uncovered = new Set(checked.result.untested.map((u) => u.id));
  const targets = ids.filter((id) => uncovered.has(id));
  const skipped = ids.filter((id) => !uncovered.has(id)).map((id) => ({ id, why: "covered" as const }));
  const report = (promptVersion: string | null, kept: KeptLink[], noTestFound: string[], warnings: string[]): LinkJsonReport => ({
    schemaVersion: 1,
    promptVersion,
    targets: [...targets],
    links: kept.map((l) => ({ id: l.id, test: l.test, reason: l.reason })),
    noTestFound,
    skipped,
    warnings,
  });
  if (targets.length === 0) {
    return { exitCode: 0, stdout: options.json ? [JSON.stringify(report(null, [], [], []), null, 2)] : MESSAGES.nothingToLink() };
  }

  // 8. The prompt: the fixed bytes, then the target line (data, not hashed).
  const promptUrl = deps.promptUrl ?? DEFAULT_LINK_PROMPT_URL;
  let fixed: { text: string; version: string };
  try {
    fixed = await loadLinkPrompt(promptUrl);
  } catch {
    return fail(2, MESSAGES.brokenInstall(urlPath(promptUrl)));
  }
  if (scope !== undefined) {
    try {
      fixed = withScopePrompt(fixed, await loadScopePrompt());
    } catch {
      return fail(2, SCOPE_MESSAGES.brokenInstall("link"));
    }
  }
  const prompt = `${fixed.text}${targetLine(targets)}`;

  // 9–10. The notice, then one link job with the runner's defaults.
  say(MESSAGES.notice(root));
  if (scope !== undefined) {
    say([SCOPE_MESSAGES.selected(scope.name), ...SCOPE_MESSAGES.bestEffort()]);
    if (!scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("link", scope.name));
  }
  const runOptions = deps.timeoutMs === undefined ? { cwd: root } : { cwd: root, timeoutMs: deps.timeoutMs };
  const job = { prompt, output: "links" as const };
  const result = seams === undefined ? await runAgents([job], runOptions) : await runAgents([job], runOptions, seams);
  if (!result.ok) return fail(exitCodeFor(result.failure) as 1 | 2, describeFailure(result.failure));

  // 11. Verify every proposed link against the scan of step 7 (the tool, not the agent).
  const verified = verifyLinks(result.links, { ids, targets, scan, schema: options.schema });
  const ordered = draftOrder(verified.kept, targets);
  const noTestFound = targets.filter((id) => !ordered.some((l) => l.id === id));

  // Q6: a valid output that leaves no link writes no file and exits 0.
  if (ordered.length === 0) {
    if (options.json) {
      say(MESSAGES.noneKept());
      return { exitCode: 0, stdout: [JSON.stringify(report(fixed.version, [], noTestFound, verified.warnings), null, 2)] };
    }
    say(verified.warnings.map((w) => `⚠ ${w}`));
    return { exitCode: 0, stdout: humanReport(undefined, fixed.version, [], noTestFound) };
  }

  // 12. Build and check in memory, before any write.
  const built = buildLinkDraft(ordered, targets, fixed.version, scope);
  const problems = (deps.checkDraft ?? checkLinkDraft)(built.text, built.data, verified.kept, targets);
  if (problems.length > 0) return fail(1, MESSAGES.draftInvalid(problems));
  // The binding is added to the checked draft; `apply` removes it in memory.
  const draftText = scope === undefined ? built.text : bindDraft(built.text, scope.name);
  if (draftText === undefined) return fail(1, MESSAGES.draftInvalid([{ path: "/draftScope", message: "the directory could not be recorded in the draft" }]));

  // 13. One exclusive create, one write of the whole buffer, fsync, close.
  const written = await writeDraft(draft, draftText, deps, lstat);
  if (written !== undefined) return fail(2, written);

  // 14. Report.
  if (options.json) {
    say(MESSAGES.written(draft));
    return { exitCode: 0, stdout: [JSON.stringify(report(fixed.version, ordered, noTestFound, verified.warnings), null, 2)] };
  }
  say(verified.warnings.map((w) => `⚠ ${w}`));
  return { exitCode: 0, stdout: humanReport(draft, fixed.version, ordered, noTestFound, scope) };
}

/** As `propose`'s Q10. Returns the failure lines, or undefined when the draft was written completely. */
async function writeDraft(draft: string, text: string, deps: LinkDeps, lstat: NonNullable<LinkDeps["lstat"]>): Promise<string[] | undefined> {
  const open = deps.open ?? ((p: string, flags: number, mode: number) => realOpen(p, flags, mode));
  let handle: DraftHandle;
  try {
    handle = await open(draft, DRAFT_FLAGS, DRAFT_MODE);
  } catch (error) {
    return codeOf(error) === "EEXIST" ? MESSAGES.draftAppeared(draft) : MESSAGES.createFailed(draft, codeOf(error));
  }
  let identity: { dev: number | bigint; ino: number | bigint } | undefined;
  let closed = false;
  try {
    identity = await handle.stat();
    const buffer = Buffer.from(text, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
      if (bytesWritten <= 0) throw Object.assign(new Error("short write"), { code: "EIO" });
      offset += bytesWritten;
    }
    await handle.sync();
    closed = true;
    await handle.close();
    return undefined;
  } catch (error) {
    if (!closed) await handle.close().catch(() => {});
    return MESSAGES.writeFailed(draft, codeOf(error), await removeOwn(draft, identity, deps, lstat));
  }
}

/** Deletes the draft only when the entry at its path is still the file this run created. */
async function removeOwn(
  draft: string,
  identity: { dev: number | bigint; ino: number | bigint } | undefined,
  deps: LinkDeps,
  lstat: NonNullable<LinkDeps["lstat"]>,
): Promise<"removed" | "gone" | "replaced" | "unchecked"> {
  if (identity === undefined) return "unchecked";
  try {
    let now: Awaited<ReturnType<typeof lstat>>;
    try {
      now = await lstat(draft);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return "gone";
      throw error;
    }
    if (BigInt(now.dev) !== BigInt(identity.dev) || BigInt(now.ino) !== BigInt(identity.ino)) return "replaced";
    await (deps.unlink ?? ((p: string) => realUnlink(p)))(draft);
    return "removed";
  } catch {
    return "unchecked";
  }
}
