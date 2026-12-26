import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { readmeOfTarball } from "#src/packages/tarball-readme";

/** One entry of a tar: its 512-byte header, its text, and the padding to a block. */
function entry(name: string, text: string, kind = "0") {
  const header = Buffer.alloc(512);
  header.write(name, 0, "utf8");
  header.write(`${text.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write(kind, 156, "ascii");
  const body = Buffer.from(text, "utf8");
  return Buffer.concat([
    header,
    body,
    Buffer.alloc(Math.ceil(body.length / 512) * 512 - body.length),
  ]);
}

const archive = (...entries: Buffer[]) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

const streamOf = (bytes: Uint8Array, chunk = 700) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += chunk) {
        controller.enqueue(bytes.subarray(at, at + chunk));
      }
      controller.close();
    },
  });

describe("the readme of an archive (docs/test-plan: npm packages)", () => {
  it("reads package/README.md after other files, whatever the size of the chunks", async () => {
    const bytes = archive(
      entry("package/LICENSE", "MIT ".repeat(300)),
      entry("package/README.md", "# Next\n\nHello."),
      entry("package/dist/index.js", "x".repeat(5000)),
    );
    expect(await readmeOfTarball(streamOf(bytes))).toBe("# Next\n\nHello.");
    expect(await readmeOfTarball(streamOf(bytes, 13))).toBe("# Next\n\nHello.");
  });

  it("takes a readme in lower case or without an extension, never one of a nested folder", async () => {
    expect(await readmeOfTarball(streamOf(archive(entry("package/readme", "plain"))))).toBe(
      "plain",
    );
    expect(
      await readmeOfTarball(streamOf(archive(entry("package/docs/README.md", "nested")))),
    ).toBeNull();
  });

  it("is null for an archive with no readme, a readme too large, or something that is not an archive", async () => {
    expect(await readmeOfTarball(streamOf(archive(entry("package/a.js", "1"))))).toBeNull();
    expect(
      await readmeOfTarball(streamOf(archive(entry("package/README.md", "x".repeat(300_000))))),
    ).toBeNull();
    expect(await readmeOfTarball(streamOf(Buffer.from("not gzip at all")))).toBeNull();
  });
});
