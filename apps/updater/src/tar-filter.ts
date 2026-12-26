/**
 * Leaves out of a tar stream what a backup does not need: the packages of the projects. The links
 * of `node_modules` and of the shared store are rebuilt from the lockfiles, and they are the most
 * of the volume, with the caches of the tools in the home of each project; an archive of them is large, and links in it would point at a store that is not
 * there. Docker's archive call cannot exclude, so the stream is read as it comes (no file of it is
 * kept) and the entries of those folders, with their data, are dropped. Nothing else changes.
 * No dependency: the updater has none.
 */

/** The folders of a project's data a backup does not keep, by their name in any path. */
const CACHES = new Set(["node_modules", ".pnpm-store", ".store-view", ".shared-store"]);

/**
 * The folders a project's system user fills under its own folder, `workspaces/<id>/`: the tools'
 * caches and the pnpm store of its home. Only there, so that no other `.cache` of the volume is lost.
 */
const HOME_CACHES = new Set([".cache", ".local"]);

/**
 * Whether a path of the archive is, or is under, a folder a backup leaves out. The guide's `tar`
 * command (`docs/user/updates.md`) leaves out the same folders: change both together.
 */
export const isCache = (path: string) => {
  const parts = path.split("/");
  if (parts.some((part) => CACHES.has(part))) return true;
  const workspaces = parts.indexOf("workspaces");
  const home = parts[workspaces + 2];
  return workspaces !== -1 && home !== undefined && HOME_CACHES.has(home);
};

const BLOCK = 512;

/** The types of entry that carry no data, whatever their size field says. */
const NO_DATA = new Set(["1", "2", "3", "4", "5", "6"]);

const text = (buffer: Buffer, from: number, length: number) => {
  const part = buffer.subarray(from, from + length);
  const end = part.indexOf(0);
  return part.subarray(0, end === -1 ? length : end).toString("utf8");
};

/** An octal field, or a base-256 one (a high first bit) as tar writes a size beyond 8 GB. */
const number = (buffer: Buffer, from: number, length: number) => {
  if ((buffer[from] ?? 0) & 0x80) {
    let value = (buffer[from] ?? 0) & 0x7f;
    for (let index = 1; index < length; index++) value = value * 256 + (buffer[from + index] ?? 0);
    return value;
  }
  return Number.parseInt(text(buffer, from, length).trim() || "0", 8);
};

/** The records of a pax header: `<length> <key>=<value>\n`, the length counting itself. */
function paxRecords(data: Buffer) {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(at, space).toString(), 10);
    if (!Number.isInteger(length) || length <= 0) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals !== -1) records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
}

/** Reads a stream of buffers by length, without holding more than a chunk and a header. */
class Bytes {
  private readonly source: AsyncIterator<Buffer>;
  private chunk = Buffer.alloc(0);

  constructor(source: AsyncIterable<Buffer>) {
    this.source = source[Symbol.asyncIterator]();
  }

  private async more() {
    const next = await this.source.next();
    if (next.done) return false;
    this.chunk = Buffer.from(next.value);
    return true;
  }

  /** `length` bytes, fewer only at the end of the stream. */
  async read(length: number) {
    const parts: Buffer[] = [];
    let missing = length;
    while (missing > 0) {
      if (this.chunk.length === 0 && !(await this.more())) break;
      const part = this.chunk.subarray(0, missing);
      this.chunk = this.chunk.subarray(part.length);
      parts.push(part);
      missing -= part.length;
    }
    return Buffer.concat(parts);
  }

  /** The next `length` bytes, passed on as they come when `keep`, dropped otherwise. */
  async *pass(length: number, keep: boolean): AsyncGenerator<Buffer> {
    let missing = length;
    while (missing > 0) {
      if (this.chunk.length === 0 && !(await this.more())) throw new Error("The archive is cut");
      const part = this.chunk.subarray(0, missing);
      this.chunk = this.chunk.subarray(part.length);
      missing -= part.length;
      if (keep) yield part;
    }
  }

  /** What is left of the stream. */
  async *rest(): AsyncGenerator<Buffer> {
    if (this.chunk.length > 0) yield this.chunk;
    this.chunk = Buffer.alloc(0);
    while (await this.more()) yield this.chunk;
  }
}

/** The same tar, without the entries (and the data) of the paths `excluded` names. */
export async function* withoutCaches(
  tar: AsyncIterable<Buffer>,
  excluded: (path: string) => boolean = isCache,
): AsyncGenerator<Buffer> {
  const bytes = new Bytes(tar);
  // The headers of an entry that come before its own: pax (`x`) and GNU long names (`L`).
  let before: Buffer[] = [];
  let path: string | undefined;
  let size: number | undefined;
  for (;;) {
    const header = await bytes.read(BLOCK);
    // A stream that ends with no empty block is cut, even at the edge of a header: a backup
    // written short would be taken for a whole one, and could push an older one out.
    if (header.length < BLOCK) throw new Error("The archive is cut");
    if (header.every((byte) => byte === 0)) {
      // The end of the archive: its two empty blocks, and whatever padding follows.
      yield header;
      yield* bytes.rest();
      return;
    }
    const type = String.fromCharCode(header[156] ?? 0);
    const declared = number(header, 124, 12);
    const length = NO_DATA.has(type) ? 0 : (size ?? declared);
    const padded = Math.ceil(length / BLOCK) * BLOCK;
    if (type === "x" || type === "g" || type === "L" || type === "K") {
      const data = await bytes.read(Math.ceil(declared / BLOCK) * BLOCK);
      if (data.length < Math.ceil(declared / BLOCK) * BLOCK) throw new Error("The archive is cut");
      if (type === "g") {
        yield header;
        yield data;
        continue;
      }
      before.push(header, data);
      if (type === "L") {
        path = text(data, 0, declared);
      } else if (type === "K") {
        // The long name of a link's target: held with its entry, kept or dropped with it.
      } else {
        const records = paxRecords(data.subarray(0, declared));
        path = records.get("path") ?? path;
        const bigger = records.get("size");
        if (bigger !== undefined) size = Number.parseInt(bigger, 10);
      }
      continue;
    }
    // The prefix is a ustar field: in the old GNU format the same bytes are times.
    const prefix = text(header, 257, 5) === "ustar" ? text(header, 345, 155) : "";
    const name = path ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
    const keep = !excluded(name);
    if (keep) {
      for (const held of before) yield held;
      yield header;
    }
    before = [];
    path = undefined;
    size = undefined;
    yield* bytes.pass(padded, keep);
  }
}
