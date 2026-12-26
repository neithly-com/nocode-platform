/**
 * The images an extension presents itself with (ADR 0051): an icon and a banner, read from the
 * files of an author nobody knows. What they may be is decided here, once, for `extension check`
 * (before the author publishes) and for the server that serves them (before anyone sees them).
 */

export type ImageFormat = "png" | "jpeg" | "webp" | "svg";

/** What is read of an image file: its format and weight, its size when it has one, and why it is refused. */
export type ImageInfo =
  | {
      format?: ImageFormat;
      width?: number;
      height?: number;
      bytes?: number;
      /** Why a SVG must not be shown (a script, a link outside the file); absent when it is safe. */
      unsafe?: string;
    }
  | undefined;

export const ICON = {
  formats: ["svg", "png"],
  size: 256,
  maxBytes: 100 * 1024,
} as const;
export const BANNER = {
  formats: ["png", "jpeg", "webp"],
  width: 1280,
  height: 320,
  maxBytes: 500 * 1024,
} as const;

export const IMAGE_TYPES: Record<ImageFormat, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
};

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

function pngInfo(bytes: Uint8Array): ImageInfo {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte)) return undefined;
  return {
    format: "png",
    width: view(bytes).getUint32(16),
    height: view(bytes).getUint32(20),
  };
}

function jpegInfo(bytes: Uint8Array): ImageInfo {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const data = view(bytes);
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    // The frame header: its height then its width. Not DHT (c4), JPG (c8) nor DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        format: "jpeg",
        height: data.getUint16(at + 5),
        width: data.getUint16(at + 7),
      };
    }
    at += 2 + data.getUint16(at + 2);
  }
  return undefined;
}

function webpInfo(bytes: Uint8Array): ImageInfo {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 12) !== "WEBP") {
    return undefined;
  }
  const kind = ascii(bytes, 12, 16);
  if (kind === "VP8 ") {
    return {
      format: "webp",
      width: view(bytes).getUint16(26, true) & 0x3fff,
      height: view(bytes).getUint16(28, true) & 0x3fff,
    };
  }
  if (kind === "VP8L") {
    const bits = view(bytes).getUint32(21, true);
    return {
      format: "webp",
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  if (kind === "VP8X") {
    const at = (from: number) => bytes[from]! | (bytes[from + 1]! << 8) | (bytes[from + 2]! << 16);
    return { format: "webp", width: at(24) + 1, height: at(27) + 1 };
  }
  return undefined;
}

/**
 * Why a SVG is not shown, or undefined when it is plain drawing. A SVG is a document: it can hold
 * a script, load a page, a font or an image from another site (which tells that site who looks at
 * it). Refused: scripts, embedded documents, event handlers, animations of a link, and any
 * reference that leaves the file: only `#id` and `data:` images stay.
 */
export function svgProblem(text: string): string | undefined {
  const lower = text.toLowerCase();
  const element = /<\s*(script|foreignobject|iframe|embed|object|audio|video|canvas)\b/.exec(lower);
  if (element) return `it holds a <${element[1]}> element`;
  if (/<!entity|<!doctype[^>]*\[/.test(lower)) return "it declares entities";
  if (/\son[a-z]+\s*=/.test(lower)) return "it holds an event handler";
  if (/javascript\s*:|vbscript\s*:/.test(lower)) return "it holds a script link";
  if (/attributename\s*=\s*["']?(xlink:)?href/.test(lower)) return "it animates a link";
  if (/@import/.test(lower)) return "it imports a style sheet";
  // `image-set("…")` and `src("…")` load an address without `url(`, so they are refused as such.
  if (/image-set\s*\(|(?<![\w-])src\s*\(/.test(lower)) return "it loads an image by a CSS function";
  // `[\s\S]` and no quote at all: a new line inside the value, or `href=https://…`, must not hide it.
  const reference =
    /(?:href|src)\s*=\s*(?:(["'])([\s\S]*?)\1|([^\s>]+))|url\(\s*(["']?)([\s\S]*?)\4\s*\)/g;
  for (const match of lower.matchAll(reference)) {
    const target = (match[2] ?? match[3] ?? match[5] ?? "").trim();
    if (target.startsWith("#") || /^data:image\/(png|jpeg|webp);base64,/.test(target)) continue;
    return `it refers to ${target.slice(0, 40) || "an empty address"}, outside the file`;
  }
  return undefined;
}

function svgInfo(text: string): ImageInfo {
  const root = /<svg\b([^>]*)>/i.exec(text);
  if (!root) return undefined;
  const attribute = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(root[1]!)?.[1];
  const box = attribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const number = (value: string | undefined) => {
    const parsed = value === undefined ? NaN : Number.parseFloat(value);
    return Number.isFinite(parsed) && !value!.includes("%") ? parsed : undefined;
  };
  const width = box?.length === 4 ? box[2] : number(attribute("width"));
  const height = box?.length === 4 ? box[3] : number(attribute("height"));
  const unsafe = svgProblem(text);
  return {
    format: "svg",
    ...(width !== undefined && !Number.isNaN(width) ? { width } : {}),
    ...(height !== undefined && !Number.isNaN(height) ? { height } : {}),
    ...(unsafe === undefined ? {} : { unsafe }),
  };
}

/** The format, weight and size of an image file, by its first bytes, never by its name. */
export function readImage(bytes: Uint8Array): ImageInfo {
  const found =
    pngInfo(bytes) ??
    jpegInfo(bytes) ??
    webpInfo(bytes) ??
    // A SVG is text: a file of another kind that merely contains `<svg` is not one.
    (/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg\b/i.test(
      new TextDecoder().decode(bytes.subarray(0, 2000)),
    )
      ? svgInfo(new TextDecoder().decode(bytes))
      : undefined);
  return found && { ...found, bytes: bytes.length };
}

const NAMES: Record<ImageFormat, string> = {
  png: "PNG",
  jpeg: "JPEG",
  webp: "WebP",
  svg: "SVG",
};
const formatsOf = (what: "icon" | "banner") => {
  const names = (what === "icon" ? ICON : BANNER).formats.map((format) => NAMES[format]);
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

/** One line for each thing wrong with an image named by the manifest: none when it may be shown. */
export function imageProblems(path: string, what: "icon" | "banner", info: ImageInfo): string[] {
  if (info === undefined) {
    return [`${path}: the ${what} is not an image of the extension (${formatsOf(what)})`];
  }
  const problems: string[] = [];
  const rule = what === "icon" ? ICON : BANNER;
  const { format, width, height, bytes, unsafe } = info;
  // The old callers gave a size only, for a PNG.
  const kind = format ?? "png";
  if (!(rule.formats as readonly string[]).includes(kind)) {
    problems.push(`${path}: the ${what} is a ${NAMES[kind]}, and should be ${formatsOf(what)}`);
  }
  if (bytes !== undefined && bytes > rule.maxBytes) {
    problems.push(
      `${path}: the ${what} weighs ${Math.ceil(bytes / 1024)} KB, and should be at most ${rule.maxBytes / 1024} KB`,
    );
  }
  if (unsafe !== undefined) problems.push(`${path}: the ${what} is refused, ${unsafe}`);
  if (what === "icon") {
    if (kind === "svg") {
      if (width === undefined || height === undefined) {
        problems.push(`${path}: the icon needs a viewBox, or a width and a height`);
      } else if (width !== height) {
        problems.push(`${path}: the icon is ${width} × ${height}, and should be square`);
      }
    } else if (width !== ICON.size || height !== ICON.size) {
      problems.push(
        `${path}: the icon is ${width} × ${height}, and should be ${ICON.size} × ${ICON.size}`,
      );
    }
  } else if (width !== BANNER.width || height !== BANNER.height) {
    problems.push(
      `${path}: the banner is ${width} × ${height}, and should be ${BANNER.width} × ${BANNER.height}`,
    );
  }
  return problems;
}

/** The type to serve an image of the extension with, from its first bytes; none when it must not be. */
export function servableImage(
  bytes: Uint8Array,
  what: "icon" | "banner",
): { type: string } | undefined {
  const info = readImage(bytes);
  if (info === undefined || imageProblems("", what, info).length > 0) return undefined;
  return { type: IMAGE_TYPES[info.format ?? "png"] };
}
