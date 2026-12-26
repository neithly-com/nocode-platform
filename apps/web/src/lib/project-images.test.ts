import { PROJECT_IMAGE_MAX_BYTES } from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { projectImageUrl, readImageFile } from "#src/lib/project-images";

/** A PNG of noise, which does not compress: well over the limit of an icon. */
async function noise(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(width, height);
  // By 65536 bytes: what `getRandomValues` fills at once.
  for (let at = 0; at < image.data.length; at += 65_536) {
    crypto.getRandomValues(image.data.subarray(at, at + 65_536));
  }
  context.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new File([blob], "noise.png", { type: "image/png" });
}

const decoded = async ({ contentType, data }: { contentType: string; data: string }) => {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: contentType }));
  return { size: bytes.length, width: bitmap.width, height: bitmap.height };
};

describe("an image of a project over its limit", () => {
  it("is reduced under it before it is sent, its proportions kept", async () => {
    const file = await noise(800, 400);
    expect(file.size).toBeGreaterThan(PROJECT_IMAGE_MAX_BYTES.icon);
    const { image } = await readImageFile(file, "icon");
    expect(image?.contentType).toBe("image/webp");
    const sent = await decoded(image!);
    expect(sent.size).toBeLessThanOrEqual(PROJECT_IMAGE_MAX_BYTES.icon);
    expect(sent.width).toBeLessThanOrEqual(256);
    expect(sent.width / sent.height).toBeCloseTo(2, 1);
  });

  it("is refused when it is a GIF, which a copy would still", async () => {
    const file = new File([await noise(800, 400)], "moving.gif", { type: "image/gif" });
    expect(await readImageFile(file, "icon")).toEqual({ refused: "size" });
  });

  it("is refused when it is an animated WebP, for the same reason", async () => {
    const bytes = new Uint8Array(300 * 1024);
    bytes.set(new TextEncoder().encode("RIFF"), 0);
    bytes.set(new TextEncoder().encode("WEBPVP8X"), 8);
    // The animation flag.
    bytes[20] = 0x02;
    const file = new File([bytes], "moving.webp", { type: "image/webp" });
    expect(await readImageFile(file, "icon")).toEqual({ refused: "size" });
  });

  it("is refused when it cannot be decoded", async () => {
    const file = new File([new Uint8Array(300 * 1024)], "big.png", { type: "image/png" });
    expect(await readImageFile(file, "icon")).toEqual({ refused: "size" });
  });
});

describe("the address of an image of a project", () => {
  // The API is served under /api (Caddy, the dev proxy): at the root the page of the console answers.
  it("is read under the prefix of the API, with its version", () => {
    const project = { id: "p1", iconImageAt: "2026-12-26T10:00:00Z", bannerImageAt: "b/1" };
    expect(projectImageUrl(project, "icon")).toBe(
      "/api/projects/p1/images/icon?v=2026-12-26T10%3A00%3A00Z",
    );
    expect(projectImageUrl(project, "banner")).toBe("/api/projects/p1/images/banner?v=b%2F1");
  });

  it("is none for a project that has no such image", () => {
    expect(projectImageUrl({ id: "p1", iconImageAt: null }, "icon")).toBeUndefined();
    expect(projectImageUrl({ id: "p1" }, "banner")).toBeUndefined();
  });
});
