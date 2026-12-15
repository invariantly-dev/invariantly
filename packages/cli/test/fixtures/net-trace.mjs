// Preload for the local-runner network tests: `node --import ./net-trace.mjs …`.
// Records every outgoing connection attempt and every name lookup of the traced process, one JSON
// line per call, to the file named by INVARIANTLY_NET_TRACE:
//   { kind: "connect", host, port }   net.Socket.prototype.connect (every TCP connection, also http/https)
//   { kind: "tls", host, port }       tls.connect
//   { kind: "lookup", call, host }    dns.lookup, dns.resolve*, dns.promises.lookup and dns.promises.resolve*
// It sees the traced process only: not native code, not child processes.
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";

const traceFile = process.env.INVARIANTLY_NET_TRACE;
if (!traceFile) throw new Error("net-trace.mjs needs INVARIANTLY_NET_TRACE");
const traceFd = fs.openSync(traceFile, "a");
const record = (entry) => fs.writeSync(traceFd, `${JSON.stringify(entry)}\n`);

/** host and port from any of the shapes `connect` takes, including Node's normalized [options, cb] array. */
const target = (args) => {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (first !== null && typeof first === "object") return { host: first.host ?? (first.path ? `unix:${first.path}` : "localhost"), port: first.port ?? null };
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) return { host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first) };
  if (typeof first === "string") return { host: `unix:${first}`, port: null };
  return { host: "unknown", port: null };
};

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function traced(...args) {
  record({ kind: "connect", ...target(args) });
  return originalConnect.apply(this, args);
};

const originalTls = tls.connect;
tls.connect = function traced(...args) {
  record({ kind: "tls", ...target(args) });
  return originalTls.apply(this, args);
};

const lookups = ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveTxt", "resolveSrv"];
for (const name of lookups) {
  const original = dns[name];
  if (typeof original === "function") {
    dns[name] = function traced(...args) {
      record({ kind: "lookup", call: name, host: String(args[0]) });
      return original.apply(this, args);
    };
  }
  const originalPromise = dns.promises[name];
  if (typeof originalPromise === "function") {
    dns.promises[name] = function traced(...args) {
      record({ kind: "lookup", call: `promises.${name}`, host: String(args[0]) });
      return originalPromise.apply(this, args);
    };
  }
}
syncBuiltinESMExports();
