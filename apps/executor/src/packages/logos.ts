/**
 * The logo of a package (24 Dec, #1642): npm gives none, so the picture is the avatar of the GitHub
 * owner of the repository the package declares, `nestjs` for `@nestjs/config`, the organisation
 * for `react`. It is read here and handed to the console as a small `data:` URL, so the browser
 * calls no third-party site. Only two hosts are ever asked, never followed to another, the answer
 * is bounded and checked to be an image, and a failure is a missing logo (the console keeps its
 * box), never an error.
 */
const API = "https://api.github.com";
const AVATARS = "https://avatars.githubusercontent.com";
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;
/** A logo moves rarely; a miss (no repository, GitHub busy or out of requests) is tried again sooner. */
const KEEP_MS = 24 * 3_600_000;
const KEEP_MISS_MS = 3_600_000;
const MAX_KEPT = 2_000;

type Fetch = typeof fetch;

/** `owner/repo` of a GitHub address of a repository, or null for any other. */
export function githubRepositoryOf(address: string | null): { owner: string; repo: string } | null {
  if (!address) return null;
  const found = /^https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\/.*)?$/.exec(address);
  const [, owner, repo] = found ?? [];
  // `..` would climb out of /repos/ once the address is normalised.
  if (!owner || !repo || /^\.+$/.test(owner) || /^\.+$/.test(repo)) return null;
  return { owner, repo };
}

/** What the picture is, from its first bytes: only PNG and JPEG are given on. */
function imageType(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return null;
}

export class Logos {
  private readonly kept = new Map<string, { at: number; logo: string | null }>();
  private readonly asking = new Map<string, Promise<string | null>>();

  constructor(private readonly fetchImpl: Fetch = fetch) {}

  /** The `data:` URL of the logo for a repository address, or null. */
  async of(address: string | null): Promise<string | null> {
    const repository = githubRepositoryOf(address);
    if (!repository) return null;
    const key = `${repository.owner}/${repository.repo}`.toLowerCase();
    const kept = this.kept.get(key);
    if (kept && Date.now() - kept.at < (kept.logo ? KEEP_MS : KEEP_MISS_MS)) return kept.logo;
    // Ten rows of a list that share an owner ask once.
    const running = this.asking.get(key);
    if (running) return running;
    const asked = this.fetchLogo(repository).then(
      (logo) => this.remember(key, logo),
      () => this.remember(key, null),
    );
    this.asking.set(key, asked);
    try {
      return await asked;
    } finally {
      this.asking.delete(key);
    }
  }

  private remember(key: string, logo: string | null) {
    // Written again, a key goes to the end: the oldest is the one that leaves when the cache is full.
    this.kept.delete(key);
    if (this.kept.size >= MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string);
    this.kept.set(key, { at: Date.now(), logo });
    return logo;
  }

  private async get(url: string, accept: string) {
    // `manual`: a redirect would leave the two hosts this asks.
    const response = await this.fetchImpl(url, {
      headers: { accept, "user-agent": "neithly-studio" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok ? response : null;
  }

  private async fetchLogo({ owner, repo }: { owner: string; repo: string }) {
    const info = await this.get(`${API}/repos/${owner}/${repo}`, "application/vnd.github+json");
    if (!info) return null;
    const body = (await info.json()) as { owner?: { avatar_url?: unknown } } | null;
    const avatar = body?.owner?.avatar_url;
    if (typeof avatar !== "string") return null;
    // Only the avatar host and the form it gives (`/u/<id>`): what the API said is not trusted further.
    const url = URL.canParse(avatar) ? new URL(avatar) : null;
    if (!url || url.origin !== AVATARS || !/^\/u\/\d+$/.test(url.pathname)) return null;
    const picture = await this.get(`${AVATARS}${url.pathname}?s=64`, "image/png,image/jpeg");
    if (!picture) return null;
    const length = Number(picture.headers.get("content-length") ?? 0);
    if (length > MAX_BYTES) return null;
    const bytes = new Uint8Array(await picture.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
    const type = imageType(bytes);
    return type ? `data:${type};base64,${Buffer.from(bytes).toString("base64")}` : null;
  }
}
