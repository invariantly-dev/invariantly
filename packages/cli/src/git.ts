// A minimal, read-only reader for SHA-1 git repositories (spec 2026-12-06-check-base-contract-change).
// It never spawns git, never writes a file and never fetches: every file is opened for reading only.
// Anything it does not understand (reftable, SHA-256, pack index v1, a multi-pack-index without
// `.idx` files, a missing object) is a GitError, so callers fail closed.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { inflateSync } from "node:zlib";

/** Every unsupported or missing case; the message names the reason. */
export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

/** A located repository. `root` is the work-tree root. */
export interface Repo {
  gitDir: string;
  commonDir: string;
  root: string;
}

type ObjectType = "commit" | "tree" | "blob" | "tag";
interface GitObject {
  type: ObjectType;
  data: Buffer;
}

interface Pack {
  packPath: string;
  idxPath: string;
  index?: PackIndex;
}
interface PackIndex {
  fanout: Uint32Array;
  count: number;
  names: Buffer;
  offsets: number[];
  /** Every entry offset, ascending, then the offset of the pack trailer. */
  sorted?: Float64Array;
  packSize: number;
}
interface State {
  objectDirs?: Promise<string[]>;
  packs?: Promise<Pack[]>;
  shallow?: Promise<Set<string>>;
  cache: Map<string, GitObject>;
}

const HEX40 = /^[0-9a-f]{40}$/;
const CACHE_LIMIT = 4096;
const states = new WeakMap<Repo, State>();

const state = (repo: Repo): State => {
  let s = states.get(repo);
  if (!s) {
    s = { cache: new Map() };
    states.set(repo, s);
  }
  return s;
};

const code = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;

/** Reads a file, or undefined when it (or a directory on its path) does not exist. */
const readOptional = async (path: string): Promise<Buffer | undefined> => {
  try {
    return await readFile(path);
  } catch (err) {
    const c = code(err);
    if (c === "ENOENT" || c === "ENOTDIR" || c === "EISDIR") return undefined;
    throw new GitError(`cannot read ${path}: ${(err as Error).message}`);
  }
};

const kind = async (path: string): Promise<"dir" | "file" | undefined> => {
  try {
    const s = await stat(path);
    return s.isDirectory() ? "dir" : s.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------------------------
// Repository discovery and configuration
// ---------------------------------------------------------------------------------------------

/** Parses the git config entries that matter here: `section.key` (lower-case) → value. */
const parseConfig = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\](.*)$/.exec(line);
    if (header) {
      // A subsection (`[remote "origin"]`) never holds `core` or `extensions` keys we read.
      section = /"/.test(line) ? `${header[1]!.toLowerCase()}."` : header[1]!.toLowerCase();
      const rest = header[2]!.trim();
      if (rest === "" || rest.startsWith("#") || rest.startsWith(";")) continue;
      parseEntry(rest, section, out);
      continue;
    }
    parseEntry(line, section, out);
  }
  return out;
};

const parseEntry = (line: string, section: string, out: Map<string, string>) => {
  const m = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
  if (!m) return;
  let value = (m[2] ?? "true").replace(/\s+[#;].*$/, "").trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
  out.set(`${section}.${m[1]!.toLowerCase()}`, value);
};

const KNOWN_EXTENSIONS = new Set(["noop", "noop-v1", "preciousobjects", "partialclone", "worktreeconfig", "objectformat", "refstorage", "relativeworktrees"]);

const checkConfig = async (commonDir: string) => {
  const text = await readOptional(join(commonDir, "config"));
  if (!text) return;
  const config = parseConfig(text.toString("utf8"));
  const refStorage = config.get("extensions.refstorage");
  if (refStorage !== undefined && refStorage.toLowerCase() !== "files")
    throw new GitError(`unsupported repository: extensions.refStorage = ${refStorage} (reftable is not supported)`);
  const objectFormat = config.get("extensions.objectformat");
  if (objectFormat !== undefined && objectFormat.toLowerCase() !== "sha1")
    throw new GitError(`unsupported repository: extensions.objectFormat = ${objectFormat} (only SHA-1 is supported)`);
  const version = Number(config.get("core.repositoryformatversion") ?? "0");
  if (!(version === 0 || version === 1))
    throw new GitError(`unsupported repository: core.repositoryformatversion = ${config.get("core.repositoryformatversion")}`);
  if (version === 1)
    for (const key of config.keys())
      if (key.startsWith("extensions.") && !KNOWN_EXTENSIONS.has(key.slice("extensions.".length)))
        throw new GitError(`unsupported repository: unknown extension ${key}`);
};

/** Finds the repository that contains `startDir`, searching upwards. */
export async function openRepo(startDir: string): Promise<Repo> {
  let dir = resolve(startDir);
  for (;;) {
    const dotGit = join(dir, ".git");
    const k = await kind(dotGit);
    let gitDir: string | undefined;
    if (k === "dir") gitDir = dotGit;
    else if (k === "file") {
      const text = (await readOptional(dotGit))?.toString("utf8") ?? "";
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
      if (!m) throw new GitError(`${dotGit} is not a valid gitdir file`);
      gitDir = resolve(dir, m[1]!);
      if ((await kind(gitDir)) !== "dir") throw new GitError(`${dotGit} points to a missing git directory ${gitDir}`);
    }
    if (gitDir !== undefined) {
      const common = (await readOptional(join(gitDir, "commondir")))?.toString("utf8").trim();
      const commonDir = common ? resolve(gitDir, common) : gitDir;
      if ((await kind(join(commonDir, "objects"))) !== "dir") throw new GitError(`${gitDir} is not a git directory (no objects/)`);
      await checkConfig(commonDir);
      return { gitDir, commonDir, root: dir };
    }
    const parent = dirname(dir);
    if (parent === dir) throw new GitError(`no git repository found at or above ${resolve(startDir)}`);
    dir = parent;
  }
}

// ---------------------------------------------------------------------------------------------
// Refs
// ---------------------------------------------------------------------------------------------

/** Conservative ref-name check: also guarantees the name cannot leave the git directory. */
const validRefName = (name: string) =>
  name.length > 0 &&
  !name.startsWith("-") &&
  !name.startsWith("/") &&
  !name.endsWith("/") &&
  !name.endsWith(".") &&
  !name.endsWith(".lock") &&
  !name.includes("..") &&
  !name.includes("//") &&
  !name.includes("@{") &&
  !name.split("/").some((part) => part.startsWith(".")) &&
  !/[\x00-\x20~^:?*[\\\x7f]/.test(name);

/** Per-worktree refs live in the worktree's git dir; the rest in the common dir. */
const refDir = (repo: Repo, name: string) =>
  !name.startsWith("refs/") || /^refs\/(worktree|bisect|rewritten)\//.test(name) ? repo.gitDir : repo.commonDir;

const readPackedRefs = async (repo: Repo): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  const text = (await readOptional(join(repo.commonDir, "packed-refs")))?.toString("utf8");
  if (!text) return out;
  for (const line of text.split(/\r?\n/)) {
    if (line === "" || line.startsWith("#") || line.startsWith("^")) continue;
    const m = /^([0-9a-f]{40}) (.+)$/.exec(line);
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
};

type RawRef = { id: string } | { symbolic: string };

const readRawRef = async (repo: Repo, name: string, packed: () => Promise<Map<string, string>>): Promise<RawRef | undefined> => {
  const file = await readOptional(join(refDir(repo, name), name));
  if (file) {
    const text = file.toString("utf8");
    const sym = /^ref:\s*(\S+)/.exec(text);
    if (sym) return { symbolic: sym[1]! };
    const id = /^([0-9a-f]{40})/.exec(text);
    if (id) return { id: id[1]! };
    throw new GitError(`ref ${name} is not readable (unexpected content)`);
  }
  if (name.startsWith("refs/")) {
    const id = (await packed()).get(name);
    if (id) return { id };
  }
  return undefined;
};

/** Follows a ref to an object id; undefined when it (or the ref it points to) does not exist. */
const followRef = async (repo: Repo, name: string, packed: () => Promise<Map<string, string>>): Promise<string | undefined> => {
  let current = name;
  for (let depth = 0; depth < 10; depth++) {
    if (!validRefName(current)) throw new GitError(`invalid ref name: ${current}`);
    const raw = await readRawRef(repo, current, packed);
    if (!raw) return undefined;
    if ("id" in raw) return raw.id;
    current = raw.symbolic;
  }
  throw new GitError(`ref ${name}: symbolic ref chain is too deep`);
};

/** Peels tags until it reaches a commit. */
const peelToCommit = async (repo: Repo, id: string, ref: string): Promise<string> => {
  let current = id;
  for (let depth = 0; depth < 20; depth++) {
    const obj = await readObject(repo, current);
    if (obj.type === "commit") return current;
    if (obj.type !== "tag") throw new GitError(`${ref} is not a commit (it names a ${obj.type})`);
    const m = /^object ([0-9a-f]{40})$/m.exec(obj.data.toString("utf8"));
    if (!m) throw new GitError(`tag ${current} has no object line`);
    current = m[1]!;
  }
  throw new GitError(`${ref}: tag chain is too deep`);
};

/** Resolves a ref (or a full 40-hex id) to a commit id, in git's documented order. */
export async function resolveRef(repo: Repo, ref: string): Promise<string> {
  if (HEX40.test(ref)) return peelToCommit(repo, ref, ref);
  if (!validRefName(ref)) throw new GitError(`invalid ref name: ${ref}`);
  let packedCache: Promise<Map<string, string>> | undefined;
  const packed = () => (packedCache ??= readPackedRefs(repo));
  if (ref === "HEAD") {
    const raw = await readRawRef(repo, "HEAD", packed);
    if (!raw) throw new GitError(`HEAD not found in ${repo.gitDir}`);
    const id = "id" in raw ? raw.id : await followRef(repo, raw.symbolic, packed);
    if (!id) throw new GitError(`HEAD is unborn: ${"symbolic" in raw ? raw.symbolic : "HEAD"} has no commit yet`);
    return peelToCommit(repo, id, "HEAD");
  }
  const candidates = [
    // `$GIT_DIR/<ref>` only for pseudo-refs (HEAD, ORIG_HEAD, FETCH_HEAD, …) and full names.
    ...(/^[A-Z][A-Z0-9_]*$/.test(ref) || ref.startsWith("refs/") ? [ref] : []),
    `refs/${ref}`,
    `refs/tags/${ref}`,
    `refs/heads/${ref}`,
    `refs/remotes/${ref}`,
    `refs/remotes/${ref}/HEAD`,
  ];
  for (const name of candidates) {
    if (!validRefName(name)) continue;
    const id = await followRef(repo, name, packed);
    if (id) return peelToCommit(repo, id, ref);
  }
  throw new GitError(`ref not found: ${ref}`);
}

// ---------------------------------------------------------------------------------------------
// Objects: loose, packs (v2 .idx, OFS_DELTA, REF_DELTA), alternates
// ---------------------------------------------------------------------------------------------

const objectDirs = (repo: Repo): Promise<string[]> => {
  const s = state(repo);
  return (s.objectDirs ??= (async () => {
    const dirs: string[] = [];
    const visit = async (dir: string, depth: number) => {
      if (dirs.includes(dir)) return;
      if (depth > 5) throw new GitError(`objects/info/alternates nests too deeply at ${dir}`);
      if ((await kind(dir)) !== "dir") {
        if (depth === 0) throw new GitError(`object directory not found: ${dir}`);
        throw new GitError(`alternate object directory not found: ${dir}`);
      }
      dirs.push(dir);
      const text = (await readOptional(join(dir, "info", "alternates")))?.toString("utf8");
      if (!text) return;
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#")) continue;
        if (line.startsWith('"')) throw new GitError(`unsupported quoted path in ${join(dir, "info", "alternates")}`);
        await visit(isAbsolute(line) ? resolve(line) : resolve(dir, line), depth + 1);
      }
    };
    await visit(join(repo.commonDir, "objects"), 0);
    return dirs;
  })());
};

const listPacks = (repo: Repo): Promise<Pack[]> => {
  const s = state(repo);
  return (s.packs ??= (async () => {
    const packs: Pack[] = [];
    for (const dir of await objectDirs(repo)) {
      const packDir = join(dir, "pack");
      let names: string[];
      try {
        names = await readdir(packDir);
      } catch {
        continue;
      }
      const idx = new Set(names.filter((n) => n.endsWith(".idx")));
      for (const name of names.filter((n) => n.endsWith(".pack")).sort()) {
        const base = name.slice(0, -".pack".length);
        if (!idx.has(`${base}.idx`)) {
          const midx = names.includes("multi-pack-index") ? " (a multi-pack-index without .idx files is not supported)" : "";
          throw new GitError(`pack ${join(packDir, name)} has no .idx${midx}`);
        }
        packs.push({ packPath: join(packDir, name), idxPath: join(packDir, `${base}.idx`) });
      }
    }
    return packs;
  })());
};

const loadIndex = async (pack: Pack): Promise<PackIndex> => {
  if (pack.index) return pack.index;
  const buf = await readOptional(pack.idxPath);
  if (!buf) throw new GitError(`pack index missing: ${pack.idxPath}`);
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0xff744f63)
    throw new GitError(`unsupported pack index v1: ${pack.idxPath} (only v2 is supported)`);
  const version = buf.readUInt32BE(4);
  if (version !== 2) throw new GitError(`unsupported pack index version ${version}: ${pack.idxPath}`);
  const fanout = new Uint32Array(256);
  for (let i = 0; i < 256; i++) fanout[i] = buf.readUInt32BE(8 + i * 4);
  const count = fanout[255]!;
  const namesAt = 8 + 256 * 4;
  const offsetsAt = namesAt + count * 20 + count * 4;
  const largeAt = offsetsAt + count * 4;
  if (buf.length < largeAt + 40) throw new GitError(`pack index is truncated: ${pack.idxPath}`);
  const offsets: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = buf.readUInt32BE(offsetsAt + i * 4);
    if (o & 0x80000000) {
      const at = largeAt + (o & 0x7fffffff) * 8;
      if (at + 8 > buf.length - 40) throw new GitError(`pack index is truncated: ${pack.idxPath}`);
      offsets[i] = Number(buf.readBigUInt64BE(at));
    } else offsets[i] = o;
  }
  let packSize: number;
  try {
    packSize = (await stat(pack.packPath)).size;
  } catch {
    throw new GitError(`pack file missing: ${pack.packPath}`);
  }
  pack.index = { fanout, count, names: buf.subarray(namesAt, namesAt + count * 20), offsets, packSize };
  return pack.index;
};

const findInIndex = (index: PackIndex, id: Buffer): number | undefined => {
  const first = id[0]!;
  let lo = first === 0 ? 0 : index.fanout[first - 1]!;
  let hi = index.fanout[first]!;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = index.names.compare(id, 0, 20, mid * 20, mid * 20 + 20);
    if (cmp === 0) return index.offsets[mid];
    if (cmp < 0) lo = mid + 1;
    else hi = mid;
  }
  return undefined;
};

/** The offset where the entry at `offset` ends: the next entry, or the pack trailer. */
const entryEnd = (index: PackIndex, offset: number): number => {
  if (!index.sorted) {
    const sorted = new Float64Array(index.count + 1);
    for (let i = 0; i < index.count; i++) sorted[i] = index.offsets[i]!;
    sorted[index.count] = index.packSize - 20;
    sorted.sort();
    index.sorted = sorted;
  }
  const s = index.sorted;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (s[mid]! <= offset) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= s.length) throw new GitError("pack entry offset is out of range");
  return s[lo]!;
};

/** Largest object the reader materializes (1 GiB); a larger one fails closed. */
const MAX_OBJECT_SIZE = 2 ** 30;
/** Longest delta chain followed across OFS_DELTA and REF_DELTA links; a cycle hits it and fails closed. */
const MAX_DELTA_DEPTH = 10000;

const TYPES: Record<number, ObjectType> = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };

const inflate = (data: Buffer, expected: number, what: string): Buffer => {
  let out: Buffer;
  try {
    // Never inflate more than the header promises: a crafted object cannot grow without bound.
    out = inflateSync(data, { maxOutputLength: Math.max(1, Math.min(expected + 1, MAX_OBJECT_SIZE)) });
  } catch (err) {
    throw new GitError(`cannot inflate ${what}: ${(err as Error).message}`);
  }
  if (out.length !== expected) throw new GitError(`corrupt ${what}: size ${out.length}, expected ${expected}`);
  return out;
};

const applyDelta = (base: Buffer, delta: Buffer, what: string): Buffer => {
  let pos = 0;
  const varint = () => {
    let value = 0;
    let shift = 0;
    let c: number;
    do {
      if (pos >= delta.length) throw new GitError(`corrupt delta in ${what}`);
      c = delta[pos++]!;
      value += (c & 0x7f) * 2 ** shift;
      shift += 7;
    } while (c & 0x80);
    return value;
  };
  if (varint() !== base.length) throw new GitError(`corrupt delta in ${what}: base size mismatch`);
  const size = varint();
  if (size > MAX_OBJECT_SIZE) throw new GitError(`delta in ${what} claims ${size} bytes, more than the ${MAX_OBJECT_SIZE} supported`);
  const out = Buffer.allocUnsafe(size);
  let o = 0;
  while (pos < delta.length) {
    const op = delta[pos++]!;
    if (op & 0x80) {
      let off = 0;
      let len = 0;
      for (let i = 0; i < 4; i++) if (op & (1 << i)) off += delta[pos++]! * 2 ** (8 * i);
      for (let i = 0; i < 3; i++) if (op & (1 << (4 + i))) len += delta[pos++]! * 2 ** (8 * i);
      if (len === 0) len = 0x10000;
      if (off + len > base.length || o + len > size) throw new GitError(`corrupt delta in ${what}: copy out of range`);
      base.copy(out, o, off, off + len);
      o += len;
    } else if (op > 0) {
      if (pos + op > delta.length || o + op > size) throw new GitError(`corrupt delta in ${what}: insert out of range`);
      delta.copy(out, o, pos, pos + op);
      pos += op;
      o += op;
    } else throw new GitError(`corrupt delta in ${what}: reserved opcode 0`);
  }
  if (o !== size) throw new GitError(`corrupt delta in ${what}: result size mismatch`);
  return out;
};

const readPacked = async (
  repo: Repo, pack: Pack, index: PackIndex, startOffset: number, startDepth: number, chain: Set<string>,
): Promise<GitObject> => {
  const fh = await open(pack.packPath, "r");
  try {
    const at = async (offset: number, depth: number): Promise<GitObject> => {
      if (depth > MAX_DELTA_DEPTH) throw new GitError(`delta chain too deep (or a delta cycle) in ${pack.packPath}`);
      const end = entryEnd(index, offset);
      const buf = Buffer.allocUnsafe(end - offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      if (bytesRead !== buf.length) throw new GitError(`pack ${pack.packPath} is truncated`);
      let pos = 0;
      let c = buf[pos++]!;
      const typeNo = (c >> 4) & 7;
      let size = c & 0x0f;
      let shift = 4;
      while (c & 0x80) {
        c = buf[pos++]!;
        size += (c & 0x7f) * 2 ** shift;
        shift += 7;
      }
      const what = `object at ${offset} in ${pack.packPath}`;
      const type = TYPES[typeNo];
      if (type) return { type, data: inflate(buf.subarray(pos), size, what) };
      if (typeNo === 6) {
        c = buf[pos++]!;
        let rel = c & 0x7f;
        while (c & 0x80) {
          c = buf[pos++]!;
          rel = (rel + 1) * 128 + (c & 0x7f);
        }
        const baseOffset = offset - rel;
        if (baseOffset < 12 || baseOffset >= offset) throw new GitError(`corrupt OFS_DELTA base in ${what}`);
        const base = await at(baseOffset, depth + 1);
        return { type: base.type, data: applyDelta(base.data, inflate(buf.subarray(pos), size, what), what) };
      }
      if (typeNo === 7) {
        const baseId = buf.subarray(pos, pos + 20).toString("hex");
        pos += 20;
        const base = await readObject(repo, baseId, depth + 1, chain);
        return { type: base.type, data: applyDelta(base.data, inflate(buf.subarray(pos), size, what), what) };
      }
      throw new GitError(`unknown object type ${typeNo} in ${what}`);
    };
    return await at(startOffset, startDepth);
  } finally {
    await fh.close();
  }
};

const readLoose = async (dir: string, id: string): Promise<GitObject | undefined> => {
  const file = await readOptional(join(dir, id.slice(0, 2), id.slice(2)));
  if (!file) return undefined;
  let raw: Buffer;
  try {
    raw = inflateSync(file, { maxOutputLength: MAX_OBJECT_SIZE + 64 });
  } catch (err) {
    throw new GitError(`cannot inflate loose object ${id}: ${(err as Error).message}`);
  }
  const nul = raw.indexOf(0);
  const m = nul > 0 ? /^(commit|tree|blob|tag) (\d+)$/.exec(raw.subarray(0, nul).toString("latin1")) : null;
  if (!m) throw new GitError(`corrupt loose object ${id}: bad header`);
  const data = raw.subarray(nul + 1);
  if (data.length !== Number(m[2])) throw new GitError(`corrupt loose object ${id}: size mismatch`);
  return { type: m[1] as ObjectType, data };
};

/** `chain` holds the ids being resolved through REF_DELTA links, so a delta cycle fails at once. */
const readObject = async (repo: Repo, id: string, depth = 0, chain = new Set<string>()): Promise<GitObject> => {
  if (!HEX40.test(id)) throw new GitError(`invalid object id: ${id}`);
  const s = state(repo);
  const hit = s.cache.get(id);
  if (hit) return hit;
  if (chain.has(id)) throw new GitError(`delta cycle at object ${id}`);
  chain.add(id);
  let obj: GitObject | undefined;
  const bin = Buffer.from(id, "hex");
  for (const pack of await listPacks(repo)) {
    const index = await loadIndex(pack);
    const offset = findInIndex(index, bin);
    if (offset !== undefined) {
      obj = await readPacked(repo, pack, index, offset, depth, chain);
      break;
    }
  }
  if (!obj)
    for (const dir of await objectDirs(repo)) {
      obj = await readLoose(dir, id);
      if (obj) break;
    }
  if (!obj) throw new GitError(`object not found: ${id} (it is never fetched)`);
  if (s.cache.size >= CACHE_LIMIT) s.cache.delete(s.cache.keys().next().value!);
  s.cache.set(id, obj);
  return obj;
};

const readTyped = async (repo: Repo, id: string, type: ObjectType): Promise<Buffer> => {
  const obj = await readObject(repo, id);
  if (obj.type !== type) throw new GitError(`object ${id} is a ${obj.type}, not a ${type}`);
  return obj.data;
};

// ---------------------------------------------------------------------------------------------
// Commits, history, trees and blobs
// ---------------------------------------------------------------------------------------------

const parseCommit = (data: Buffer, id: string) => {
  const end = data.indexOf("\n\n");
  const header = data.subarray(0, end < 0 ? data.length : end).toString("utf8");
  let tree: string | undefined;
  const parents: string[] = [];
  let time = 0;
  for (const line of header.split("\n")) {
    if (line.startsWith("tree ")) tree ??= line.slice(5);
    else if (line.startsWith("parent ")) parents.push(line.slice(7));
    else if (line.startsWith("committer ")) time = Number(/ (\d+) [+-]\d{4}$/.exec(line)?.[1] ?? 0);
  }
  if (!tree || !HEX40.test(tree) || parents.some((p) => !HEX40.test(p))) throw new GitError(`corrupt commit ${id}`);
  return { tree, parents, time };
};

/** Reads a commit's tree and parents. */
export async function readCommit(repo: Repo, id: string): Promise<{ tree: string; parents: string[] }> {
  const { tree, parents } = parseCommit(await readTyped(repo, id, "commit"), id);
  return { tree, parents };
}

/** A commit's committer time, in seconds since the epoch (0 when the committer line carries none). */
export async function readCommitTime(repo: Repo, id: string): Promise<number> {
  return parseCommit(await readTyped(repo, id, "commit"), id).time;
}

const shallowSet = (repo: Repo): Promise<Set<string>> => {
  const s = state(repo);
  return (s.shallow ??= (async () => {
    const text = (await readOptional(join(repo.commonDir, "shallow")))?.toString("utf8") ?? "";
    return new Set(text.split(/\r?\n/).filter((l) => HEX40.test(l)));
  })());
};

/** Every ancestor of `start` (inclusive), not following the parents of shallow commits. */
const ancestors = async (repo: Repo, start: string, shallow: Set<string>) => {
  const seen = new Map<string, { parents: string[]; time: number }>();
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (seen.has(id)) continue;
    let commit: { parents: string[]; time: number };
    try {
      commit = parseCommit(await readTyped(repo, id, "commit"), id);
    } catch (err) {
      if (id !== start && err instanceof GitError && err.message.startsWith("object not found"))
        throw new GitError(`merge base not found: commit ${id} is missing (shallow or incomplete history)`);
      throw err;
    }
    const parents = shallow.has(id) ? [] : commit.parents;
    seen.set(id, { parents, time: commit.time });
    for (const p of parents) if (!seen.has(p)) queue.push(p);
  }
  return seen;
};

/**
 * A best common ancestor of two commits (breadth-first over parents). When several exist
 * (criss-cross merges) the one with the newest committer date wins, ties broken by id.
 */
export async function mergeBase(repo: Repo, a: string, b: string): Promise<string> {
  const shallow = await shallowSet(repo);
  const fromA = await ancestors(repo, a, shallow);
  const fromB = await ancestors(repo, b, shallow);
  const common = new Map<string, { parents: string[]; time: number }>();
  for (const [id, c] of fromB) if (fromA.has(id)) common.set(id, c);
  // The common set is closed under ancestry, so a common commit is redundant exactly when it is
  // a parent of another common commit.
  const redundant = new Set<string>();
  for (const c of common.values()) for (const p of c.parents) redundant.add(p);
  const best = [...common].filter(([id]) => !redundant.has(id));
  if (best.length === 0) throw new GitError(`merge base not found for ${a} and ${b}`);
  best.sort(([ia, ca], [ib, cb]) => cb.time - ca.time || (ia < ib ? -1 : ia > ib ? 1 : 0));
  return best[0]![0];
}

interface Entry {
  mode: string;
  name: string;
  id: string;
}

const readTree = async (repo: Repo, id: string): Promise<Entry[]> => {
  const data = await readTyped(repo, id, "tree");
  const entries: Entry[] = [];
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    const nul = data.indexOf(0, space + 1);
    if (space < 0 || nul < 0 || nul + 21 > data.length) throw new GitError(`corrupt tree ${id}`);
    entries.push({
      mode: data.subarray(pos, space).toString("latin1"),
      name: data.subarray(space + 1, nul).toString("utf8"),
      id: data.subarray(nul + 1, nul + 21).toString("hex"),
    });
    pos = nul + 21;
  }
  return entries;
};

const isTree = (mode: string) => mode === "40000" || mode === "040000";

/** Every non-tree path under a tree (gitlinks are listed as a path, never entered). */
const allPaths = async (repo: Repo, id: string, prefix: string, out: string[]) => {
  for (const e of await readTree(repo, id)) {
    const path = `${prefix}${e.name}`;
    if (isTree(e.mode)) await allPaths(repo, e.id, `${path}/`, out);
    else out.push(path);
  }
};

/**
 * Sorted repo-relative paths of every added, removed or modified non-tree entry between two
 * trees. Compares entry id and mode; no rename detection.
 */
export async function diffTrees(repo: Repo, a: string, b: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (ta: string | undefined, tb: string | undefined, prefix: string) => {
    if (ta === tb) return;
    const ea = new Map((ta ? await readTree(repo, ta) : []).map((e) => [e.name, e]));
    const eb = new Map((tb ? await readTree(repo, tb) : []).map((e) => [e.name, e]));
    for (const name of new Set([...ea.keys(), ...eb.keys()])) {
      const x = ea.get(name);
      const y = eb.get(name);
      const path = `${prefix}${name}`;
      if (x && y && x.id === y.id && x.mode === y.mode) continue;
      const xTree = x !== undefined && isTree(x.mode);
      const yTree = y !== undefined && isTree(y.mode);
      if (xTree || yTree) await walk(xTree ? x.id : undefined, yTree ? y.id : undefined, `${path}/`);
      if ((x && !xTree) || (y && !yTree)) out.push(path);
    }
  };
  await walk(a, b, "");
  return out.sort();
}

/** Lists directories and regular files below a committed directory, relative to it. */
export async function listTreePaths(
  repo: Repo,
  treeId: string,
  directory: string,
  descend: (name: string) => boolean,
): Promise<Set<string>> {
  let subtree = treeId;
  for (const part of directory.split("/").filter(Boolean)) {
    const entry = (await readTree(repo, subtree)).find((candidate) => candidate.name === part && isTree(candidate.mode));
    if (!entry) return new Set();
    subtree = entry.id;
  }

  const paths = new Set<string>();
  const walk = async (tree: string, prefix: string): Promise<void> => {
    for (const entry of await readTree(repo, tree)) {
      const path = prefix + entry.name;
      if (isTree(entry.mode) && descend(entry.name)) {
        paths.add(path);
        await walk(entry.id, path + "/");
      } else if (entry.mode === "100644" || entry.mode === "100755") {
        paths.add(path);
      }
    }
  };
  await walk(subtree, "");
  return paths;
}

/**
 * The content of the blob at `path` ("/"-separated) in a tree, or undefined when the path is
 * absent there or is not a blob (a tree or a gitlink). A symlink's blob is its target text.
 */
export async function readBlob(repo: Repo, treeId: string, path: string): Promise<Buffer | undefined> {
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new GitError(`invalid path: ${path}`);
  let tree = treeId;
  for (let i = 0; i < parts.length; i++) {
    const entry = (await readTree(repo, tree)).find((e) => e.name === parts[i]);
    if (!entry) return undefined;
    if (i < parts.length - 1) {
      if (!isTree(entry.mode)) return undefined;
      tree = entry.id;
    } else {
      if (isTree(entry.mode) || entry.mode === "160000") return undefined;
      return Buffer.from(await readTyped(repo, entry.id, "blob"));
    }
  }
  return undefined;
}
