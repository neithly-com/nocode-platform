import { PROJECT_IMAGE_MAX_BYTES, PROJECT_IMAGE_TYPES, type ProjectImageKind } from "@repo/schemas";

import { apiAddress } from "#src/lib/api-address";
import { toBase64 } from "#src/lib/base64";

/** Where the bytes of an image of a project are read; its version in the address renews the cache. */
export function projectImageUrl(
  project: { id: string; bannerImageAt?: string | null; iconImageAt?: string | null },
  kind: ProjectImageKind,
) {
  const at = kind === "banner" ? project.bannerImageAt : project.iconImageAt;
  return at
    ? apiAddress(`/projects/${project.id}/images/${kind}?v=${encodeURIComponent(at)}`)
    : undefined;
}

/** Why a file is not taken, before it is sent: the same limits as the server's. */
export type ImageRefusal = "type" | "size";

/**
 * The longest side an image keeps when it has to be reduced: a banner spans a wide page, an icon
 * is drawn at 64 px at most, doubled or more on a dense screen.
 */
const REDUCED_SIDE: Record<ProjectImageKind, number> = { banner: 2400, icon: 256 };

/** A WebP says it moves by a flag of its extended header, `VP8X`, at its start. */
async function isAnimatedWebp(file: File) {
  const head = new Uint8Array(await file.slice(0, 21).arrayBuffer());
  return (
    file.type === "image/webp" &&
    String.fromCharCode(...head.subarray(12, 16)) === "VP8X" &&
    (head[20]! & 0x02) !== 0
  );
}

/**
 * A smaller copy of an image over the limit, under it; undefined when the file cannot be decoded.
 * An animation (a GIF, an animated WebP) is left as it is: a canvas keeps its first frame only.
 */
async function reduced(file: File, kind: ProjectImageKind) {
  if (file.type === "image/gif" || (await isAnimatedWebp(file))) return undefined;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return undefined;
  }
  try {
    let side = Math.min(REDUCED_SIDE[kind], Math.max(bitmap.width, bitmap.height));
    // WebP keeps transparency and weighs little; a browser that cannot write it gives a PNG.
    while (side >= 1) {
      const scale = side / Math.max(bitmap.width, bitmap.height);
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)),
      );
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
      if (blob.size <= PROJECT_IMAGE_MAX_BYTES[kind]) return blob;
      side = Math.floor(side * 0.75);
    }
    return undefined;
  } catch {
    // A canvas the browser cannot give or write (too large, no memory): refused as too large.
    return undefined;
  } finally {
    bitmap.close();
  }
}

/**
 * The file as the API takes it, reduced when it is over the limit, or why it does not. The server
 * checks the bytes again.
 */
export async function readImageFile(file: File, kind: ProjectImageKind) {
  if (!PROJECT_IMAGE_TYPES.some((type) => type === file.type)) {
    return { refused: "type" as const };
  }
  const blob = file.size > PROJECT_IMAGE_MAX_BYTES[kind] ? await reduced(file, kind) : file;
  if (blob === undefined) {
    return { refused: "size" as const };
  }
  // The type of the bytes sent: a reduced copy may not be of the type of the file.
  const contentType = PROJECT_IMAGE_TYPES.find((type) => type === blob.type)!;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { image: { contentType, data: toBase64(bytes) } };
}
