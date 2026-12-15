import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createNetServer, type Socket } from "node:net";

// A fake OpenAI-compatible `/v1/chat/completions` server for the local-runner tests: Node `http` on
// loopback, a random port, scripted per test. No model, no network beyond 127.0.0.1.

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  raw: string;
}

export interface Reply {
  status?: number;
  json?: unknown;
  raw?: string | Buffer;
  headers?: Record<string, string>;
  /** Never answer (for timeouts); the socket's close is recorded. */
  hang?: boolean;
}

export type Script = (request: Recorded, index: number) => Reply | Promise<Reply>;

export interface FakeServer {
  port: number;
  /** The base URL, as `--endpoint` takes it. */
  url: string;
  requests: Recorded[];
  connections: () => number;
  closedWhileHanging: () => number;
  close(): Promise<void>;
}

export async function startFakeServer(script: Script): Promise<FakeServer> {
  const requests: Recorded[] = [];
  let connections = 0;
  let closedWhileHanging = 0;
  const sockets = new Set<Socket>();
  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown;
    try {
      body = raw === "" ? undefined : JSON.parse(raw);
    } catch {
      body = undefined;
    }
    const recorded: Recorded = { method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body, raw };
    requests.push(recorded);
    const reply = await script(recorded, requests.length - 1);
    if (reply.hang) {
      req.socket.on("close", () => {
        closedWhileHanging += 1;
      });
      return;
    }
    const payload = reply.raw !== undefined ? reply.raw : JSON.stringify(reply.json ?? {});
    res.writeHead(reply.status ?? 200, { "Content-Type": "application/json", ...(reply.headers ?? {}) });
    res.end(payload);
  });
  server.on("connection", (socket: Socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    connections: () => connections,
    closedWhileHanging: () => closedWhileHanging,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A TCP listener that only counts connections (a "second server" or a proxy that must see nothing). */
export async function startRecorder(): Promise<{ port: number; url: string; connections: () => number; close(): Promise<void> }> {
  let connections = 0;
  const server = createNetServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { port, url: `http://127.0.0.1:${port}`, connections: () => connections, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** A port nothing listens on: bound, then released. */
export async function closedPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

let callCounter = 0;
/** A reply whose message asks for these tool calls. */
export function toolCalls(calls: Array<{ name: string; args: unknown; id?: string }>, extra: { finish?: string; promptTokens?: number; content?: string; reasoning?: string } = {}): Reply {
  return {
    json: {
      id: "chatcmpl-test",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: extra.finish ?? "tool_calls",
          message: {
            role: "assistant",
            content: extra.content ?? null,
            ...(extra.reasoning !== undefined ? { reasoning_content: extra.reasoning } : {}),
            tool_calls: calls.map((call) => ({
              id: call.id ?? `call_${++callCounter}`,
              type: "function",
              function: { name: call.name, arguments: typeof call.args === "string" ? call.args : JSON.stringify(call.args) },
            })),
          },
        },
      ],
      ...(extra.promptTokens !== undefined ? { usage: { prompt_tokens: extra.promptTokens, completion_tokens: 10, total_tokens: extra.promptTokens + 10 } } : {}),
    },
  };
}

/** A reply with text content and no tool calls. */
export function text(content: string, extra: { finish?: string; promptTokens?: number; reasoning?: string } = {}): Reply {
  return {
    json: {
      id: "chatcmpl-test",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: extra.finish ?? "stop",
          message: { role: "assistant", content, ...(extra.reasoning !== undefined ? { reasoning_content: extra.reasoning } : {}) },
        },
      ],
      ...(extra.promptTokens !== undefined ? { usage: { prompt_tokens: extra.promptTokens, completion_tokens: 10, total_tokens: extra.promptTokens + 10 } } : {}),
    },
  };
}

export const CANDIDATE = {
  statement: "Refunds never exceed the original charge.",
  source: "README.md",
  sourceKind: "documented",
  evidence: ["README.md:1 # demo"],
  rationale: "A refund above the charge loses money.",
  lens: "money",
};

/** A valid final answer with one candidate. */
export const finalAnswer = (candidates: unknown[] = [CANDIDATE]) => text(JSON.stringify({ candidates }));

/** True when the request is the final turn: no tools, a response_format. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const isFinal = (request: Recorded) => request.body !== undefined && !("tools" in request.body) && "response_format" in (request.body as any);
