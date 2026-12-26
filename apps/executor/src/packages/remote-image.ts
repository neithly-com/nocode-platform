/**
 * What the logos of the packages and the pictures of their collaborators have in common: a small
 * picture asked of one host by the server, handed to the console as a `data:` URL so that the
 * browser calls no third-party site. A picture is bounded and checked to be an image from its first
 * bytes; one that cannot be had is a missing picture (null), never an error, and is kept for a
 * while like a found one so that a page opened again does not ask again at once.
 */
export const MAX_IMAGE_BYTES = 64 * 1024;
export const IMAGE_TIMEOUT_MS = 5_000;

/** What the picture is, from its first bytes: only PNG and JPEG are given on. */
function imageType(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return null;
}

/** The `data:` URL of an answer that is a small PNG or JPEG, or null. */
export async function dataUrlOf(response: Response) {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
  const type = imageType(bytes);
  return type ? `data:${type};base64,${Buffer.from(bytes).toString("base64")}` : null;
}

/**
 * GET of one host. A redirect is not followed, but to an origin the caller names (Gravatar moves a
 * picture between its own hosts), once: no other host is ever asked.
 */
export async function getFrom(
  fetchImpl: typeof fetch,
  url: string,
  accept: string,
  follow: readonly string[] = [],
) {
  const response = await fetchImpl(url, {
    headers: { accept, "user-agent": "neithly-studio" },
    redirect: "manual",
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  if (response.status >= 300 && response.status < 400 && follow.length > 0) {
    const target = response.headers.get("location");
    const next = target !== null && URL.canParse(target, url) ? new URL(target, url) : null;
    if (next !== null && follow.includes(next.origin)) {
      return getFrom(fetchImpl, next.href, accept);
    }
  }
  return response.ok ? response : null;
}

const KEEP_MS = 24 * 3_600_000;
const KEEP_MISS_MS = 3_600_000;
const MAX_KEPT = 2_000;

/**
 * Pictures kept by key: a day when found, an hour when not (no picture, the host busy), the oldest
 * leaving when the cache is full. Two askers of one key share one request.
 */
export class PictureKeep {
  private readonly kept = new Map<string, { at: number; picture: string | null }>();
  private readonly asking = new Map<string, Promise<string | null>>();

  async of(key: string, fetchPicture: () => Promise<string | null>) {
    const kept = this.kept.get(key);
    if (kept && Date.now() - kept.at < (kept.picture ? KEEP_MS : KEEP_MISS_MS)) return kept.picture;
    const running = this.asking.get(key);
    if (running) return running;
    const asked = fetchPicture().then(
      (picture) => this.remember(key, picture),
      () => this.remember(key, null),
    );
    this.asking.set(key, asked);
    try {
      return await asked;
    } finally {
      this.asking.delete(key);
    }
  }

  private remember(key: string, picture: string | null) {
    // Written again, a key goes to the end: the oldest is the one that leaves when the cache is full.
    this.kept.delete(key);
    if (this.kept.size >= MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string);
    this.kept.set(key, { at: Date.now(), picture });
    return picture;
  }
}
