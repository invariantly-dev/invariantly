import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { CANDIDATES_SCHEMA, isAgentOutput, isLinksOutput, LINKS_SCHEMA, type Candidate, type ProposedLink } from "./candidates.js";
import { API_KEY_VARIABLE, createClient, parseEndpoint, readApiKey, type HttpOutcome, type LocalClient, type LocalEndpoint } from "./local-http.js";
import { cutBytes, realToolFs, runTool, TOOL_DEFINITIONS, type ToolFs, type ToolScope } from "./local-tools.js";
import type { AgentJob, OutputKind } from "./runner.js";

// The `local` runner (.ai/specs/2026-12-15-local-runner.md): invariantly itself talks to an
// OpenAI-compatible `/v1/chat/completions` server the user named, runs a small agent loop in its
// own process with its own three read-only tools (local-tools.ts), asks for the final answer in a
// separate request with no tools (with `response_format` `json_schema` by default, without it under
// `--final-answer plain`), and validates it exactly as the `claude` runner does. Chosen only by `--runner local`; never a fallback in either direction.
// Not exported from the package. Experimental: no model has passed invariantly's measurement yet.
// Promises: INV-30 (network boundary, through local-http.ts), INV-31 (confined tools, through
// local-tools.ts), INV-32 (limits and context), INV-11 (one credential variable), INV-12 (no
// connection in CI), INV-13 (read-only tools, output is data), INV-14 (one job at a time, each
// request at most once), INV-15 (names, recommends or ranks no model or server), INV-16 (exit
// codes; prints only its own messages, never server or model text, a tool result or the key).
// File-system use: `realpath` of the work-tree root and the tools' read-only calls. Nothing else.
// Directed passes (.ai/specs/2026-12-16-local-runner-directed-passes.md; `analyze --passes`, experimental):
// `runLocalPasses` runs the passes of one plan as jobs of this same loop, strictly one after another,
// each a new conversation with the pass message (`local-pass-v1`) as a second user message, its own
// read budget, turn cap, timeout and at most one D38 correction, and its tools confined to the pass's
// files (INV-33). A model-side failure ends only its pass; any other failure ends the run (INV-14,
// INV-16, INV-32). Without passes, nothing here changes.

export const LOCAL_SYSTEM_NAME = "local-system-v3";
export const DEFAULT_SYSTEM_URL = new URL("./prompts/local-system-v3.md", import.meta.url);
export const SYSTEM_MAX_BYTES = 2_048;
export const LOCAL_PASS_NAME = "local-pass-v1";
export const DEFAULT_PASS_URL = new URL("./prompts/local-pass-v1.md", import.meta.url);
/** The most the scope list of a pass message takes, in UTF-8 bytes as sent. */
export const PASS_SCOPE_MAX_BYTES = 2_048;
const DOCUMENTATION_MARKER = "\n<!-- documentation -->\n";
const CORRECTION_MARKER = "\n<!-- correction -->\n";
const FINAL_MARKER = "\n<!-- final-turn -->\n";

export const DEFAULT_TIMEOUT_MINUTES = 60;
export const MAX_TIMEOUT_MINUTES = 480;
export const DEFAULT_CONTEXT = 32_768;
export const MIN_CONTEXT = 16_384;
export const MAX_CONTEXT = 1_048_576;
export const MAX_TURNS = 24;
export const MAX_CALLS_PER_REPLY = 4;
/** Calls beyond this in one reply are not answered or sent back at all. */
const MAX_CALLS_ECHOED = 8;
export const MAX_ARGUMENT_BYTES = 1_024;
export const MAX_REFUSED = 10;
export const R_EXPLORE = 2_048;
/** The most one assistant message can add: 4 calls × (1 KiB arguments + 256 bytes framing). */
export const ASSISTANT_MAX_BYTES = 5_120;
export const BUDGET_CAP = 1024 * 1024;
export const MIN_BUDGET = 8 * 1024;
export const BYTES_PER_TOKEN = 2.5;
/**
 * The most of the last exploration reply's text that is sent back in the final request, in bytes as
 * sent (JSON-escaped). Over it, the text is dropped whole. At most `A` minus framing, so it always fits
 * the room the read budget already leaves for one assistant message (spec, *Limits and the context window*).
 */
export const LAST_TEXT_MAX_BYTES = 4_096;
const MAX_MODEL_CHARS = 200;
const CONTEXT_PATTERN = /context|too long|exceed|n_ctx|maximum context length/i;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

export const LOCAL_FAILURE_KINDS = [
  "ci",
  "bad-options",
  "unsupported-platform",
  "unreachable",
  "redirect",
  "refused-auth",
  "server-error",
  "invalid-response",
  "context-exhausted",
  "timeout",
  "denied-tool",
  "invalid-output",
  "empty",
] as const;
export type LocalFailureKind = (typeof LOCAL_FAILURE_KINDS)[number];

/** Every field is invariantly's own data; none of it is server or model text, and none is the key. */
export interface LocalFailure {
  runner: "local";
  kind: LocalFailureKind;
  ci?: string;
  /** `bad-options`: what was wrong, in invariantly's words. */
  reason?: string;
  /** The endpoint as given (printed only after cleaning). */
  endpoint?: string;
  /** `server-error` / `redirect` / `refused-auth`: the HTTP status. */
  status?: number;
  /** `refused-auth`: whether a key was sent. */
  keySent?: boolean;
  /** `unreachable`: Node's `E…` code only. */
  code?: string;
  timeoutMs?: number;
  /** `invalid-output` / `invalid-response`: which check failed. */
  detail?: "too-large" | "not-json" | "schema" | "truncated" | "shape";
  /** `context-exhausted`: why, and the tokens known for the last request. */
  cause?: "refused" | "length" | "estimate" | "reported";
  tokens?: number;
  context?: number;
  /** `bad-options`: the smallest `--context` that would work. */
  minContext?: number;
  /** `timeout`: where the job was when it was stopped. */
  stage?: "explore" | "final";
  turn?: number;
  output?: "links";
  job?: number;
  /** With `--passes`: the pass the run stopped in. */
  pass?: PassRef;
}

/** A pass of a passes-mode run: 1-based `index` of `of`. */
export interface PassRef {
  index: number;
  of: number;
}

/** What a job carries in passes mode; the plan itself is made by local-plan.ts. */
export interface LocalPass extends PassRef {
  kind: "documentation" | "source";
  /** How many files the pass holds. */
  files: number;
  /** The filled-in `local-pass-v1` text, sent as the second user message. */
  message: string;
  /** The pass's exact files; the tools refuse every other path. */
  scope: ToolScope;
}

/** A job of the local runner: the shared job, and in passes mode its pass. */
export type LocalJob = AgentJob & { pass?: LocalPass };

export type LocalRunResult = { ok: true; candidates: Candidate[]; warnings: string[] } | { ok: false; failure: LocalFailure };
export type LocalLinksRunResult = { ok: true; links: ProposedLink[]; warnings: string[] } | { ok: false; failure: LocalFailure };

/** The raw flags, as the command received them. */
export interface LocalSelection {
  endpoint: unknown;
  model: unknown;
  /** Minutes, 1–480; default 60. A string from the command line or a number. */
  timeout?: unknown;
  /** Tokens, 16384–1048576; default 32768. */
  context?: unknown;
  /** `--final-answer`: `schema` (default) or `plain`. */
  finalAnswer?: unknown;
}

/** How the final answer is requested: with `response_format` `json_schema` (`schema`), or without it (`plain`). */
export const FINAL_ANSWER_MODES = ["schema", "plain"] as const;
export type FinalAnswerMode = (typeof FINAL_ANSWER_MODES)[number];

export interface ValidatedLocal {
  endpoint: LocalEndpoint;
  model: string;
  timeoutMs: number;
  context: number;
  finalAnswer: FinalAnswerMode;
  /** Never printed, logged, written or returned in a result. */
  key: string | undefined;
}

export interface SystemPrompt {
  /** The system message. */
  system: string;
  /** The final turn's text, followed by the schema. */
  finalPrefix: string;
  correction: string;
  /** `local-system-v3+<first 12 hex digits of the file's SHA-256>`. */
  version: string;
}

/** Reads `prompts/local-system-v3.md`: the system message, then the final instructions and correction. */
export async function loadSystemPrompt(url: URL = DEFAULT_SYSTEM_URL): Promise<SystemPrompt> {
  const bytes = await readFile(url);
  const text = bytes.toString("utf8");
  const at = text.indexOf(FINAL_MARKER);
  if (at < 0) throw new Error("local-system prompt has no final-turn marker");
  const correctionAt = text.indexOf(CORRECTION_MARKER, at + FINAL_MARKER.length);
  if (correctionAt < 0) throw new Error("local-system prompt has no correction marker");
  const system = text.slice(0, at);
  if (Buffer.byteLength(system, "utf8") > SYSTEM_MAX_BYTES) throw new Error("local-system prompt is over 2 KiB");
  return {
    system,
    finalPrefix: text.slice(at + FINAL_MARKER.length, correctionAt).trimEnd(),
    correction: text.slice(correctionAt + CORRECTION_MARKER.length).trimEnd(),
    version: `${LOCAL_SYSTEM_NAME}+${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`,
  };
}

export interface PassPrompt {
  template: string;
  documentation: string;
  /** `local-pass-v1+<first 12 hex digits of the file's SHA-256>`. */
  version: string;
}

/** Reads `prompts/local-pass-v1.md`: the pass message, then the documentation-pass line. */
export async function loadPassPrompt(url: URL = DEFAULT_PASS_URL): Promise<PassPrompt> {
  const bytes = await readFile(url);
  const text = bytes.toString("utf8");
  const at = text.indexOf(DOCUMENTATION_MARKER);
  if (at < 0) throw new Error("local-pass prompt has no documentation marker");
  const template = text.slice(0, at);
  if (!["{{pass}}", "{{passes}}", "{{scope}}"].every((p) => template.includes(p))) throw new Error("local-pass prompt lacks a placeholder");
  return { template, documentation: text.slice(at + DOCUMENTATION_MARKER.length).trimEnd(), version: `${LOCAL_PASS_NAME}+${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}` };
}

/** The scope list of a pass message: one `- <prefix>` per line, at most 2 KiB, cut at a whole line with `- … and N more`. */
export function scopeList(prefixes: readonly string[]): string {
  const lines = prefixes.map((p) => `- ${p}`);
  const size = (list: string[]) => Buffer.byteLength(list.join("\n"), "utf8");
  if (size(lines) <= PASS_SCOPE_MAX_BYTES) return lines.join("\n");
  for (let m = lines.length - 1; m >= 0; m--) {
    const cut = [...lines.slice(0, m), `- … and ${lines.length - m} more`];
    if (size(cut) <= PASS_SCOPE_MAX_BYTES) return cut.join("\n");
  }
  return `- … and ${lines.length} more`;
}

/** The second user message of a pass: the template filled in, plus the documentation line for a documentation pass. */
export function passMessage(prompt: PassPrompt, pass: PassRef & { kind: "documentation" | "source" }, prefixes: readonly string[]): string {
  const filled = prompt.template
    .replace("{{pass}}", String(pass.index))
    .replace("{{passes}}", String(pass.of))
    .replace("{{scope}}", () => scopeList(prefixes))
    .trimEnd();
  return pass.kind === "documentation" ? `${filled}\n${prompt.documentation}` : filled;
}

/** `CI` set to anything but empty, `false` or `0` (case-insensitive); the same rule as doctor.ts. */
const isCi = (value: string | undefined) => value !== undefined && value !== "" && !["false", "0"].includes(value.toLowerCase());

const badOptions = (reason: string, extra: Partial<LocalFailure> = {}): { ok: false; failure: LocalFailure } => ({
  ok: false,
  failure: { runner: "local", kind: "bad-options", reason, ...extra },
});

function integerOption(value: unknown, fallback: number, min: number, max: number): number | undefined {
  if (value === undefined) return fallback;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,8}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined;
}

/**
 * Step 1 and 2 of the loop: CI first, then the platform, the endpoint policy, the model name,
 * `--timeout`, `--context`, `--final-answer` and the INVARIANTLY_LOCAL_API_KEY check. Reads `CI` and that variable
 * only. Nothing is contacted.
 */
export function validateLocalOptions(
  selection: LocalSelection,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): { ok: true; options: ValidatedLocal } | { ok: false; failure: LocalFailure } {
  if (isCi(env.CI)) return { ok: false, failure: { runner: "local", kind: "ci", ci: env.CI } };
  if (platform === "win32") return { ok: false, failure: { runner: "local", kind: "unsupported-platform" } };
  const parsed = parseEndpoint(selection.endpoint);
  if (!parsed.ok) return badOptions(parsed.reason);
  const model = selection.model;
  if (typeof model !== "string" || model === "" || Array.from(model).length > MAX_MODEL_CHARS || CONTROL.test(model)) {
    return badOptions("--model needs a name of 1 to 200 characters without control characters");
  }
  const minutes = integerOption(selection.timeout, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES);
  if (minutes === undefined) return badOptions(`--timeout must be a whole number of minutes from 1 to ${MAX_TIMEOUT_MINUTES}`);
  const context = integerOption(selection.context, DEFAULT_CONTEXT, MIN_CONTEXT, MAX_CONTEXT);
  if (context === undefined) return badOptions(`--context must be a whole number of tokens from ${MIN_CONTEXT} to ${MAX_CONTEXT}`);
  const finalAnswer = selection.finalAnswer ?? "schema";
  if (!FINAL_ANSWER_MODES.includes(finalAnswer as FinalAnswerMode)) return badOptions("--final-answer must be schema or plain");
  const key = readApiKey(env);
  if (!key.ok) return badOptions(`${API_KEY_VARIABLE} contains a control character or a line break, or a character that cannot be sent in a header`);
  return { ok: true, options: { endpoint: parsed.endpoint, model, timeoutMs: minutes * 60_000, context, finalAnswer: finalAnswer as FinalAnswerMode, key: key.key } };
}

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const TOOLS_BYTES = bytesOf(TOOL_DEFINITIONS);

/** The final turn's reply reserve: max(8,192, ⌊context ÷ 4⌋) tokens. */
export const finalReserve = (context: number) => Math.max(8_192, Math.floor(context / 4));

/** `B = min(1 MiB, 2.5 × (C − R_final) − F − A)`, in bytes. */
export const readBudget = (context: number, fixedBytes: number) =>
  Math.min(BUDGET_CAP, Math.floor(BYTES_PER_TOKEN * (context - finalReserve(context))) - fixedBytes - ASSISTANT_MAX_BYTES);

/** The smallest `--context` whose read budget is at least 8 KiB for this fixed part. */
export function smallestContext(fixedBytes: number): number | undefined {
  if (readBudget(MAX_CONTEXT, fixedBytes) < MIN_BUDGET) return undefined;
  let low = MIN_CONTEXT;
  let high = MAX_CONTEXT;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (readBudget(mid, fixedBytes) >= MIN_BUDGET) high = mid;
    else low = mid + 1;
  }
  return low;
}

type Message = Record<string, unknown>;

/** One job's fixed messages, schema and budget; computed before any connection. */
export interface JobPlan {
  base: Message[];
  final: Message;
  correction: Message;
  schemaName: OutputKind;
  schema: object;
  /** `F`: bytes of the final request's messages with nothing explored. */
  fixedBytes: number;
  /** `B`: the read budget in bytes. */
  budget: number;
  /** Passes mode only. */
  pass?: LocalPass;
}

export function planJob(job: LocalJob, output: OutputKind, system: SystemPrompt, context: number): { ok: true; plan: JobPlan } | { ok: false; failure: LocalFailure } {
  const schema = output === "links" ? LINKS_SCHEMA : CANDIDATES_SCHEMA;
  const base: Message[] = [
    { role: "system", content: system.system },
    { role: "user", content: job.prompt },
    // Passes mode: the pass message is a second user message, so the command's prompt stays byte for byte; it counts in `F`.
    ...(job.pass !== undefined ? [{ role: "user", content: job.pass.message }] : []),
  ];
  const final: Message = { role: "user", content: `${system.finalPrefix}\n${JSON.stringify(schema)}` };
  const fixedBytes = bytesOf([...base, final]);
  const budget = readBudget(context, fixedBytes);
  if (budget < MIN_BUDGET) {
    const min = smallestContext(fixedBytes);
    return badOptions(
      min === undefined ? "the job does not fit any supported --context" : `--context ${context} leaves less than 8 KiB to read; use --context ${min} or more`,
      min === undefined ? {} : { minContext: min },
    );
  }
  return { ok: true, plan: { base, final, correction: { role: "user", content: system.correction }, schemaName: output, schema, fixedBytes, budget, ...(job.pass !== undefined ? { pass: job.pass } : {}) } };
}

/** What the notice shows; no field is the key or its length. */
export interface LocalNoticeFacts {
  endpoint: string;
  model: string;
  keySent: boolean;
  context: number;
  budgetBytes: number;
  timeoutMs: number;
  finalAnswer: FinalAnswerMode;
  /** Passes mode only: each pass's read budget `B_k`, in pass order. */
  passBudgets?: number[];
}

export interface LocalRunOptions {
  /** The work-tree root; the tools are confined to it. */
  cwd: string;
  selection: LocalSelection;
  system: SystemPrompt;
}

export interface LocalRunnerDeps {
  /** Only `CI` and INVARIANTLY_LOCAL_API_KEY are read from it. */
  env: Record<string, string | undefined>;
  platform?: string;
  fs?: ToolFs;
  /** Unit seam: the HTTP client. The default is local-http.ts's, the only network code. */
  client?: (endpoint: LocalEndpoint, key: string | undefined) => LocalClient;
  /** Called once, after every check passed and before the first request: the notice. */
  onReady?: (facts: LocalNoticeFacts) => void;
  /** Unit seam: replaces the derived read budget, to exercise the guard before sending (check 3). */
  budgetOverride?: number;
  /** Called after every exploration reply, at each final request or format correction, and when the final answer is read from the reasoning field; format with `describeProgress`. */
  onProgress?: (event: LocalProgress) => void;
  /** Unit seam: the clock for elapsed times, in milliseconds. */
  now?: () => number;
}

/**
 * One progress event: invariantly's own counts only. No field carries a tool argument, a path, model
 * or server text, or the key.
 */
export type LocalProgress = (
  | {
      phase: "turn";
      turn: number;
      /** Tool calls in this reply, and how many of them were refused. */
      calls: number;
      refused: number;
      /** Passes mode only: calls in this reply refused as outside the pass's scope. */
      outOfScope?: number;
      /** `E` and `B`, in bytes. */
      readBytes: number;
      budgetBytes: number;
      /** Only when the server reported it for this request. */
      promptTokens?: number;
      elapsedMs: number;
    }
  | { phase: "refused"; reason: "not valid JSON" | "schema-invalid" }
  | { phase: "final"; elapsedMs: number }
  /** The final answer was read from the reply's reasoning field because its `content` was empty. */
  | { phase: "final-from-reasoning" }
  /** Passes mode only: a pass starts, ends with candidates, or ends with a model-side failure. */
  | { phase: "pass-start"; files: number; budgetBytes: number }
  | { phase: "pass-end"; candidates: number; readBytes: number; budgetBytes: number; elapsedMs: number }
  | { phase: "pass-failed"; kind: LocalFailureKind; detail: string; next: number | undefined }
) & {
  /** Passes mode only: the pass the event belongs to. */
  pass?: PassRef;
};

/** `4 min 10 s`, `6 min 02 s`, `45 s`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${String(seconds).padStart(2, "0")} s`;
}

/** The progress line for stderr, built from numbers only. In passes mode each line names its pass. */
export function describeProgress(event: LocalProgress): string {
  const lead = event.pass === undefined ? "  " : `  pass ${event.pass.index} of ${event.pass.of}: `;
  const kib = (bytes: number) => Math.floor(bytes / 1024);
  if (event.phase === "final-from-reasoning") return `${lead}final answer read from the reasoning field (content was empty)`;
  if (event.phase === "refused") return `${lead}final answer refused (${event.reason}); asking once more`;
  if (event.phase === "final") return `${lead}final answer requested; ${formatElapsed(event.elapsedMs)} elapsed`;
  if (event.phase === "pass-start") return `${lead}started (${event.files} file${event.files === 1 ? "" : "s"} in scope; read budget ${kib(event.budgetBytes)} KiB)`;
  if (event.phase === "pass-end") {
    return `${lead}${event.candidates} candidate${event.candidates === 1 ? "" : "s"}; ${kib(event.readBytes)} of ${kib(event.budgetBytes)} KiB read; ${formatElapsed(event.elapsedMs)}`;
  }
  if (event.phase === "pass-failed") return `${lead}${event.kind} (${event.detail}); ${event.next === undefined ? "it was the last pass" : `continuing with pass ${event.next}`}`;
  const notes = [...(event.refused > 0 ? [`${event.refused} refused`] : []), ...((event.outOfScope ?? 0) > 0 ? [`${event.outOfScope} outside the scope`] : [])];
  const calls = event.calls === 0 ? "no tool calls" : `${event.calls} tool call${event.calls === 1 ? "" : "s"}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
  const tokens = event.promptTokens === undefined ? "" : `; server reported ${event.promptTokens} prompt tokens`;
  const turn = event.pass === undefined ? `  turn ${event.turn}: ` : `  pass ${event.pass.index} of ${event.pass.of}, turn ${event.turn}: `;
  return `${turn}${calls}; ${kib(event.readBytes)} of ${kib(event.budgetBytes)} KiB read${tokens}; ${formatElapsed(event.elapsedMs)} elapsed`;
}

type Prepared = { ok: true; local: ValidatedLocal; output: OutputKind; plans: JobPlan[]; root: string } | { ok: false; failure: LocalFailure };

/** Steps 1–3, shared by both entry points: options, jobs, each job's plan and budget, the root. Nothing is contacted. */
async function prepare(jobs: readonly LocalJob[], options: LocalRunOptions, deps: LocalRunnerDeps): Promise<Prepared> {
  const fail = (failure: LocalFailure) => ({ ok: false as const, failure });
  const validated = validateLocalOptions(options.selection, deps.env, deps.platform ?? process.platform);
  if (!validated.ok) return fail(validated.failure);
  const local = validated.options;
  if (!Array.isArray(jobs) || jobs.length === 0 || !jobs.every((job) => job !== null && typeof job === "object" && typeof job.prompt === "string")) {
    return fail({ runner: "local", kind: "bad-options", reason: "at least one job with a prompt is needed" });
  }
  const kinds = new Set(jobs.map((job) => job.output ?? "candidates"));
  if (kinds.size !== 1 || ![...kinds].every((k) => k === "candidates" || k === "links")) {
    return fail({ runner: "local", kind: "bad-options", reason: "every job of one run needs the same output, candidates or links" });
  }
  const output = [...kinds][0] as OutputKind;
  const plans: JobPlan[] = [];
  for (const job of jobs) {
    const planned = planJob(job, output, options.system, local.context);
    if (!planned.ok) return fail(output === "links" ? { ...planned.failure, output: "links" } : planned.failure);
    plans.push(deps.budgetOverride === undefined ? planned.plan : { ...planned.plan, budget: deps.budgetOverride });
  }
  let root: string;
  try {
    root = await realpath(options.cwd);
  } catch {
    return fail({ runner: "local", kind: "bad-options", reason: "the work tree cannot be read" });
  }
  return { ok: true, local, output, plans, root };
}

const noticeFacts = (local: ValidatedLocal, plans: readonly JobPlan[]): LocalNoticeFacts => ({
  endpoint: local.endpoint.display,
  model: local.model,
  keySent: local.key !== undefined,
  context: local.context,
  budgetBytes: plans[0]!.budget,
  timeoutMs: local.timeoutMs,
  finalAnswer: local.finalAnswer,
});

export function runLocalAgents(jobs: readonly (AgentJob & { output?: "candidates" })[], options: LocalRunOptions, deps: LocalRunnerDeps): Promise<LocalRunResult>;
export function runLocalAgents(jobs: readonly (AgentJob & { output: "links" })[], options: LocalRunOptions, deps: LocalRunnerDeps): Promise<LocalLinksRunResult>;
/** The same contract as `runAgents`: one job at a time, each once, the first failure stops the rest. */
export async function runLocalAgents(jobs: readonly AgentJob[], options: LocalRunOptions, deps: LocalRunnerDeps): Promise<LocalRunResult | LocalLinksRunResult> {
  const fail = (failure: LocalFailure) => ({ ok: false as const, failure });
  const prepared = await prepare(jobs, options, deps);
  if (!prepared.ok) return fail(prepared.failure);
  const { local, output, plans, root } = prepared;

  deps.onReady?.(noticeFacts(local, plans));

  const client = (deps.client ?? createClient)(local.endpoint, local.key);
  const results: Array<Candidate[] | ProposedLink[]> = [];
  const warnings: string[] = [];
  try {
    for (const [index, plan] of plans.entries()) {
      const { outcome } = await runJob(plan, local, root, client, deps.fs ?? realToolFs(), deps);
      if (!outcome.ok) {
        const failure: LocalFailure = { ...outcome.failure, endpoint: local.endpoint.display, job: index };
        return fail(output === "links" ? { ...failure, output: "links" } : failure);
      }
      results.push(outcome.items);
      if (outcome.refused > 0) warnings.push(`refused-tool-calls: job ${index + 1}: the model made ${outcome.refused} refused tool call(s); each got an error result and the run continued`);
    }
  } finally {
    client.close();
  }
  if (output === "links") return { ok: true, links: (results as ProposedLink[][]).flat(), warnings };
  const candidates = (results as Candidate[][]).flat();
  if (candidates.length === 0) return fail({ runner: "local", kind: "empty", endpoint: local.endpoint.display });
  return { ok: true, candidates, warnings };
}

/** One pass's outcome, for the progress line, `warnings[]` and `passes[]` of `analyze --json`. */
export interface LocalPassReport extends PassRef {
  /** `ok`, or the kind of the model-side failure that ended the pass. */
  status: "ok" | LocalFailureKind;
  /** The candidates the pass returned, validated; empty when it failed. */
  candidates: Candidate[];
  /** `E` at the end of the pass, in bytes. */
  bytesRead: number;
  turns: number;
  outOfScope: number;
  /** Whether the D38 correction was sent in this pass. */
  correction: boolean;
}

export type LocalPassesRunResult =
  | { ok: true; reports: LocalPassReport[]; warnings: string[] }
  /** A server or environment failure: the run stopped in `failure.pass`; nothing may be used. */
  | { ok: false; failure: LocalFailure };

/** The detail of a model-side failure of a pass, in the same words as the failure's own message. */
export function passFailureDetail(failure: LocalFailure): string {
  switch (failure.kind) {
    case "invalid-output":
      return invalidOutputWhy(failure);
    case "denied-tool":
      return `${MAX_REFUSED} refused tool calls`;
    case "empty":
      return "no candidate rules";
    case "timeout":
      return `no result within ${formatMinutes(failure.timeoutMs ?? DEFAULT_TIMEOUT_MINUTES * 60_000)}; ${timeoutWhere(failure)}`;
    default:
      return failure.kind;
  }
}

/**
 * With `--passes`: a pass ends only itself on `invalid-output`, `denied-tool`, `empty` (a valid answer
 * with no candidate), and on `timeout` once the pass had a reply; every other failure, including a
 * timeout before any reply (a hung server) and `context-exhausted`, stops the run (spec, Q7, Q13 (c)).
 */
export const isModelSideFailure = (failure: LocalFailure, replies: number) =>
  failure.kind === "invalid-output" || failure.kind === "denied-tool" || failure.kind === "empty" || (failure.kind === "timeout" && replies > 0);

/**
 * Passes mode (`analyze --passes`): the jobs of one plan through the same loop, strictly one after
 * another, each a new conversation started once, never repeated. A model-side failure is recorded and
 * the next pass starts; any other failure stops the run and names the pass.
 */
export async function runLocalPasses(jobs: readonly (LocalJob & { pass: LocalPass })[], options: LocalRunOptions, deps: LocalRunnerDeps): Promise<LocalPassesRunResult> {
  const fail = (failure: LocalFailure) => ({ ok: false as const, failure });
  if (!Array.isArray(jobs) || !jobs.every((job) => job !== null && typeof job === "object" && job.pass !== undefined && (job.output ?? "candidates") === "candidates")) {
    return fail({ runner: "local", kind: "bad-options", reason: "every pass needs a candidates job with its pass" });
  }
  const prepared = await prepare(jobs, options, deps);
  if (!prepared.ok) return fail(prepared.failure);
  const { local, plans, root } = prepared;

  deps.onReady?.({ ...noticeFacts(local, plans), passBudgets: plans.map((p) => p.budget) });

  const client = (deps.client ?? createClient)(local.endpoint, local.key);
  const reports: LocalPassReport[] = [];
  const warnings: string[] = [];
  const now = deps.now ?? Date.now;
  try {
    for (const plan of plans) {
      const pass = plan.pass!;
      const ref: PassRef = { index: pass.index, of: pass.of };
      deps.onProgress?.({ phase: "pass-start", files: pass.files, budgetBytes: plan.budget, pass: ref });
      const started = now();
      const { outcome, stats } = await runJob(plan, local, root, client, deps.fs ?? realToolFs(), deps);
      const base = { ...ref, bytesRead: stats.bytesRead, turns: stats.turns, outOfScope: stats.outOfScope, correction: stats.correction };
      let failure: LocalFailure | undefined;
      if (!outcome.ok) failure = { ...outcome.failure, endpoint: local.endpoint.display, job: pass.index - 1, pass: ref };
      else if (outcome.items.length === 0) failure = { runner: "local", kind: "empty", endpoint: local.endpoint.display, job: pass.index - 1, pass: ref };
      if (failure === undefined) {
        const candidates = outcome.ok ? (outcome.items as Candidate[]) : [];
        reports.push({ ...base, status: "ok", candidates });
        if (outcome.ok && outcome.refused > 0) {
          warnings.push(`refused-tool-calls: pass ${pass.index} of ${pass.of}: the model made ${outcome.refused} refused tool call(s); each got an error result and the run continued`);
        }
        deps.onProgress?.({ phase: "pass-end", candidates: candidates.length, readBytes: stats.bytesRead, budgetBytes: plan.budget, elapsedMs: now() - started, pass: ref });
        continue;
      }
      if (!isModelSideFailure(failure, stats.replies)) return fail(failure);
      const detail = passFailureDetail(failure);
      reports.push({ ...base, status: failure.kind, candidates: [] });
      warnings.push(`pass-failed: pass ${pass.index} of ${pass.of}: ${failure.kind} (${detail})`);
      deps.onProgress?.({ phase: "pass-failed", kind: failure.kind, detail, next: pass.index < pass.of ? pass.index + 1 : undefined, pass: ref });
    }
  } finally {
    client.close();
  }
  return { ok: true, reports, warnings };
}

type JobOutcome = { ok: true; items: Candidate[] | ProposedLink[]; refused: number } | { ok: false; failure: LocalFailure };
/** Counts of one job, kept whatever its outcome: replies received, turns, `E`, scope refusals, the correction. */
type JobStats = { replies: number; turns: number; bytesRead: number; outOfScope: number; correction: boolean };
type Reply = { message: Record<string, unknown>; finishReason: unknown; promptTokens: number | undefined };
type Classified = { ok: true; reply: Reply } | { ok: false; failure: LocalFailure };

/**
 * The line invariantly appends to every tool result: what is left of the read budget and of the turns,
 * numbers only. `leftBytes` is clamped at 0; KiB are rounded down.
 */
export const budgetLine = (leftBytes: number, budgetBytes: number, turnsLeft: number) =>
  `\n[read budget: ${Math.floor(Math.max(0, leftBytes) / 1024)} of ${Math.floor(budgetBytes / 1024)} KiB left; ${turnsLeft} of ${MAX_TURNS} turns left]`;

/** The leading `<think>…</think>` block some servers put before a reply's text. */
const stripThink = (text: string) => text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");

/** The reply's text to send back in the final request: a non-empty `content` after the <think> strip, within the cap; never another field. */
function replyText(message: Record<string, unknown>): string | undefined {
  if (typeof message.content !== "string") return undefined;
  const text = stripThink(message.content);
  if (text.trim() === "" || bytesOf(text) - 2 > LAST_TEXT_MAX_BYTES) return undefined;
  return text;
}

const BUDGET_NOTE = "\n[read budget used up: exploration ends; the final answer is requested next]";
const TURNS_NOTE = "\n[turn limit reached: exploration ends; the final answer is requested next]";
const EXTRA_CALL = "error: at most 4 tool calls per reply; this call was not run";
const OVERSIZED = "error: refused (invalid arguments)";

/** Turns a server's answer into a reply or a failure; server text is read only to classify a context refusal. */
function classify(outcome: HttpOutcome, phase: "explore" | "final", local: ValidatedLocal, lastTokens: number | undefined): Classified {
  const fail = (failure: Omit<LocalFailure, "runner">): Classified => ({ ok: false, failure: { runner: "local", ...failure } });
  switch (outcome.kind) {
    case "aborted":
      return fail({ kind: "timeout", timeoutMs: local.timeoutMs });
    case "unreachable":
      return fail({ kind: "unreachable", code: outcome.code });
    case "too-large":
      return phase === "final" ? fail({ kind: "invalid-output", detail: "too-large" }) : fail({ kind: "invalid-response", detail: "too-large" });
    case "response":
      break;
  }
  const { status, body } = outcome;
  if (status >= 300 && status < 400) return fail({ kind: "redirect", status });
  if (status === 401 || status === 403) return fail({ kind: "refused-auth", status, keySent: local.key !== undefined });
  if (status >= 400 && status < 500 && CONTEXT_PATTERN.test(body.subarray(0, 65_536).toString("utf8"))) {
    return fail({ kind: "context-exhausted", cause: "refused", tokens: lastTokens, context: local.context });
  }
  if (status < 200 || status >= 300) return fail({ kind: "server-error", status });
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return fail({ kind: "invalid-response", detail: "not-json" });
  }
  const choice = (parsed as { choices?: unknown })?.choices;
  const first = Array.isArray(choice) ? (choice[0] as Record<string, unknown> | undefined) : undefined;
  const message = first?.message;
  if (message === null || typeof message !== "object" || Array.isArray(message)) return fail({ kind: "invalid-response", detail: "shape" });
  const usage = (parsed as { usage?: { prompt_tokens?: unknown } }).usage;
  const promptTokens = typeof usage?.prompt_tokens === "number" && Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : undefined;
  if (promptTokens !== undefined && promptTokens > local.context) return fail({ kind: "context-exhausted", cause: "reported", tokens: promptTokens, context: local.context });
  return { ok: true, reply: { message: message as Record<string, unknown>, finishReason: first?.finish_reason, promptTokens } };
}

/** One job: exploration turns with tools, then the final turn without them. */
async function runJob(plan: JobPlan, local: ValidatedLocal, root: string, client: LocalClient, fs: ToolFs, deps: LocalRunnerDeps): Promise<{ outcome: JobOutcome; stats: JobStats }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), local.timeoutMs);
  const where: Where = { stage: "explore", turn: 1 };
  const stats: JobStats = { replies: 0, turns: 0, bytesRead: 0, outOfScope: 0, correction: false };
  // Passes mode: every progress event of this job names its pass.
  const ref = plan.pass === undefined ? undefined : { index: plan.pass.index, of: plan.pass.of };
  const jobDeps: LocalRunnerDeps = ref === undefined || deps.onProgress === undefined ? deps : { ...deps, onProgress: (event) => deps.onProgress!({ ...event, pass: ref }) };
  try {
    const outcome = await converse(plan, local, root, client, fs, controller.signal, jobDeps, where, stats);
    // A timeout names where the job was: an exploration turn, or waiting for the final answer.
    if (!outcome.ok && outcome.failure.kind === "timeout") {
      return { outcome: { ok: false, failure: { ...outcome.failure, stage: where.stage, ...(where.stage === "explore" ? { turn: where.turn } : {}) } }, stats };
    }
    return { outcome, stats };
  } finally {
    clearTimeout(timer);
  }
}

type Where = { stage: "explore" | "final"; turn: number };

async function converse(plan: JobPlan, local: ValidatedLocal, root: string, client: LocalClient, fs: ToolFs, signal: AbortSignal, deps: LocalRunnerDeps, where: Where, stats: JobStats): Promise<JobOutcome> {
  const fail = (failure: Omit<LocalFailure, "runner">): JobOutcome => ({ ok: false, failure: { runner: "local", ...failure } });
  const now = deps.now ?? Date.now;
  const started = now();
  const messages: Message[] = [...plan.base];
  const baseBytes = bytesOf(plan.base);
  const explored = () => bytesOf(messages) - baseBytes; // `E`
  const exploreLimit = local.context - R_EXPLORE;
  const finalLimit = local.context - finalReserve(local.context);
  let refused = 0;
  let lastTokens: number | undefined;
  // The longest budget line this job can write; each tool message reserves this much for its own.
  const lineMax = bytesOf(budgetLine(plan.budget, plan.budget, MAX_TURNS)) - 2;
  // The last exploration reply's text, sent back only in the final request: `index` is its assistant
  // message (a reply with tool calls), or undefined for a reply without tool calls (a new message).
  let lastText: { text: string; index: number | undefined } | undefined;

  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    where.turn = turn;
    // Check 3, before sending: the request's messages and tools ÷ 2.5 within the context minus the reserve.
    const estimate = Math.ceil((bytesOf(messages) + TOOLS_BYTES) / BYTES_PER_TOKEN);
    if (estimate > exploreLimit) return fail({ kind: "context-exhausted", cause: "estimate", tokens: estimate, context: local.context });
    if (signal.aborted) return fail({ kind: "timeout", timeoutMs: local.timeoutMs });
    const outcome = await client.post(
      "chat/completions",
      { model: local.model, messages, tools: TOOL_DEFINITIONS, tool_choice: "auto", parallel_tool_calls: false, stream: false },
      signal,
    );
    const classified = classify(outcome, "explore", local, lastTokens);
    if (!classified.ok) return { ok: false, failure: classified.failure };
    const { reply } = classified;
    stats.replies += 1;
    stats.turns = turn;
    lastTokens = reply.promptTokens ?? lastTokens;
    if (reply.finishReason === "length") return fail({ kind: "context-exhausted", cause: "length", tokens: lastTokens, context: local.context });
    const calls = Array.isArray(reply.message.tool_calls) ? (reply.message.tool_calls as unknown[]) : [];
    let outOfScopeNow = 0;
    const progress = (callCount: number, refusedNow: number) => {
      stats.bytesRead = explored();
      deps.onProgress?.({
        phase: "turn",
        turn,
        calls: callCount,
        refused: refusedNow,
        ...(plan.pass !== undefined ? { outOfScope: outOfScopeNow } : {}),
        readBytes: explored(),
        budgetBytes: plan.budget,
        ...(reply.promptTokens !== undefined ? { promptTokens: reply.promptTokens } : {}),
        elapsedMs: now() - started,
      });
    };
    // Only `content`, never `reasoning_content` or another field; kept only if this reply turns out to be the last.
    const text = replyText(reply.message);
    if (calls.length === 0) {
      progress(0, 0);
      lastText = text === undefined ? undefined : { text, index: undefined };
      break; // ready to answer
    }
    const refusedBefore = refused;

    // In exploration requests the assistant message carries only the tool calls: the reply's text and
    // reasoning are not sent back (the last reply's text goes only into the final request, below).
    const echoed = calls.slice(0, MAX_CALLS_ECHOED).map((call, i) => echoCall(call, turn, i));
    messages.push({ role: "assistant", tool_calls: echoed.map((e) => e.echo) });
    const assistantIndex = messages.length - 1;
    let budgetUsed = false;
    const toolMessages: Message[] = [];
    for (const [i, entry] of echoed.entries()) {
      let content: string;
      if (i >= MAX_CALLS_PER_REPLY) content = EXTRA_CALL;
      else if (entry.oversized) {
        content = OVERSIZED;
        refused += 1;
      } else {
        const result = await runTool(root, entry.name, entry.args, fs, plan.pass?.scope);
        if (result.refused) refused += 1;
        // Passes mode: outside the pass's scope is not a refused call (the turn cap bounds it); counted per pass.
        else if (result.outOfScope === true) {
          outOfScopeNow += 1;
          stats.outOfScope += 1;
        }
        content = result.text;
      }
      if (refused >= MAX_REFUSED) {
        progress(calls.length, refused - refusedBefore);
        return fail({ kind: "denied-tool" });
      }
      // Cut to the bytes left of the read budget; the cut is not a refusal.
      const message: Message = { role: "tool", tool_call_id: (entry.echo as { id: string }).id, content: "" };
      // The framing of this reply's later tool messages is reserved too, so they still fit after the cut,
      // and so is the budget line of every tool message of this reply (appended below, at most lineMax each).
      const later = echoed.slice(i + 1).reduce((sum, e) => sum + bytesOf({ role: "tool", tool_call_id: (e.echo as { id: string }).id, content: "" }) + 1, 0);
      const left = plan.budget - explored() - bytesOf([...toolMessages, message]) + 2 - 1 - later - echoed.length * lineMax;
      if (budgetUsed) content = "";
      else if (bytesOf(content) - 2 > left) {
        budgetUsed = true;
        content = fitJson(content, left - bytesOf(BUDGET_NOTE) + 2, BUDGET_NOTE);
      }
      message.content = content;
      toolMessages.push(message);
    }
    if (!budgetUsed && turn === MAX_TURNS && toolMessages.length > 0) {
      const last = toolMessages[toolMessages.length - 1]!;
      const room = plan.budget - explored() - bytesOf(toolMessages) + 2 - 1 - toolMessages.length * lineMax;
      if (bytesOf(TURNS_NOTE) - 2 <= room) last.content = `${last.content as string}${TURNS_NOTE}`;
    }
    // Every tool result ends with what is left. Its numbers are taken with its own line counted at its
    // longest, so it never states more than is left; the notes above stay before it.
    for (const message of toolMessages) {
      messages.push(message);
      message.content = `${message.content as string}${budgetLine(plan.budget - explored() - lineMax, plan.budget, MAX_TURNS - turn)}`;
    }
    if (explored() > plan.budget) {
      // Even cut to nothing, this turn does not fit the read budget: it is dropped whole, so `E ≤ B`
      // holds after every turn and the final request passes check 3 (spec, *Read budget, derived*).
      messages.splice(messages.length - toolMessages.length - 1);
      lastText = undefined; // its assistant message is gone, so its text is not sent either
      progress(calls.length, refused - refusedBefore);
      break;
    }
    lastText = text === undefined ? undefined : { text, index: assistantIndex };
    progress(calls.length, refused - refusedBefore);
    if (budgetUsed || explored() >= plan.budget) break;
  }

  stats.bytesRead = explored();
  // The final turn: the whole conversation, the final user message with the schema, no tools. The last
  // exploration reply's text goes back as that reply's assistant message content, only when the
  // request still fits with it; otherwise the request is sent without it, as before.
  let finalMessages = [...messages, plan.final];
  if (lastText !== undefined) {
    const withText = [...messages];
    if (lastText.index === undefined) withText.push({ role: "assistant", content: lastText.text });
    else withText[lastText.index] = { role: "assistant", content: lastText.text, tool_calls: messages[lastText.index]!.tool_calls };
    withText.push(plan.final);
    if (Math.ceil(bytesOf(withText) / BYTES_PER_TOKEN) <= finalLimit) finalMessages = withText;
  }
  const estimateFinal = (batch: Message[]) => Math.ceil(bytesOf(batch) / BYTES_PER_TOKEN);
  const estimate = estimateFinal(finalMessages);
  if (estimate > finalLimit) return fail({ kind: "context-exhausted", cause: "estimate", tokens: estimate, context: local.context });

  const first = await requestFinal(finalMessages);
  if (first.ok || first.failure.kind !== "invalid-output") return first;
  const { detail } = first.failure;
  if (detail !== "not-json" && detail !== "schema") return first;

  // Preserve the first refusal if the correction would displace any of the original conversation.
  const corrected = [...finalMessages, plan.correction];
  if (estimateFinal(corrected) > finalLimit) return first;
  deps.onProgress?.({ phase: "refused", reason: detail === "not-json" ? "not valid JSON" : "schema-invalid" });
  stats.correction = true;
  return requestFinal(corrected);

  async function requestFinal(finalMessages: Message[]): Promise<JobOutcome> {
    if (signal.aborted) return fail({ kind: "timeout", timeoutMs: local.timeoutMs });
    where.stage = "final";
    deps.onProgress?.({ phase: "final", elapsedMs: now() - started });
    // `schema` (the default): the server is asked to constrain the answer to the schema. `plain`: the
    // same request without `response_format`; the schema is still in the final message's text, and
    // the answer is validated by invariantly exactly the same way.
    const outcome = await client.post(
      "chat/completions",
      local.finalAnswer === "plain"
        ? { model: local.model, messages: finalMessages, stream: false }
        : {
            model: local.model,
            messages: finalMessages,
            stream: false,
            response_format: { type: "json_schema", json_schema: { name: plan.schemaName, strict: true, schema: plan.schema } },
          },
      signal,
    );
    const classified = classify(outcome, "final", local, lastTokens);
    if (!classified.ok) return { ok: false, failure: classified.failure };
    const { reply } = classified;
    stats.replies += 1;
    if (reply.finishReason === "length") return fail({ kind: "invalid-output", detail: "truncated" });
    // The answer is read from `content`. Only when `content` is missing, not text, or empty after the
    // leading <think> block is stripped, and the server put a non-empty `reasoning_content` beside it,
    // that field is read instead, with exactly the same steps. A non-empty `content` is always the answer,
    // even when it is not JSON; the two fields are never merged.
    const strip = stripThink;
    const content = reply.message.content;
    const reasoning = reply.message.reasoning_content;
    let answer: string;
    if (typeof content === "string" && strip(content).trim() !== "") answer = strip(content);
    else if (typeof reasoning === "string" && reasoning !== "") {
      answer = strip(reasoning);
      deps.onProgress?.({ phase: "final-from-reasoning" });
    } else if (typeof content === "string") answer = strip(content);
    else return fail({ kind: "invalid-output", detail: "not-json" });
    // `plain` only: an answer that is, as a whole, one Markdown code fence is unwrapped (never in `schema`).
    if (local.finalAnswer === "plain") answer = unwrapFence(answer);
    let value: unknown;
    try {
      value = JSON.parse(answer);
    } catch {
      return fail({ kind: "invalid-output", detail: "not-json" });
    }
    if (plan.schemaName === "links") {
      if (!isLinksOutput(value)) return fail({ kind: "invalid-output", detail: "schema" });
      return { ok: true, items: value.links, refused };
    }
    if (!isAgentOutput(value)) return fail({ kind: "invalid-output", detail: "schema" });
    return { ok: true, items: value.candidates, refused };
  }
}

const FENCE_OPEN = /^```(?:json)?[ \t\r]*$/;
const FENCE_CLOSE = /^```[ \t\r]*$/;

/**
 * `--final-answer plain` only (spec, *The agent loop*, step 6): unwrapping, not repair. When the
 * answer, after trimming whitespace at both ends, is exactly one Markdown code fence — its first line
 * is ```` ``` ```` or ```` ```json ````, its last line is ```` ``` ```` (each optionally followed by spaces,
 * tabs or a carriage return), and no line between them starts with ```` ``` ```` — the two fence lines are removed and the
 * lines between them are returned byte for byte. Anything else (prose before or after, two fences, an
 * unclosed fence, a fence inside prose) is returned unchanged, so `JSON.parse` sees it as it came. Nothing
 * inside the fence is changed, added or removed; there is no search and no second attempt.
 */
export function unwrapFence(answer: string): string {
  const lines = answer.trim().split("\n");
  if (lines.length < 2 || !FENCE_OPEN.test(lines[0]!) || !FENCE_CLOSE.test(lines[lines.length - 1]!)) return answer;
  const inner = lines.slice(1, -1);
  if (inner.some((line) => line.startsWith("```"))) return answer;
  return inner.join("\n");
}

/** A tool call as sent back: only id, type and function name and arguments, each bounded. */
function echoCall(call: unknown, turn: number, index: number): { echo: Message; name: unknown; args: unknown; oversized: boolean } {
  const raw = call !== null && typeof call === "object" ? (call as Record<string, unknown>) : {};
  const fn = raw.function !== null && typeof raw.function === "object" ? (raw.function as Record<string, unknown>) : {};
  const id = typeof raw.id === "string" && /^[\w.:-]{1,64}$/.test(raw.id) ? raw.id : `call_${turn}_${index + 1}`;
  const name = typeof fn.name === "string" && /^[\w.-]{1,64}$/.test(fn.name) ? fn.name : "invalid";
  // Some servers send the arguments as an object; they are compared and sent back as JSON text.
  const args = typeof fn.arguments === "string" ? fn.arguments : fn.arguments !== undefined && fn.arguments !== null && typeof fn.arguments === "object" ? JSON.stringify(fn.arguments) : "";
  // Measured as sent back (JSON-escaped), so one assistant message stays within ASSISTANT_MAX_BYTES.
  const oversized = bytesOf(args) - 2 > MAX_ARGUMENT_BYTES;
  return {
    echo: { id, type: "function", function: { name, arguments: oversized || index >= MAX_CALLS_PER_REPLY ? "{}" : args } },
    name: name === "invalid" ? undefined : name,
    args,
    oversized,
  };
}

/** `text` cut so that its JSON form (without quotes) fits in `bytes`, followed by `note`. */
function fitJson(text: string, bytes: number, note: string): string {
  if (bytes < 0) return "";
  if (bytes === 0) return note;
  let cut = cutBytes(text, bytes);
  while (cut !== "" && bytesOf(cut) - 2 > bytes) cut = cutBytes(cut, Math.max(0, bytes - (bytesOf(cut) - 2 - bytes) - 1));
  return `${cut}${note}`;
}

/** `0` success, `1` when the model ran but its output is unusable or it kept making refused calls, `2` everything else. */
export function localExitCodeFor(failure: LocalFailure): 1 | 2 {
  return failure.kind === "invalid-output" || failure.kind === "empty" || failure.kind === "denied-tool" ? 1 : 2;
}

const CLEAN = /[\x00-\x1f\x7f-\x9f؜‎‏‪-‮⁦-⁩]/g;
const clean = (value: string | undefined, max = 300) => {
  const chars = Array.from((value ?? "").replace(CLEAN, ""));
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

/** Why a final answer could not be used, in the words of the failure message. */
function invalidOutputWhy(failure: LocalFailure): string {
  return {
    "too-large": "more than 4 MiB",
    "not-json": "not valid JSON",
    schema: failure.output === "links" ? "does not match the link format" : "does not match the candidate format",
    truncated: "the answer was cut off: the context is full or the server limits the length of a reply",
    shape: "unexpected shape",
  }[failure.detail ?? "schema"];
}

const timeoutWhere = (failure: LocalFailure) =>
  failure.stage === "final" ? "stopped while waiting for the final answer" : failure.stage === "explore" ? `stopped during exploration turn ${failure.turn}` : "the request was stopped";

const formatMinutes = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : ms % 1_000 === 0 ? `${ms / 1_000} s` : `${ms} ms`);

/** Human lines for stderr, written by invariantly; never server text, model text, a tool result or the key. */
export function describeLocalFailure(failure: LocalFailure): string[] {
  const lines = describeFailureLines(failure);
  // Passes mode: the run stopped in a pass; its message names it. Without passes, nothing is added.
  if (failure.pass === undefined) return lines;
  return [...lines, `  The run stopped in pass ${failure.pass.index} of ${failure.pass.of}; no later pass was started, and nothing from earlier passes was used.`];
}

function describeFailureLines(failure: LocalFailure): string[] {
  const at = clean(failure.endpoint) || "the endpoint";
  const nothing = "  Nothing was retried, and no other runner was started.";
  switch (failure.kind) {
    case "ci":
      return [`✖ local runner: not available in CI (CI=${clean(failure.ci, 100)})`, "  Agent commands run only on your machine. In CI, use `invariantly check`, which makes no AI call."];
    case "unsupported-platform":
      return ["✖ local runner: not supported on Windows in this release", "  Use macOS, Linux or WSL."];
    case "bad-options":
      return [`✖ local runner: invalid options — ${clean(failure.reason)}`];
    case "unreachable":
      return [`✖ local runner: nothing answers at ${at} (${clean(failure.code, 40) || "unreachable"})`, "  Start your model server, or check --endpoint.", nothing];
    case "redirect":
      return [`✖ local runner: the server at ${at} answered with a redirect (HTTP ${failure.status}); redirects are never followed`, nothing];
    case "refused-auth":
      return failure.keySent
        ? [`✖ local runner: the server at ${at} refused the key from ${API_KEY_VARIABLE}`, nothing]
        : [`✖ local runner: the server at ${at} wants an API key; set ${API_KEY_VARIABLE}`, nothing];
    case "server-error":
      return [
        `✖ local runner: the server at ${at} answered HTTP ${failure.status}`,
        failure.status === 404
          ? "  Check --model and --endpoint; the base URL usually ends in /v1. Nothing was retried."
          : "  Check --model and the server's own log. Nothing was retried.",
      ];
    case "invalid-response":
      return [
        `✖ local runner: the server at ${at} did not return a usable chat-completion response (${failure.detail === "too-large" ? "more than 4 MiB" : failure.detail === "not-json" ? "not valid JSON" : "unexpected shape"})`,
        "  Nothing from the run was used.",
      ];
    case "context-exhausted": {
      const tokens = failure.tokens === undefined ? "no token count was reported" : `${failure.cause === "estimate" ? "estimated" : "the server reported"} ${failure.tokens} tokens for the last request`;
      const why =
        failure.cause === "length"
          ? "the answer was cut off: the context is full or the server limits the length of a reply"
          : failure.cause === "refused"
            ? "the server refused the request for its length"
            : "the request does not fit the context window";
      return [
        `✖ local runner: the context window is exhausted — ${why} (${tokens}; --context ${failure.context})`,
        "  Give the server a larger context and pass the same value as --context, or analyse a smaller repository. Nothing from the run was used.",
      ];
    }
    case "timeout":
      return [`✖ local runner: no result within ${formatMinutes(failure.timeoutMs ?? DEFAULT_TIMEOUT_MINUTES * 60_000)}; ${timeoutWhere(failure)}.`, nothing];
    case "denied-tool":
      return [
        `✖ local runner: the model made ${MAX_REFUSED} refused tool calls (paths outside the work tree, under .git, through a symbolic link, binary files or invalid calls)`,
        "  The run was stopped. Nothing from it was used or written.",
      ];
    case "invalid-output":
      return [`✖ local runner: the model's answer could not be used (${invalidOutputWhy(failure)})`, "  Nothing from it was used or written."];
    case "empty":
      return ["✖ local runner: the model returned no candidate rules", "  Nothing was written."];
  }
}
