import { isDeepStrictEqual } from "node:util";
import { Document, isAlias, isMap, isScalar, isSeq, parse, parseAllDocuments, parseDocument, Scalar, type ToStringOptions, type YAMLMap, type YAMLSeq } from "yaml";
import { linkFile, type TestScan } from "./check.js";
import { validateText, type Problem } from "./validate.js";

// The deterministic merge of reviewed drafts into `invariants.yaml` (.ai/specs/2026-12-13-init.md,
// "invariantly apply (PR 1)"). Shared by `invariantly apply` and, later, by `invariantly init`.
// Pure: no file-system access, no process, no network. It recognises a draft by its content,
// runs every check of the spec on the whole input (every problem in one run), and builds the merged
// registry text through the `yaml` Document API so comments, key order, quoting and rule order of the
// registry are kept. Promises: INV-24 (writes only after every check passed, with every existing rule
// and `contract_paths` unchanged in value), INV-25 (exit 1 for a draft that is not one or an item that
// fails a check). It never imports the runner or anything that reaches an agent CLI.

export const REGISTRY_NAME = "invariants.yaml";
export const RULES_DRAFT_NAME = "invariants.proposed.yaml";
export const LINKS_DRAFT_NAME = "invariants.links.proposed.yaml";

/**
 * Serialisation options measured with `yaml` 2.9.1 (Q9): `lineWidth: 0` re-wraps no line and
 * `flowCollectionPadding: false` keeps `[a, b]`. `indent` and `indentSeq` are chosen per registry
 * (see `chooseFormat`), so a registry with four-space or unindented sequences keeps its layout.
 */
const BASE_FORMAT: ToStringOptions = { lineWidth: 0, flowCollectionPadding: false };
const FORMAT_CANDIDATES: readonly ToStringOptions[] = [
  { ...BASE_FORMAT, indent: 2, indentSeq: true },
  { ...BASE_FORMAT, indent: 2, indentSeq: false },
  { ...BASE_FORMAT, indent: 4, indentSeq: true },
  { ...BASE_FORMAT, indent: 4, indentSeq: false },
];

/** Plain scalars YAML 1.1 resolves to a boolean, null or number; the same set `propose` and `link` quote. */
const YAML_1_1_AMBIGUOUS = /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~|[-+]?(?:\.[0-9_]+|[0-9][0-9_]*(?:[.:][0-9_]*)*)(?:[eE][-+]?[0-9]+)?|0x[0-9a-fA-F_]+|0b[01_]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

// The same sequences and characters `cleanValue()` in propose.ts removes or replaces. Copied, not
// imported: propose.ts loads the agent runner, which `apply` must never load (INV-24). A test pins
// `normaliseStatement` here to propose's on the same inputs.
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const LINE_BREAK = /\r\n|[\t\r\n]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LINE_SEPARATORS = /[\u2028\u2029\uFEFF]/g;

/** `propose`'s statement normalisation (its Q2): cleaned value, NFC, one trailing `.` removed; inner whitespace and case kept. */
export function normaliseStatement(text: string): string {
  const s = text.replace(CSI, "").replace(OSC, "").replace(LINE_BREAK, " ").replace(CONTROL, "").replace(BIDI, "").replace(LINE_SEPARATORS, "").trim().normalize("NFC");
  return s.endsWith(".") ? s.slice(0, -1) : s;
}

/** One problem found in a draft or in the merged result. `draft` is the label of the draft it is in; absent for the merged registry. */
export interface MergeProblem {
  draft?: string;
  /** JSON-pointer-like location inside that draft (or the merged registry), e.g. "/links/0/tests/1". */
  path: string;
  /** The rule the item belongs to, when known. */
  id?: string;
  /** An open enum: `draft-invalid`, `version-differs`, `contract-paths`, `id-taken`, `statement-present`, `link-unknown-rule`, `link-not-found`, `link-ambiguous`, `link-inactive`, `link-present`, `link-repeated`, `link-target-alias`, `result-invalid`, `result-changed`, `nothing-to-apply`. */
  code: string;
  message: string;
}

export interface RulesDraft {
  kind: "rules";
  /** Label used in messages (the path as the user sees it). */
  label: string;
  /** The parsed draft: `version` and `rules`, possibly with shape problems already reported. */
  data: { version?: unknown; rules?: unknown };
}

export interface LinksDraft {
  kind: "links";
  label: string;
  /** Every well-formed link entry, in draft order. Malformed entries were reported as problems. */
  links: Array<{ id: string; path: string; tests: Array<{ test: string; reason?: string; path: string }> }>;
}

export type Draft = RulesDraft | LinksDraft;

export type Classified =
  | { kind: "draft"; draft: Draft; problems: MergeProblem[] }
  | { kind: "not-draft"; reason?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Recognises a draft by its top-level keys, never by its file name. `text` is the draft without a
 * BOM. A rules draft is `version` + `rules` (and, reported as a problem, `contract_paths`); a links
 * draft is `links` with optionally `no_test_found`. Anything else, including a file that is not one
 * YAML document of a mapping, is not a draft.
 */
export function classifyDraft(text: string, label: string, schema: object): Classified {
  let docs;
  try {
    docs = parseAllDocuments(text);
  } catch {
    return { kind: "not-draft", reason: "it is not YAML" };
  }
  if (!Array.isArray(docs)) return { kind: "not-draft", reason: "it is empty" };
  if (docs.length !== 1) return { kind: "not-draft", reason: docs.length === 0 ? "it is empty" : `it holds ${docs.length} YAML documents, not one` };
  const doc = docs[0]!;
  if (doc.errors.length > 0) return { kind: "not-draft", reason: `YAML: ${firstLine(doc.errors[0]!.message)}` };
  const data: unknown = doc.toJS();
  if (!isRecord(data)) return { kind: "not-draft", reason: "its top level is not a mapping" };
  const keys = Object.keys(data);
  const problems: MergeProblem[] = [];

  if (keys.includes("version") && keys.includes("rules") && keys.every((k) => k === "version" || k === "rules" || k === "contract_paths")) {
    if (keys.includes("contract_paths")) {
      problems.push({ draft: label, path: "/contract_paths", code: "contract-paths", message: "apply adds rules and links only; change contract_paths by hand" });
    }
    // Validated as a registry without contract_paths, so that key is reported once, above.
    const { contract_paths: _ignored, ...rest } = data;
    const checked = validateText(JSON.stringify(rest), schema, label);
    for (const p of checked.problems) {
      // uniqueItems on a rule's `tests` is the draft's own repetition; reported here once.
      problems.push({ draft: label, path: p.path, id: idAt(rest, p.path), code: "draft-invalid", message: p.message });
    }
    return { kind: "draft", draft: { kind: "rules", label, data: rest }, problems };
  }

  if (keys.includes("links") && keys.every((k) => k === "links" || k === "no_test_found")) {
    const links: LinksDraft["links"] = [];
    const shape = (path: string, message: string, id?: string) => problems.push({ draft: label, path, ...(id !== undefined ? { id } : {}), code: "draft-invalid", message });
    if (!Array.isArray(data.links)) {
      shape("/links", "must be a list of { id, tests }");
    } else {
      data.links.forEach((entry, i) => {
        const at = `/links/${i}`;
        if (!isRecord(entry)) return void shape(at, "must be a mapping with id and tests");
        const extra = Object.keys(entry).filter((k) => k !== "id" && k !== "tests");
        for (const k of extra) shape(`${at}/${k}`, `unknown field "${k}"`);
        const id = typeof entry.id === "string" && /^INV-[0-9]{2,}$/.test(entry.id) ? entry.id : undefined;
        if (id === undefined) shape(`${at}/id`, entry.id === undefined ? 'missing required field "id"' : "must look like INV-01");
        if (!Array.isArray(entry.tests)) return void shape(`${at}/tests`, entry.tests === undefined ? 'missing required field "tests"' : "must be a list of { test, reason }", id);
        const tests: LinksDraft["links"][number]["tests"] = [];
        entry.tests.forEach((item, j) => {
          const tat = `${at}/tests/${j}`;
          if (!isRecord(item)) return void shape(tat, "must be a mapping with test and, optionally, reason", id);
          for (const k of Object.keys(item).filter((k) => k !== "test" && k !== "reason")) shape(`${tat}/${k}`, `unknown field "${k}"`, id);
          let ok = true;
          if (typeof item.test !== "string" || item.test === "") {
            shape(`${tat}/test`, item.test === undefined ? 'missing required field "test"' : "must be a non-empty string", id);
            ok = false;
          }
          if (item.reason !== undefined && item.reason !== null && typeof item.reason !== "string") {
            shape(`${tat}/reason`, "must be a string", id);
            ok = false;
          }
          if (ok) tests.push({ test: item.test as string, ...(typeof item.reason === "string" ? { reason: item.reason } : {}), path: tat });
        });
        if (id !== undefined) links.push({ id, path: at, tests });
      });
    }
    return { kind: "draft", draft: { kind: "links", label, links }, problems };
  }

  return { kind: "not-draft" };
}

/** The rule id at `/rules/N…` in a parsed rules draft, when there is one. */
function idAt(data: Record<string, unknown>, path: string): string | undefined {
  const n = /^\/rules\/(\d+)/.exec(path)?.[1];
  if (n === undefined || !Array.isArray(data.rules)) return undefined;
  const rule: unknown = data.rules[Number(n)];
  return isRecord(rule) && typeof rule.id === "string" ? rule.id : undefined;
}

/** A rule `apply` appends, as written in its draft. */
export interface AddedRule {
  id: string;
  status?: string;
  statement: string;
  draft: string;
}

/** A `tests` entry `apply` appends to a rule, with the draft's reason (printed, never written). */
export interface AddedLink {
  id: string;
  test: string;
  reason?: string;
  draft: string;
}

export interface MergeInput {
  /** The registry text without a BOM and with LF line ends; absent when no registry exists. It must have passed `validateText`. */
  registry?: string;
  /** Drafts in the order they are applied: rules drafts first (Q8). */
  drafts: readonly Draft[];
  /** `check`'s own read-only scan; required when any draft holds a link. */
  scan?: TestScan;
  schema: object;
  /** Problems already found while recognising the drafts (`classifyDraft`); reported first, and nothing is built when there are any. */
  prior?: readonly MergeProblem[];
  /**
   * Unit-test seam only; no caller outside tests sets it. Receives the serialised merged text and
   * returns the text the final checks run on. It exists because the `result-changed` comparison
   * cannot be reached through real input: the text it checks is built from the registry's own
   * parse and the drafts' validated data, so every value survives the round trip.
   */
  afterBuild?: (text: string) => string;
}

export type MergeResult =
  | { ok: false; problems: MergeProblem[] }
  | {
      ok: true;
      /** The merged registry, LF line ends, no BOM. */
      text: string;
      created: boolean;
      rules: AddedRule[];
      links: AddedLink[];
      /** One-based line numbers of the registry whose formatting the YAML library changes (Q9 B), sorted. */
      formatting: number[];
    };

/** The schema's own pattern for a `tests` entry, so a draft link is held to exactly what the registry accepts. */
function identifierPattern(schema: object): RegExp | undefined {
  const pattern = (schema as { $defs?: { rule?: { properties?: { tests?: { items?: { pattern?: unknown } } } } } }).$defs?.rule?.properties?.tests?.items?.pattern;
  return typeof pattern === "string" ? new RegExp(pattern, "u") : undefined;
}

/** Plain data of one registry rule, as `parse` returns it. */
type RuleData = Record<string, unknown> & { id: string; statement: string; tests?: string[] };

/**
 * Checks 2–5 of the spec on the whole input, then the merged text. Every problem is collected; when
 * any is found nothing is built. Paths named in a draft are only compared, as strings, with
 * identifiers built from `scan`; no path is opened.
 */
export function mergeDrafts(input: MergeInput): MergeResult {
  const problems: MergeProblem[] = [...(input.prior ?? [])];
  const registry = input.registry === undefined ? undefined : (parse(input.registry) as { version: unknown; rules: RuleData[]; contract_paths?: string[] });
  const pattern = identifierPattern(input.schema);

  // What a link may target, and what each rule already lists in `tests` (NFC).
  const testsOf = new Map<string, Set<string>>();
  const statements = new Map<string, string>();
  const registryIds = new Set((registry?.rules ?? []).map((r) => r.id));
  /** Id → the draft label of the first new rule with it. */
  const newIds = new Map<string, string>();
  for (const rule of registry?.rules ?? []) {
    testsOf.set(rule.id, new Set((rule.tests ?? []).map((t) => t.normalize("NFC"))));
    const key = normaliseStatement(rule.statement);
    if (!statements.has(key)) statements.set(key, rule.id);
  }

  const newRules: Array<{ data: RuleData; draft: string }> = [];
  const newStatements = new Map<string, string>();
  const links: AddedLink[] = [];
  /** Links from a links draft: appended to a rule's `tests`. Links inside a new rule travel with it. */
  const appended: AddedLink[] = [];
  let version: unknown = registry?.version;

  const linkCheck = (draft: string, path: string, id: string, test: string): boolean => {
    const written = test.normalize("NFC");
    const bad = (code: string, message: string) => {
      problems.push({ draft, path, id, code, message });
      return false;
    };
    if (pattern === undefined || !pattern.test(written)) return bad("link-not-found", `not a valid test identifier: ${test}`);
    if (input.scan === undefined) throw new Error("mergeDrafts: a draft holds links but no test scan was given");
    const resolution = input.scan.index.resolve(written);
    if (resolution.kind === "none" || resolution.kind === "suite") {
      const rel = linkFile(written);
      if (input.scan.faulted.has(rel)) return bad("link-inactive", `linked test is in a file that supplies no coverage (lexical fault): ${test}`);
      if (!input.scan.inTestSet(rel)) return bad("link-inactive", `linked test is outside the test set (not a test file, or excluded by discovery or the pytest configuration): ${test}`);
      return bad("link-not-found", resolution.kind === "suite" ? `linked test names a suite, not a test: ${test}` : `linked test not found: ${test}`);
    }
    if (resolution.kind === "ambiguous") return bad("link-ambiguous", `linked test is ambiguous (matches ${resolution.count} tests): ${test}`);
    if (!resolution.test.active) return bad("link-inactive", `linked test is skipped, todo, expected to fail, or deselected by the project's default test configuration: ${test}`);
    return true;
  };

  // Rules drafts: every rule as written, appended in draft order.
  for (const draft of input.drafts) {
    if (draft.kind !== "rules") continue;
    const { data } = draft;
    if (registry !== undefined && data.version !== undefined && !isDeepStrictEqual(data.version, registry.version)) {
      problems.push({ draft: draft.label, path: "/version", code: "version-differs", message: `version ${JSON.stringify(data.version)} differs from invariants.yaml (${JSON.stringify(registry.version)})` });
    }
    if (version === undefined) version = data.version;
    const rules = Array.isArray(data.rules) ? data.rules : [];
    rules.forEach((rule, i) => {
      if (!isRecord(rule)) return;
      const id = typeof rule.id === "string" ? rule.id : undefined;
      const at = `/rules/${i}`;
      if (id !== undefined && registryIds.has(id)) {
        problems.push({ draft: draft.label, path: at, id, code: "id-taken", message: "id already in invariants.yaml" });
      } else if (id !== undefined && newIds.has(id) && newIds.get(id) !== draft.label) {
        // A repeat inside one draft is that draft's own duplicate-id problem, reported by validation.
        problems.push({ draft: draft.label, path: at, id, code: "id-taken", message: `id already used in ${newIds.get(id)}` });
      }
      if (typeof rule.statement === "string") {
        const key = normaliseStatement(rule.statement);
        const existing = statements.get(key);
        const earlier = newStatements.get(key);
        if (existing !== undefined) problems.push({ draft: draft.label, path: `${at}/statement`, ...(id ? { id } : {}), code: "statement-present", message: `same statement as ${existing} in invariants.yaml` });
        else if (earlier !== undefined) problems.push({ draft: draft.label, path: `${at}/statement`, ...(id ? { id } : {}), code: "statement-present", message: `same statement as ${earlier}` });
        else newStatements.set(key, `${draft.label}${at}`);
      }
      if (id === undefined) return;
      if (!newIds.has(id)) newIds.set(id, draft.label);
      const own = new Set<string>();
      if (Array.isArray(rule.tests)) {
        rule.tests.forEach((test, j) => {
          if (typeof test !== "string") return;
          const path = `${at}/tests/${j}`;
          // Exact repeats are the schema's uniqueItems problem above; this catches spellings equal only after NFC.
          if (own.has(test.normalize("NFC"))) {
            if ((rule.tests as unknown[]).indexOf(test) === j) problems.push({ draft: draft.label, path, id, code: "link-repeated", message: `repeated in the rule's own tests (after Unicode normalisation): ${test}` });
            return;
          }
          if (linkCheck(draft.label, path, id, test)) links.push({ id, test, draft: draft.label });
          own.add(test.normalize("NFC"));
        });
      }
      if (!testsOf.has(id)) testsOf.set(id, own);
      newRules.push({ data: rule as RuleData, draft: draft.label });
    });
  }

  // Links drafts: every `test` appended to its rule's `tests`; `reason` is kept for printing only.
  const seen = new Map<string, string>();
  for (const draft of input.drafts) {
    if (draft.kind !== "links") continue;
    for (const entry of draft.links) {
      for (const item of entry.tests) {
        const targets = testsOf.get(entry.id);
        if (targets === undefined) {
          problems.push({ draft: draft.label, path: item.path, id: entry.id, code: "link-unknown-rule", message: `${entry.id} is not a rule in invariants.yaml or in this run's rules draft` });
          continue;
        }
        if (!linkCheck(draft.label, item.path, entry.id, item.test)) continue;
        const written = item.test.normalize("NFC");
        if (targets.has(written)) {
          problems.push({ draft: draft.label, path: item.path, id: entry.id, code: "link-present", message: `already in the rule's tests: ${item.test}` });
          continue;
        }
        const key = `${entry.id}\0${written}`;
        const first = seen.get(key);
        if (first !== undefined) {
          problems.push({ draft: draft.label, path: item.path, id: entry.id, code: "link-repeated", message: `same rule and test as ${first}: ${item.test}` });
          continue;
        }
        seen.set(key, item.path);
        const added: AddedLink = { id: entry.id, test: item.test, ...(item.reason !== undefined ? { reason: item.reason } : {}), draft: draft.label };
        links.push(added);
        appended.push(added);
      }
    }
  }

  if (problems.length === 0 && newRules.length === 0 && links.length === 0) {
    const label = input.drafts.map((d) => d.label).join(", ");
    problems.push({ draft: label, path: "", code: "nothing-to-apply", message: "the draft holds no rule and no link to apply" });
  }
  if (problems.length > 0) return { ok: false, problems };

  // Build: the registry document, nodes appended with createNode.
  const chosen = input.registry === undefined ? { format: FORMAT_CANDIDATES[0]!, lines: [] as number[] } : chooseFormat(input.registry);
  const format = chosen.format;
  const doc = input.registry === undefined ? new Document({ version, rules: [] }) : parseDocument(input.registry);
  const rulesSeq = doc.get("rules", true) as YAMLSeq;
  for (const { data } of newRules) {
    const node = doc.createNode(data) as YAMLMap;
    for (const pair of node.items) {
      if (isScalar(pair.value) && typeof pair.value.value === "string" && YAML_1_1_AMBIGUOUS.test(pair.value.value)) pair.value.type = Scalar.QUOTE_DOUBLE;
      if (isScalar(pair.key) && pair.key.value === "tests" && isSeq(pair.value)) for (const item of pair.value.items) if (isScalar(item)) item.type = Scalar.QUOTE_DOUBLE;
    }
    rulesSeq.items.push(node);
  }
  for (const link of appended) {
    const rule = rulesSeq.items.find((item) => isMap(item) && item.get("id") === link.id) as YAMLMap | undefined;
    const found: unknown = rule?.get("tests", true);
    // A rule, or its `tests` list, shared through a YAML anchor or alias: appending would change another rule too.
    if (rule === undefined || rule.anchor || isAlias(found) || (isSeq(found) && found.anchor)) {
      problems.push({ draft: link.draft, path: "", id: link.id, code: "link-target-alias", message: `${link.id} or its tests list is a YAML anchor or alias in invariants.yaml; add this link by hand: ${link.test}` });
      continue;
    }
    let tests: YAMLSeq;
    if (isSeq(found)) tests = found;
    else {
      tests = doc.createNode([]) as YAMLSeq;
      rule.set("tests", tests);
    }
    const scalar = doc.createNode(link.test) as Scalar;
    scalar.type = Scalar.QUOTE_DOUBLE;
    tests.items.push(scalar);
  }
  const built = doc.toString(format);
  const text = input.afterBuild === undefined ? built : input.afterBuild(built);

  // Check 5: the result is a valid registry, and every value but the appended ones is unchanged.
  const result = validateText(text, input.schema, REGISTRY_NAME);
  for (const p of result.problems) problems.push({ path: p.path, code: "result-invalid", message: p.message });
  if (problems.length > 0) return { ok: false, problems };
  // A JSON copy, so values YAML aliases share in `registry` are separate here and a shared change shows.
  const expected = JSON.parse(JSON.stringify(registry ?? { version, rules: [] as RuleData[] })) as { version: unknown; rules: RuleData[] };
  for (const { data } of newRules) expected.rules.push(JSON.parse(JSON.stringify(data)) as RuleData);
  for (const link of appended) {
    const rule = expected.rules.find((r) => r.id === link.id)!;
    (rule.tests ??= []).push(link.test);
  }
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isDeepStrictEqual(parsed, expected)) {
    problems.push({ path: "", code: "result-changed", message: "the merged registry would change more than the appended rules and tests entries" });
  }
  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    text,
    created: input.registry === undefined,
    rules: newRules.map(({ data, draft }) => ({ id: data.id, statement: data.statement, ...(typeof data.status === "string" ? { status: data.status } : {}), draft })),
    links,
    formatting: chosen.lines,
  };
}

/**
 * The serialisation options whose unmodified round trip of `text` changes the fewest lines, and the
 * one-based numbers of the lines it still changes (Q9 B: warned about, never refused).
 */
export function chooseFormat(text: string): { format: ToStringOptions; lines: number[] } {
  let best: { format: ToStringOptions; lines: number[] } | undefined;
  for (const format of FORMAT_CANDIDATES) {
    const round = parseDocument(text).toString(format);
    const lines = round === text ? [] : changedLines(text, round);
    if (best === undefined || lines.length < best.lines.length) best = { format, lines };
    if (lines.length === 0) break;
  }
  return best!;
}

/** Above this many edits the diff stops and reports every line from the first difference on. */
const MAX_EDITS = 4_000;

/**
 * One-based numbers of the lines of `before` that are not part of a longest common subsequence with
 * `after` (Myers' O(ND) diff). A line `after` only inserts is attributed to the line of `before` it
 * precedes, so a moved blank line names a line of the original file.
 */
export function changedLines(before: string, after: string): number[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = false;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break outer;
      }
    }
  }
  if (!found) {
    let first = 0;
    while (first < n && first < m && a[first] === b[first]) first++;
    return Array.from({ length: Math.max(0, n - first) }, (_, i) => first + i + 1).filter((line) => line <= n && !(line === n && a[n - 1] === ""));
  }
  // Walk back through the trace: deleted lines of `a`, and where lines only `b` has are inserted.
  const deleted = new Set<number>();
  const inserted: number[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const vd = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = vd[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    if (x === prevX) inserted.push(prevX);
    else deleted.add(prevX);
    x = prevX;
    y = prevY;
  }
  // An insertion next to a deleted line is part of that change; one on its own names the line it precedes.
  const changed = new Set(deleted);
  for (const at of inserted) if (!deleted.has(at) && !deleted.has(at - 1)) changed.add(Math.min(at, n - 1));
  // The final empty "line" after a trailing newline is not a line of the file.
  return [...changed].map((i) => i + 1).filter((line) => line >= 1 && line <= n && !(line === n && a[n - 1] === "")).sort((p, q) => p - q);
}

/** yaml's messages append a multi-line code excerpt; keep the summary line only. */
function firstLine(message: string): string {
  return (message.split("\n")[0] ?? message).replace(/:\s*$/, "");
}
