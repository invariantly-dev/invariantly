import { Agent as HttpAgent, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest, type RequestOptions } from "node:https";
import { isIPv4 } from "node:net";

// The only network code of invariantly (.ai/specs/2026-12-15-local-runner.md, *Network boundary*).
// Used by the `local` runner (local-runner.ts) only; never loaded by the `claude` runner, `check`,
// `validate`, `apply` or `stamp`.
// Promises: INV-30 (only the endpoint, loopback only, no name resolution, no redirect, no proxy,
// one credential from one variable sent only to the endpoint, never retried), INV-11 (the only
// credential read is INVARIANTLY_LOCAL_API_KEY).
// The module exposes no function that takes a URL: the only destination is the parsed `--endpoint`,
// the only paths are the endpoint's path plus a fixed route.

/** The only environment variable this module reads (D36). */
export const API_KEY_VARIABLE = "INVARIANTLY_LOCAL_API_KEY";
/** The `claude` runner's MAX_STDOUT_BYTES: a response body over this aborts the request. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** A parsed, policy-checked `--endpoint`. Every field is invariantly's own data. */
export interface LocalEndpoint {
  protocol: "http:" | "https:";
  /** The literal address connected to; never a name, so no lookup ever happens. */
  address: string;
  port: number;
  /** The `Host` header and, for `https:`, the name checked in the certificate. */
  hostHeader: string;
  servername: string | undefined;
  /** The endpoint's path without a trailing slash, e.g. `/v1`. */
  basePath: string;
  /** The endpoint as the user gave it, for messages (cleaned by the caller before printing). */
  display: string;
}

export type EndpointResult = { ok: true; endpoint: LocalEndpoint } | { ok: false; reason: string };

const CONTROL_OR_SPACE = /[\x00-\x20\x7f-\x9f]/;

/** True for a dotted-decimal IPv4 address in 127.0.0.0/8 (as WHATWG `URL` normalises it). */
function isLoopbackV4(host: string): boolean {
  return isIPv4(host) && host.split(".")[0] === "127";
}

/**
 * Parses `--endpoint` and applies the policy of the spec: `http:` or `https:`, no user name or
 * password, no query, no fragment, and a loopback host: a literal in 127.0.0.0/8, `[::1]`, or the
 * name `localhost` written exactly so (mapped to 127.0.0.1, never resolved). Nothing else is accepted.
 */
export function parseEndpoint(raw: unknown): EndpointResult {
  if (typeof raw !== "string" || raw === "") return { ok: false, reason: "--endpoint needs a URL" };
  if (CONTROL_OR_SPACE.test(raw)) return { ok: false, reason: "--endpoint contains a space or a control character" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "--endpoint is not a valid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "--endpoint must start with http:// or https://" };
  if (url.username !== "" || url.password !== "" || /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(raw)) {
    return { ok: false, reason: "--endpoint must not contain a user name or password" };
  }
  if (raw.includes("?") || raw.includes("#")) return { ok: false, reason: "--endpoint must not contain a query or a fragment" };

  // The host exactly as written (WHATWG lower-cases names and rewrites IPv4 forms).
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(raw)?.[1] ?? "";
  const writtenHost = authority.startsWith("[") ? authority.slice(0, authority.indexOf("]") + 1) : authority.replace(/:\d*$/, "");
  let address: string;
  let servername: string | undefined;
  if (url.hostname === "[::1]") {
    address = "::1";
  } else if (isLoopbackV4(url.hostname)) {
    address = url.hostname;
  } else if (url.hostname === "localhost" && writtenHost === "localhost") {
    address = "127.0.0.1";
    servername = "localhost";
  } else {
    return { ok: false, reason: "--endpoint must be a loopback address (127.0.0.1, [::1] or localhost) in this version" };
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return {
    ok: true,
    endpoint: {
      protocol: url.protocol,
      address,
      port,
      hostHeader: url.host,
      servername,
      basePath: url.pathname.replace(/\/+$/, ""),
      display: raw,
    },
  };
}

export type ApiKeyResult = { ok: true; key: string | undefined } | { ok: false };

/**
 * Reads INVARIANTLY_LOCAL_API_KEY and nothing else. Unset or empty: no key. A value with a control
 * character or a line break, or one Node could not send as a header (outside Latin-1), is refused;
 * the caller names the variable, never the value.
 */
export function readApiKey(env: Record<string, string | undefined>): ApiKeyResult {
  const value = env[API_KEY_VARIABLE];
  if (value === undefined || value === "") return { ok: true, key: undefined };
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f || code > 0xff) return { ok: false };
  }
  return { ok: true, key: value };
}

/** What one request ended with. No variant carries server text except the body of a response. */
export type HttpOutcome =
  | { kind: "response"; status: number; body: Buffer }
  | { kind: "too-large"; status: number }
  | { kind: "unreachable"; code: string }
  | { kind: "aborted" };

/** The fixed routes under the endpoint's path; there is no other way to name a destination. */
export type Route = "chat/completions";

export interface LocalClient {
  /** One POST of `body` as JSON; never retried, never redirected. */
  post(route: Route, body: unknown, signal: AbortSignal): Promise<HttpOutcome>;
  /** Destroys the dedicated agent's sockets. */
  close(): void;
}

/**
 * A client bound to one endpoint, with a dedicated agent created for the run: no keep-alive (one
 * connection per request), no proxy (a dedicated agent is created without `proxyEnv`, so
 * HTTP_PROXY, HTTPS_PROXY, NO_PROXY and NODE_USE_ENV_PROXY have no effect), and no `lookup`
 * (the address is always a literal).
 */
export function createClient(endpoint: LocalEndpoint, key: string | undefined): LocalClient {
  const https = endpoint.protocol === "https:";
  // Node's TLS defaults; certificate verification is never turned off.
  const agent = https ? new HttpsAgent({ keepAlive: false, maxSockets: 1 }) : new HttpAgent({ keepAlive: false, maxSockets: 1 });
  const send = https ? httpsRequest : httpRequest;

  return {
    close: () => agent.destroy(),
    post(route, body, signal) {
      const payload = Buffer.from(JSON.stringify(body), "utf8");
      const headers: OutgoingHttpHeaders = {
        Host: endpoint.hostHeader,
        "Content-Type": "application/json",
        "Content-Length": payload.length,
        Accept: "application/json",
      };
      if (key !== undefined) headers.Authorization = `Bearer ${key}`;
      return new Promise<HttpOutcome>((resolve) => {
        let settled = false;
        let onAbort = () => {};
        const settle = (outcome: HttpOutcome) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(outcome);
        };
        if (signal.aborted) return settle({ kind: "aborted" });
        const req = send({
          host: endpoint.address,
          port: endpoint.port,
          ...(https ? { servername: endpoint.servername } : {}),
          method: "POST",
          path: `${endpoint.basePath}/${route}`,
          headers,
          agent,
          // A literal address needs no lookup; any lookup attempt is refused rather than made.
          lookup: (_host: string, _options: unknown, callback: (error: Error) => void) => callback(Object.assign(new Error("no lookup"), { code: "ENOLOOKUP" })),
        } as unknown as RequestOptions);
        onAbort = () => {
          req.destroy();
          settle({ kind: "aborted" });
        };
        signal.addEventListener("abort", onAbort);
        req.on("error", (error: NodeJS.ErrnoException) => {
          // Only an `E…` code is kept, never Node's or the server's text.
          settle({ kind: "unreachable", code: typeof error.code === "string" && /^E[A-Z_]+$/.test(error.code) ? error.code : "unknown" });
        });
        req.on("response", (res: IncomingMessage) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            // Never followed; `Location` is not read.
            res.resume();
            req.destroy();
            return settle({ kind: "response", status, body: Buffer.alloc(0) });
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              chunks.length = 0;
              req.destroy();
              settle({ kind: "too-large", status });
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => settle({ kind: "response", status, body: Buffer.concat(chunks) }));
          res.on("error", () => settle({ kind: "unreachable", code: "ECONNRESET" }));
        });
        req.end(payload);
      });
    },
  };
}
