import { createHash } from "node:crypto";
import { constants, access as realAccess, lstat as realLstat, open as realOpen, readdir as realReaddir, readFile, stat, unlink as realUnlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Document, isScalar, parse, Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { MESSAGES as ANALYZE_MESSAGES, checkSources, DEFAULT_PROMPT_URL, loadPrompt, MAX_PRINTED, printable } from "./analyze.js";
import { toJsonReport, type Candidate } from "./candidates.js";
import { isCi, type Probe } from "./doctor.js";
import { GitError, openRepo } from "./git.js";
import { describeFailure, exitCodeFor, runAgents, type RunnerDeps, type Spawner } from "./runner.js";
import { bindDraft, loadScopePrompt, resolveScope, SCOPE_MESSAGES, withScopePrompt, type Scope } from "./scope.js";
import { validateText, type Problem } from "./validate.js";

// `invariantly propose [dir] [--json]` (issue #70, E03-S03; .ai/specs/2026-12-11-propose.md).
// The same one-job analysis as `analyze`, then a draft registry for the owner to complete and
// approve, written to `<root>/invariants.proposed.yaml`. Not exported from the package.
// Promises: INV-19 (creates no file but the draft, exclusively and only from a draft that passed
// validation; changes and deletes nothing else; never opens a path named in the agent's output),
// INV-20 (exit codes and output), INV-12 (no agent, no notice and no file in CI), INV-11 and
// INV-15 (through the runner and its own messages).
// File-system use: `stat` of [dir], `openRepo` (read-only), `readdir` of the root, `lstat` of the
// draft path and of invariants.yaml, `access` of the root, one read of invariants.yaml, reads of the
// package's own prompt files, `lstat` of the segments of in-repository sources, and, after the
// agent ran and the draft passed validation, one exclusive create of the draft. Nothing else.
// With `--scope <dir>` (.ai/specs/2026-12-17-directory-scope.md) a strict subdirectory takes the place of
// the work-tree root in all of the above (INV-34; scope.ts), and the draft carries `draftScope`, so
// `apply` refuses it for any other registry. Without it nothing changes.

export const DRAFT_NAME = "invariants.proposed.yaml";
export const REGISTRY_NAME = "invariants.yaml";
export const ADDENDUM_NAME = "skip-registry-v1";
export const DEFAULT_ADDENDUM_URL = new URL("./prompts/skip-registry-v1.md", import.meta.url);
/** Longest value (statement, source, rationale) a candidate may have after cleaning; a longer one drops the candidate. Values are never cut. */
export const MAX_VALUE = 2_000;
/** Longest agent string kept in a comment of the draft (lens, evidence). */
export const MAX_COMMENT = 200;
/** The only flags the draft is ever opened with. */
export const DRAFT_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
export const DRAFT_MODE = 0o644;

export type { Probe, Spawner };

export interface DraftHandle {
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
  sync(): Promise<void>;
  stat(): Promise<{ dev: number | bigint; ino: number | bigint }>;
  close(): Promise<void>;
}

export interface ProposeDeps {
  /** Runner seams, passed straight to `runAgents`; give all three or none. `env` also decides CI. */
  env?: Record<string, string | undefined>;
  probe?: Probe;
  spawner?: Spawner;
  /** Never follows a symlink. Used for the draft path, invariants.yaml, sources and the cleanup check. */
  lstat?: (path: string) => Promise<{ isSymbolicLink(): boolean; dev: number | bigint; ino: number | bigint }>;
  readdir?: (path: string) => Promise<string[]>;
  access?: (path: string, mode: number) => Promise<void>;
  open?: (path: string, flags: number, mode: number) => Promise<DraftHandle>;
  unlink?: (path: string) => Promise<void>;
  /** Receives each stderr line as it happens, so the notice appears before the long run. */
  stderr?: (line: string) => void;
  /** Unit seam: where the prompt files are read from. The command uses `dist/prompts/`. */
  promptUrls?: { candidates?: URL; addendum?: URL };
  /** Unit seam only; the command has no timeout flag and uses the runner's default. */
  timeoutMs?: number;
  /** Unit seam only, to force step 11 to fail; the command uses `checkDraft` below. */
  checkDraft?: typeof checkDraft;
}

export interface ProposeResult {
  exitCode: 0 | 1 | 2;
  /** Lines for stdout; empty on every failure. */
  stdout: string[];
}

/** One rule of the draft, in key order. */
export interface DraftRule {
  id: string;
  statement: string;
  source: string;
  rationale: string;
  status: "proposed" | "to-confirm";
}

export interface DraftData {
  version: 0;
  rules: DraftRule[];
}

/** A note about a kept candidate's source, written as a comment line above its rule. */
export type SourceNote = { kind: "missing" } | { kind: "symlink" } | { kind: "unchecked"; code: string };

/** The ids and normalised statements of the registry read in step 6. */
export interface Registry {
  ids: string[];
  /** Normalised statement → the id of the first rule that states it. */
  statements: Map<string, string>;
}

const LENS_NAMES: Record<string, string> = {
  "1": "actors and permissions",
  "2": "lifecycle",
  "3": "records and history",
  "4": "inputs and outputs of automated or AI components",
  "5": "derived results",
  "6": "missing or invalid data",
  "7": "interface contracts",
};
const OTHER_LENS = 8;

const path = (p: string) => printable(p, MAX_PRINTED);

/** Every message `propose` writes itself; agent text reaches them only through `printable()`. */
export const MESSAGES = {
  notFound: (dir: string) => [`✖ propose: ${path(dir)} does not exist`],
  notDirectory: (dir: string) => [`✖ propose: ${path(dir)} is not a directory`],
  unreadable: (dir: string, code: string) => [`✖ propose: cannot read ${path(dir)} (${printable(code, 40)})`],
  gitError: (message: string) => [`✖ propose: ${printable(message, MAX_PRINTED)}`],
  nothingToAnalyse: (root: string) => [`✖ propose: nothing to analyse in ${path(root)}: it holds only .git`],
  draftExists: (draft: string) => [`✖ propose: ${path(draft)} already exists; review it, then move or delete it before running propose again`],
  draftUnchecked: (draft: string, code: string) => [`✖ propose: cannot check whether ${path(draft)} exists (${printable(code, 40)}); nothing was written`],
  notWritable: (root: string) => [`✖ propose: ${path(root)} is not writable; nothing was written`],
  registryUnreadable: (file: string, code: string) => [`✖ propose: cannot read ${path(file)} (${printable(code, 40)}); nothing was written`],
  registryInvalid: (file: string, count: number, scope?: Scope) => [
    `✖ propose: ${path(file)} is not a valid registry (${count} problem(s)); nothing was written`,
    `  Run \`invariantly validate ${scope === undefined ? path(file) : scope.argument(file)}\` to see the problems, fix them, then run propose again.`,
  ],
  brokenInstall: (file: string) => [`✖ propose: cannot read the prompt file ${path(file)}; the installation is broken`, "  Reinstall @invariantly/cli."],
  notice: (root: string) => [
    `ℹ propose: running the \`claude\` CLI you installed and signed in to, read-only, on ${path(root)}`,
    "  It reads files in this repository and sends their content to the model provider through that CLI.",
    "  You are responsible for staying within your own agreement with the provider.",
    `  One agent, no retries, stopped after 15 min. Afterwards only ${DRAFT_NAME} is created.`,
  ],
  noneLeft: () => ["✖ propose: no candidate was left to write (outside the repository, empty, too long, already in invariants.yaml, or repeated); nothing was written"],
  draftInvalid: (problems: readonly Problem[]) => [
    "✖ propose: the draft did not pass validation; nothing was written",
    ...problems.map((p) => `  ${p.path || "(file)"}  ${printable(p.message, MAX_PRINTED)}`),
  ],
  draftAppeared: (draft: string) => [`✖ propose: ${path(draft)} appeared while the agent ran; nothing was written`],
  createFailed: (draft: string, code: string) => [`✖ propose: cannot create ${path(draft)} (${printable(code, 40)}); nothing was written`],
  writeFailed: (draft: string, code: string, cleanup: "removed" | "gone" | "replaced" | "unchecked") => [
    `✖ propose: writing ${path(draft)} failed (${printable(code, 40)})`,
    cleanup === "removed"
      ? "  The partly written file was removed. Nothing else in the repository was changed."
      : cleanup === "gone"
        ? "  The partly written file is no longer there. Nothing else in the repository was changed."
        : cleanup === "replaced"
        ? "  Another file now has that name; it was left alone. Nothing else in the repository was changed."
        : "  The partly written file could not be checked, so it was not removed: delete it yourself. Nothing else in the repository was changed.",
  ],
  written: (draft: string) => [`✔ propose: draft written to ${path(draft)}`],
  valueEmpty: (n: number, field: string) => `value-empty: candidate ${n}: ${field} is empty after removing control characters; dropped`,
  valueTooLong: (n: number, field: string) => `value-too-long: candidate ${n}: ${field} is longer than ${MAX_VALUE} characters; dropped`,
  statementCovered: (n: number, id: string) => `statement-covered: candidate ${n}: same statement as ${printable(id, 40)} in invariants.yaml; dropped`,
  statementRepeated: (n: number, m: number) => `statement-repeated: candidate ${n}: same statement as candidate ${m}; dropped`,
  /** The fixed header of the draft, without the `#` that YAML adds. */
  draftHeader: (promptVersion: string, scope?: Scope) => [
    `Draft registry written by \`invariantly propose\`, prompt ${printable(promptVersion, 200)}.`,
    "This is a draft to complete. The agent misses rules: add the missing ones yourself.",
    ...(scope === undefined
      ? ["Review each rule and set status: approved only for the rules you accept, then move them into invariants.yaml."]
      : [
          `Written for the directory ${scope.name}; source paths are relative to it. Set status: approved only for the rules you accept.`,
          SCOPE_MESSAGES.applyAfterReview(scope),
        ]),
    "No rule is linked to a test yet: `invariantly check` fails until each rule has a test marked with its id.",
    "The ids are provisional: never give a rule an id that a deleted rule had.",
  ],
  report: (input: ReportInput) => humanReport(input),
  /** The comment line above a rule kept with a `source-missing` or `source-unverified` warning, without the `#`. */
  sourceNote: (note: SourceNote) =>
    note.kind === "missing"
      ? "source not found in the repository"
      : note.kind === "symlink"
        ? "source not verified: symbolic link"
        : `source not verified: could not be checked (${commentText(note.code)})`,
};

/** Plain scalars YAML 1.1 resolves to a boolean, null or number (including sexagesimal and `.inf`/`.nan`). */
const YAML_1_1_AMBIGUOUS = /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~|[-+]?(?:\.[0-9_]+|[0-9][0-9_]*(?:[.:][0-9_]*)*)(?:[eE][-+]?[0-9]+)?|0x[0-9a-fA-F_]+|0b[01_]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

const LINE_SEPARATORS = /[\u2028\u2029\uFEFF]/g;
// The same sequences and characters `printable()` in analyze.ts removes or replaces.
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const LINE_BREAK = /\r\n|[\t\r\n]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A value of the draft: the agent's text exactly, except that ANSI CSI and OSC sequences are
 * removed, each line break (CR LF, CR or LF) and tab becomes one space, every other C0 and C1
 * control, the bidirectional controls and U+2028, U+2029 and U+FEFF are removed, and leading and
 * trailing whitespace is trimmed. Runs of spaces inside the text are kept (#104); terminal output
 * goes through `printable()`, which may still collapse them. Never cut: `filterCandidates` drops a
 * candidate with a value longer than `MAX_VALUE`.
 */
export function cleanValue(text: string): string {
  return text.replace(CSI, "").replace(OSC, "").replace(LINE_BREAK, " ").replace(CONTROL, "").replace(BIDI, "").replace(LINE_SEPARATORS, "").trim();
}

/** Agent text in a comment of the draft: `printable()` with a 200-character cap, without U+2028, U+2029 or U+FEFF. */
export function commentText(text: string): string {
  return printable(text, MAX_COMMENT).replace(LINE_SEPARATORS, "");
}

/**
 * Q2: the value written to the draft (`cleanValue`), NFC, one trailing `.` removed. Inner whitespace
 * is not collapsed: `A  B` and `A B` are different statements, as they are different values (#104).
 * Case is kept: it can change a promise's meaning (#98).
 */
export function normaliseStatement(text: string): string {
  const s = cleanValue(text).normalize("NFC");
  return s.endsWith(".") ? s.slice(0, -1) : s;
}

/** Q5: `count` ids after the highest id in the registry, zero-padded to its widest digit run (at least 2). */
export function nextIds(registryIds: readonly string[], count: number): string[] {
  let highest = 0n;
  let width = 2;
  for (const id of registryIds) {
    const digits = /^INV-([0-9]+)$/.exec(id)?.[1];
    if (digits === undefined) continue;
    if (BigInt(digits) > highest) highest = BigInt(digits);
    if (digits.length > width) width = digits.length;
  }
  return Array.from({ length: count }, (_, i) => `INV-${(highest + 1n + BigInt(i)).toString().padStart(width, "0")}`);
}

const lensKey = (lens: string): number => {
  const t = lens.trim();
  return /^[1-7]$/.test(t) ? Number(t) : OTHER_LENS;
};
const groupKey = (c: Candidate) => (c.sourceKind === "documented" ? 0 : 1);

/** Q7: documented before code-only, then lens 1…7, then any other lens; the agent's order within a lens. */
export function orderCandidates<T extends Candidate>(candidates: readonly T[]): T[] {
  return candidates
    .map((c, i) => ({ c, i }))
    .sort((a, b) => groupKey(a.c) - groupKey(b.c) || lensKey(a.c.lens) - lensKey(b.c.lens) || a.i - b.i)
    .map(({ c }) => c);
}

const GROUP_LABEL = ["documented (status: proposed)", "inferred from code (status: to-confirm)"];
const lensLabel = (key: number) => (key === OTHER_LENS ? "lens not given" : `lens ${key}: ${LENS_NAMES[String(key)]}`);

export interface BuiltDraft {
  text: string;
  data: DraftData;
  /** The candidates in draft order; rule i comes from candidate i. */
  rules: Candidate[];
}

/**
 * Orders the candidates, assigns ids and serialises the draft through the `yaml` Document API.
 * `notes` holds the source warnings of kept candidates; each becomes the comment line right above its rule.
 */
export function buildDraft(
  candidates: readonly Candidate[],
  registry: Registry | undefined,
  promptVersion: string,
  notes: ReadonlyMap<Candidate, SourceNote> = new Map(),
  scope?: Scope,
): BuiltDraft {
  const rules = orderCandidates(candidates);
  const ids = nextIds(registry?.ids ?? [], rules.length);
  const data: DraftData = {
    version: 0,
    rules: rules.map((c, i) => ({
      id: ids[i]!,
      statement: cleanValue(c.statement),
      source: cleanValue(c.source),
      rationale: cleanValue(c.rationale),
      status: c.sourceKind === "documented" ? "proposed" : "to-confirm",
    })),
  };
  const doc = new Document(data);
  // A plain value that a YAML 1.1 reader would take for a boolean, null or number is written quoted;
  // the data is unchanged (the step-11 round trip still holds), only the style.
  const seqItems = (doc.get("rules") as YAMLSeq).items as YAMLMap[];
  for (const item of seqItems) {
    for (const pair of item.items) {
      if (isScalar(pair.value) && typeof pair.value.value === "string" && YAML_1_1_AMBIGUOUS.test(pair.value.value)) pair.value.type = Scalar.QUOTE_DOUBLE;
    }
  }
  const top = doc.contents as YAMLMap;
  top.commentBefore = MESSAGES.draftHeader(promptVersion, scope).map((line) => ` ${line}`).join("\n");
  const seq = doc.get("rules") as YAMLSeq;
  const blockSize = new Map<string, number>();
  for (const c of rules) {
    const key = `${groupKey(c)}:${lensKey(c.lens)}`;
    blockSize.set(key, (blockSize.get(key) ?? 0) + 1);
  }
  let previous = "";
  rules.forEach((c, i) => {
    const lines: string[] = [];
    const key = `${groupKey(c)}:${lensKey(c.lens)}`;
    if (key !== previous) {
      lines.push(`── ${GROUP_LABEL[groupKey(c)]} · ${lensLabel(lensKey(c.lens))} · ${blockSize.get(key)} rule(s) ──`);
      previous = key;
    }
    lines.push(`lens: ${commentText(c.lens)}`);
    for (const item of c.evidence) lines.push(`evidence: ${commentText(item)}`);
    const note = notes.get(c);
    if (note !== undefined) lines.push(MESSAGES.sourceNote(note));
    (seq.items[i] as YAMLMap).commentBefore = lines.map((line) => ` ${line}`).join("\n");
  });
  return { text: doc.toString({ lineWidth: 0 }), data, rules };
}

/** Step 11: the draft text is a valid registry, parses to exactly `data`, has unique ids none of which is in the registry, and no two rules with the same normalised statement (`normaliseStatement`: cleaned value, NFC, one trailing `.`; inner whitespace kept). */
export function checkDraft(text: string, data: DraftData, registryIds: readonly string[], schema: object): Problem[] {
  const problems: Problem[] = [];
  const result = validateText(text, schema, DRAFT_NAME);
  problems.push(...result.problems);
  if (result.ok && result.ruleCount !== data.rules.length) {
    problems.push({ path: "/rules", message: `holds ${result.ruleCount} rule(s), expected ${data.rules.length}` });
  }
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isDeepStrictEqual(parsed, data)) problems.push({ path: "", message: "the text does not parse to the draft it was built from" });
  const taken = new Set(registryIds);
  const seen = new Set<string>();
  data.rules.forEach((rule, i) => {
    if (taken.has(rule.id)) problems.push({ path: `/rules/${i}/id`, message: `id ${rule.id} is already in invariants.yaml` });
    if (seen.has(rule.id)) problems.push({ path: `/rules/${i}/id`, message: `id ${rule.id} is used twice in the draft` });
    seen.add(rule.id);
  });
  const statements = new Map<string, number>();
  data.rules.forEach((rule, i) => {
    const key = normaliseStatement(rule.statement);
    const first = statements.get(key);
    if (first !== undefined) problems.push({ path: `/rules/${i}/statement`, message: `same statement as /rules/${first}/statement` });
    else statements.set(key, i);
  });
  return problems;
}

/** The registry: ids and normalised statements of every rule, from text `validateText` accepted. */
export function readRegistry(text: string): Registry {
  const data = parse(text) as { rules?: Array<{ id: string; statement: string }> };
  const ids: string[] = [];
  const statements = new Map<string, string>();
  for (const rule of data.rules ?? []) {
    ids.push(rule.id);
    const key = normaliseStatement(rule.statement);
    if (!statements.has(key)) statements.set(key, rule.id);
  }
  return { ids, statements };
}

/**
 * The source warnings of `checkSources` per kept candidate, recovered by matching the exact warning
 * text analyze.ts writes for that candidate's number and source. `number(c)` is as in `filterCandidates`.
 */
export function sourceNotes(kept: readonly Candidate[], warnings: readonly string[], number: (c: Candidate) => number): Map<Candidate, SourceNote> {
  const notes = new Map<Candidate, SourceNote>();
  const tail = "); kept";
  for (const c of kept) {
    const n = number(c);
    if (warnings.includes(ANALYZE_MESSAGES.sourceMissing(n, c.source))) {
      notes.set(c, { kind: "missing" });
      continue;
    }
    if (warnings.includes(ANALYZE_MESSAGES.sourceSymlink(n, c.source))) {
      notes.set(c, { kind: "symlink" });
      continue;
    }
    const sample = ANALYZE_MESSAGES.sourceUnchecked(n, c.source, "CODE");
    const head = sample.slice(0, sample.lastIndexOf("CODE"));
    const unchecked = warnings.find((w) => w.startsWith(head) && w.endsWith(tail));
    if (unchecked !== undefined) notes.set(c, { kind: "unchecked", code: unchecked.slice(head.length, -tail.length) });
  }
  return notes;
}

export interface FilterResult {
  kept: Candidate[];
  warnings: string[];
  removed: { covered: number; repeated: number; empty: number; tooLong: number };
}

/**
 * Step 10 after the source check: drops candidates with a value that is empty after cleaning, then
 * candidates with a value longer than `MAX_VALUE` after cleaning (values are never cut, #98), then
 * candidates whose statement repeats a registry rule's or an earlier candidate's. `number(c)` is the
 * candidate's 1-based place in the agent's output.
 */
export function filterCandidates(candidates: readonly Candidate[], registry: Registry | undefined, number: (c: Candidate) => number): FilterResult {
  const kept: Candidate[] = [];
  const warnings: string[] = [];
  const removed = { covered: 0, repeated: 0, empty: 0, tooLong: 0 };
  const seen = new Map<string, number>();
  for (const c of candidates) {
    const n = number(c);
    const empty = (["statement", "source", "rationale"] as const).find((field) => cleanValue(c[field]) === "");
    if (empty !== undefined) {
      warnings.push(MESSAGES.valueEmpty(n, empty));
      removed.empty += 1;
      continue;
    }
    const tooLong = (["statement", "source", "rationale"] as const).find((field) => Array.from(cleanValue(c[field])).length > MAX_VALUE);
    if (tooLong !== undefined) {
      warnings.push(MESSAGES.valueTooLong(n, tooLong));
      removed.tooLong += 1;
      continue;
    }
    const key = normaliseStatement(c.statement);
    const covered = registry?.statements.get(key);
    if (covered !== undefined) {
      warnings.push(MESSAGES.statementCovered(n, covered));
      removed.covered += 1;
      continue;
    }
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      warnings.push(MESSAGES.statementRepeated(n, earlier));
      removed.repeated += 1;
      continue;
    }
    seen.set(key, n);
    kept.push(c);
  }
  return { kept, warnings, removed };
}

export interface ReportInput {
  draft: string;
  promptVersion: string;
  data: DraftData;
  rules: readonly Candidate[];
  removed: { covered: number; repeated: number; outside: number; empty: number; tooLong: number };
  hasRegistry: boolean;
  /** Set for a scoped draft: the next step is then `apply` on the same directory. */
  scope?: Scope;
}

function humanReport({ draft, promptVersion, data, rules, removed, hasRegistry, scope }: ReportInput): string[] {
  const ids = data.rules.map((r) => r.id);
  const range = ids.length === 1 ? ids[0]! : `${ids[0]} to ${ids.at(-1)}`;
  const out = [`Draft registry written to ${path(draft)}: ${ids.length} rule(s), ${range}, prompt ${printable(promptVersion, 200)}`];
  const labels = ["documented, status proposed:", "inferred from code, status to-confirm:"];
  for (const group of [0, 1]) {
    const inGroup = rules.filter((c) => groupKey(c) === group);
    const perLens = [1, 2, 3, 4, 5, 6, 7, OTHER_LENS]
      .map((key) => ({ key, count: inGroup.filter((c) => lensKey(c.lens) === key).length }))
      .filter(({ count }) => count > 0)
      .map(({ key, count }) => `${key === OTHER_LENS ? "lens not given" : `lens ${key}`}: ${count}`);
    out.push(`  ${labels[group]!.padEnd(40)}${inGroup.length}${perLens.length > 0 ? ` (${perLens.join(", ")})` : ""}`);
  }
  const gone = [
    [removed.covered, "already in invariants.yaml"],
    [removed.repeated, "repeated"],
    [removed.outside, "outside the repository"],
    [removed.empty, "empty after removing control characters"],
    [removed.tooLong, `longer than ${MAX_VALUE} characters`],
  ] as const;
  const parts = gone.filter(([count]) => count > 0).map(([count, what]) => `${count} ${what}`);
  if (parts.length > 0) out.push(`  removed before writing: ${parts.join(", ")}`);
  out.push(
    "",
    "This is a draft to complete, not a finished registry:",
    "  - The agent misses rules. Add the promises that are missing yourself.",
    "  - Review every rule: edit or delete it, and set status: approved only for the rules you accept.",
    "  - Rules with status to-confirm were inferred from code and may describe a bug.",
  );
  if (hasRegistry) out.push("  - Reworded copies of rules in invariants.yaml are not removed; look for them.");
  out.push(
    `  - No rule is linked to a test yet. \`invariantly check\` fails until every rule has a test marked with its id, e.g. [${ids[0]}].`,
    "  - The ids are provisional. Never give a rule an id that a deleted rule had.",
    scope !== undefined
      ? `  - ${SCOPE_MESSAGES.applyAfterReview(scope)}. Nothing else in the repository was changed.`
      : hasRegistry
        ? "  - Then move the approved rules into invariants.yaml. Nothing else in the repository was changed."
        : "  - Then rename the file to invariants.yaml. Nothing else in the repository was changed.",
  );
  return out;
}

/** The addendum's text and `skip-registry-v1+<first 12 hex digits of its SHA-256>`. */
export async function loadAddendum(url: URL = DEFAULT_ADDENDUM_URL): Promise<{ text: string; version: string }> {
  const bytes = await readFile(url);
  return { text: bytes.toString("utf8"), version: `${ADDENDUM_NAME}+${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}` };
}

function runnerDeps(deps: ProposeDeps): RunnerDeps | undefined {
  const given = [deps.env, deps.probe, deps.spawner].filter((seam) => seam !== undefined).length;
  if (given === 0) return undefined;
  if (given !== 3) throw new Error("propose: env, probe and spawner must be given together");
  return { env: deps.env!, probe: deps.probe!, spawner: deps.spawner! };
}

const codeOf = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
};
const urlPath = (url: URL) => (url.protocol === "file:" ? decodeURIComponent(url.pathname) : String(url));

/** The whole command. Writes stderr through `deps.stderr`; returns stdout and the exit code. */
export async function propose(dir: string, options: { json: boolean; schema: object; scope?: string }, deps: ProposeDeps = {}): Promise<ProposeResult> {
  const say = (lines: string[]) => {
    for (const line of lines) (deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`)))(line);
  };
  const fail = (exitCode: 1 | 2, lines: string[]): ProposeResult => {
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
      if (!resolved.ok) return fail(2, SCOPE_MESSAGES.invalid("propose", options.scope, resolved.reason));
      scope = resolved.scope;
      if (scope !== undefined) root = scope.dir;
    }
  } catch (error) {
    if (error instanceof GitError) return fail(2, MESSAGES.gitError(error.message));
    return fail(2, MESSAGES.unreadable(target, codeOf(error)));
  }
  try {
    const entries = await (deps.readdir ?? ((p: string) => realReaddir(p)))(root);
    if (scope !== undefined && entries.length === 0) return fail(2, SCOPE_MESSAGES.empty("propose", scope.name));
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

  // 4. Nothing may exist at the draft path; the entry is never opened or followed (#70 AC3).
  const draft = join(root, DRAFT_NAME);
  try {
    await lstat(draft);
    return fail(2, [...MESSAGES.draftExists(draft), ...(scope === undefined ? [] : [`  ${SCOPE_MESSAGES.applyAfterReview(scope)}`])]);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.draftUnchecked(draft, codeOf(error)));
  }

  // 5. The root must be writable before any provider usage is spent (advisory; step 12 handles every write error).
  try {
    await (deps.access ?? ((p: string, mode: number) => realAccess(p, mode)))(root, constants.W_OK);
  } catch {
    return fail(2, MESSAGES.notWritable(root));
  }

  // 6. The registry, read once: the same text is validated and parsed.
  const registryFile = join(root, REGISTRY_NAME);
  let registry: Registry | undefined;
  let exists = true;
  try {
    await lstat(registryFile);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.registryUnreadable(registryFile, codeOf(error)));
    exists = false;
  }
  if (exists) {
    let text: string;
    try {
      // In a selected directory a link to another registry is refused, never read.
      text = scope === undefined ? await readFile(registryFile, "utf8") : (await scope.readRegular(registryFile)).toString("utf8");
    } catch (error) {
      return fail(2, MESSAGES.registryUnreadable(registryFile, codeOf(error)));
    }
    const result = validateText(text, options.schema, REGISTRY_NAME);
    if (!result.ok) return fail(2, MESSAGES.registryInvalid(registryFile, result.problems.length, scope));
    registry = readRegistry(text);
  }

  // 7. The prompt: v3 unchanged, plus the fixed addendum only when a registry exists (Q1).
  const candidatesUrl = deps.promptUrls?.candidates ?? DEFAULT_PROMPT_URL;
  let prompt: string;
  let promptVersion: string;
  try {
    ({ prompt, promptVersion } = await loadPrompt(candidatesUrl));
  } catch {
    return fail(2, MESSAGES.brokenInstall(urlPath(candidatesUrl)));
  }
  if (registry !== undefined) {
    const addendumUrl = deps.promptUrls?.addendum ?? DEFAULT_ADDENDUM_URL;
    try {
      const addendum = await loadAddendum(addendumUrl);
      prompt = `${prompt}\n${addendum.text}`;
      promptVersion = `${promptVersion}+${addendum.version}`;
    } catch {
      return fail(2, MESSAGES.brokenInstall(urlPath(addendumUrl)));
    }
  }

  if (scope !== undefined) {
    try {
      ({ text: prompt, version: promptVersion } = withScopePrompt({ text: prompt, version: promptVersion }, await loadScopePrompt()));
    } catch {
      return fail(2, SCOPE_MESSAGES.brokenInstall("propose"));
    }
  }

  // 8–9. The notice, then one agent job with the runner's defaults.
  say(MESSAGES.notice(root));
  if (scope !== undefined) {
    say([SCOPE_MESSAGES.selected(scope.name), ...SCOPE_MESSAGES.bestEffort()]);
    if (!scope.intact()) return fail(2, SCOPE_MESSAGES.replaced("propose", scope.name));
  }
  const runOptions = deps.timeoutMs === undefined ? { cwd: root } : { cwd: root, timeoutMs: deps.timeoutMs };
  const result = seams === undefined ? await runAgents([{ prompt }], runOptions) : await runAgents([{ prompt }], runOptions, seams);
  if (!result.ok) return fail(exitCodeFor(result.failure) as 1 | 2, describeFailure(result.failure));

  // 10. Sources (checked, never opened), then empty and too-long values, then covered and repeated statements.
  const place = new Map(result.candidates.map((c, i) => [c, i + 1] as const));
  const sources = await checkSources(root, result.candidates, { lstat });
  const outside = result.candidates.length - sources.kept.length;
  const filtered = filterCandidates(sources.kept, registry, (c) => place.get(c)!);
  const warnings = [...sources.warnings, ...filtered.warnings];
  if (filtered.kept.length === 0) return fail(1, [...warnings.map((w) => `⚠ ${w}`), ...MESSAGES.noneLeft()]);

  // 11. Build and check in memory, before any write.
  const built = buildDraft(filtered.kept, registry, promptVersion, sourceNotes(filtered.kept, sources.warnings, (c) => place.get(c)!), scope);
  const problems = (deps.checkDraft ?? checkDraft)(built.text, built.data, registry?.ids ?? [], options.schema);
  if (problems.length > 0) return fail(1, MESSAGES.draftInvalid(problems));
  // The binding is added to the checked draft; it is not part of the registry format.
  const text = scope === undefined ? built.text : bindDraft(built.text, scope.name);
  if (text === undefined) return fail(1, MESSAGES.draftInvalid([{ path: "/draftScope", message: "the directory could not be recorded in the draft" }]));

  // 12. One exclusive create, one write of the whole buffer, fsync, close.
  const written = await writeDraft(draft, text, deps, lstat);
  if (written !== undefined) return fail(2, written);

  // 13. Report.
  if (options.json) {
    say(MESSAGES.written(draft));
    return { exitCode: 0, stdout: [JSON.stringify(toJsonReport({ promptVersion, candidates: built.rules, warnings }), null, 2)] };
  }
  say(warnings.map((w) => `⚠ ${w}`));
  return {
    exitCode: 0,
    stdout: humanReport({
      draft,
      promptVersion,
      data: built.data,
      rules: built.rules,
      removed: { ...filtered.removed, outside },
      hasRegistry: registry !== undefined,
      scope,
    }),
  };
}

/** Q10. Returns the failure lines, or undefined when the draft was written completely. */
async function writeDraft(draft: string, text: string, deps: ProposeDeps, lstat: NonNullable<ProposeDeps["lstat"]>): Promise<string[] | undefined> {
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
  deps: ProposeDeps,
  lstat: NonNullable<ProposeDeps["lstat"]>,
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
