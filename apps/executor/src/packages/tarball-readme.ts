import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

/**
 * The readme of a version read from its archive (#1897), for the packages whose document at the
 * registry gives none (`next`, `vite`, `prisma`). An npm archive is a gzipped tar whose files are
 * sorted, and `package/README.md` comes before the folders in lower case, so the read stops at it,
 * long before the end of a large archive. Bounded on both sides: what is downloaded, what it
 * expands to, and the readme itself. A tar is read by hand (512-byte headers) rather than by a
 * dependency: only the name, the size and the kind of each entry are needed.
 */
const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
const MAX_README_BYTES = 200_000;
const README_NAME = /^package\/readme(?:\.(?:md|markdown|txt))?$/i;
const BLOCK = 512;

/** The text of a field of a tar header: up to the first NUL. */
function field(header: Buffer, start: number, end: number) {
  const slice = header.subarray(start, end);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString("utf8");
}

export async function readmeOfTarball(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const input = Readable.fromWeb(body as import("node:stream/web").ReadableStream);
  const gunzip = createGunzip();
  let downloaded = 0;
  input.on("data", (chunk: Buffer) => {
    downloaded += chunk.length;
    if (downloaded > MAX_DOWNLOAD_BYTES) input.destroy(new Error("The archive is too large"));
  });
  input.on("error", (error) => gunzip.destroy(error));
  input.pipe(gunzip);
  let expanded = 0;
  let pending = Buffer.alloc(0);
  // What the entry being read still needs: bytes to drop, or bytes of the readme to keep.
  let skip = 0;
  let keeping: { left: number; parts: Buffer[] } | null = null;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      expanded += chunk.length;
      if (expanded > MAX_EXPANDED_BYTES) return null;
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (skip > 0) {
          const dropped = Math.min(skip, pending.length);
          pending = pending.subarray(dropped);
          skip -= dropped;
          if (skip > 0) break;
        }
        if (keeping) {
          const taken = Math.min(keeping.left, pending.length);
          keeping.parts.push(pending.subarray(0, taken));
          keeping.left -= taken;
          pending = pending.subarray(taken);
          if (keeping.left > 0) break;
          return Buffer.concat(keeping.parts).toString("utf8");
        }
        if (pending.length < BLOCK) break;
        const header = pending.subarray(0, BLOCK);
        pending = pending.subarray(BLOCK);
        // Two empty blocks end an archive.
        if (header.every((byte) => byte === 0)) return null;
        const prefix = field(header, 345, 500);
        const name = `${prefix ? `${prefix}/` : ""}${field(header, 0, 100)}`;
        const size = Number.parseInt(field(header, 124, 136).trim() || "0", 8);
        const kind = String.fromCharCode(header[156] || 48);
        if (!Number.isFinite(size) || size < 0) return null;
        const padded = Math.ceil(size / BLOCK) * BLOCK;
        if ((kind === "0" || kind === "\0") && README_NAME.test(name) && size <= MAX_README_BYTES) {
          // The padding after the text is never read: the answer is complete at its last byte.
          keeping = { left: size, parts: [] };
          if (size === 0) return null;
        } else {
          skip = padded;
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}
