import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterAll, describe, expect, it } from "vitest";

import { isCache, withoutCaches } from "#src/tar-filter";

async function filtered(tar: Buffer) {
  const parts: Buffer[] = [];
  // Chunks of 700 bytes: a header is never aligned with them.
  const chunks: Buffer[] = [];
  for (let at = 0; at < tar.length; at += 700) chunks.push(tar.subarray(at, at + 700));
  for await (const part of withoutCaches(Readable.from(chunks))) parts.push(part);
  return Buffer.concat(parts);
}

const list = (tar: Buffer) =>
  execFileSync("tar", ["-t"], { input: tar, maxBuffer: 1 << 26 })
    .toString()
    .trim()
    .split("\n")
    .sort();

describe("what a backup leaves out", () => {
  const root = mkdtempSync(join(tmpdir(), "tar-filter-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("knows the folders of the packages by their name in a path", () => {
    expect(isCache("data/p1/work/node_modules/a/b.js")).toBe(true);
    expect(isCache("data/.shared-store/packages/v11/files/00")).toBe(true);
    expect(isCache("data/p1/.store-view/v11/links")).toBe(true);
    expect(isCache("data/p1/.pnpm-store/v10")).toBe(true);
    expect(isCache("data/workspaces/p1/.cache/node/x")).toBe(true);
    expect(isCache("data/workspaces/p1/.local/share/pnpm/store/v10")).toBe(true);
    expect(isCache("data/workspaces/.shared-store/v11")).toBe(true);
    // A `.cache` that is not in the home of a project stays in the backup.
    expect(isCache("data/toolchains/python/.cache/x")).toBe(false);
    expect(isCache("data/workspaces/p1/work/.local/keep.txt")).toBe(false);
    expect(isCache("data/p1/src/node_modules_notes.md")).toBe(false);
    expect(isCache("data/p1/work/package.json")).toBe(false);
  });

  it("drops those entries with their data and keeps the rest whole", async () => {
    const data = join(root, "data");
    mkdirSync(join(data, "p1/work/node_modules/x"), { recursive: true });
    mkdirSync(join(data, ".shared-store/packages"), { recursive: true });
    writeFileSync(join(data, "p1/work/package.json"), "{}");
    writeFileSync(join(data, "p1/work/node_modules/x/big.js"), "x".repeat(100_000));
    writeFileSync(join(data, ".shared-store/packages/f"), "y".repeat(5_000));
    symlinkSync("x/big.js", join(data, "p1/work/node_modules/link"));
    // A name past 100 characters makes tar write a pax or GNU long-name header.
    const long = join(data, "p1", "d".repeat(60), "e".repeat(60));
    mkdirSync(long, { recursive: true });
    writeFileSync(join(long, "kept.txt"), "kept");
    const deep = join(data, "p1/work/node_modules", "n".repeat(70), "m".repeat(70));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "gone.txt"), "gone");
    const tar = execFileSync("tar", ["-c", "--format=pax", "-C", root, "data"], {
      maxBuffer: 1 << 26,
    });

    const out = await filtered(tar);
    const names = list(out);
    expect(names).toContain("data/p1/work/package.json");
    expect(names.some((name) => name.endsWith("kept.txt"))).toBe(true);
    expect(names.some((name) => /node_modules|\.shared-store/.test(name))).toBe(false);
    expect(out.length).toBeLessThan(tar.length - 100_000);
    // What is kept reads back as it was.
    const dir = join(root, "out");
    mkdirSync(dir);
    execFileSync("tar", ["-x", "-C", dir], { input: out });
    expect(execFileSync("cat", [join(dir, "data/p1/work/package.json")]).toString()).toBe("{}");
  });

  it("stops on an archive that is cut, in a header or at the edge of one", async () => {
    const tar = execFileSync("tar", ["-c", "-C", root, "data"], { maxBuffer: 1 << 26 });
    await expect(filtered(tar.subarray(0, 900))).rejects.toThrow("cut");
    await expect(filtered(tar.subarray(0, 1024))).rejects.toThrow("cut");
    await expect(filtered(Buffer.alloc(0))).rejects.toThrow("cut");
  });

  for (const format of ["gnu", "oldgnu", "pax"]) {
    it(`reads the ${format} format: long names and links, kept or dropped with their entry`, async () => {
      const data = join(root, `fmt-${format}`);
      const gone = join(data, "node_modules", "q".repeat(60), "r".repeat(60));
      const stays = join(data, "s".repeat(40), "t".repeat(40));
      mkdirSync(gone, { recursive: true });
      mkdirSync(stays, { recursive: true });
      writeFileSync(join(gone, "a.txt"), "a");
      writeFileSync(join(stays, "b.txt"), "b");
      // Links with a target past 100 characters: a GNU `K` header, or a pax record.
      symlinkSync(join(stays, "b.txt"), join(gone, "link-out"));
      symlinkSync(join(stays, "b.txt"), join(data, "link-kept"));
      linkSync(join(stays, "b.txt"), join(data, "hard"));
      const tar = execFileSync("tar", ["-c", `--format=${format}`, "-C", root, `fmt-${format}`], {
        maxBuffer: 1 << 26,
      });
      const names = list(await filtered(tar));
      expect(names.some((name) => name.endsWith("b.txt"))).toBe(true);
      expect(names.some((name) => name.endsWith("link-kept"))).toBe(true);
      expect(names.some((name) => /node_modules|link-out|a\.txt/.test(name))).toBe(false);
    });
  }
});
