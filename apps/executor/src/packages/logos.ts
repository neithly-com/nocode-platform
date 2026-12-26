/**
 * The logo of a package (24 Dec, #1642): npm gives none, so the picture is the avatar of the GitHub
 * owner of the repository the package declares, `nestjs` for `@nestjs/config`, the organisation
 * for `react`. It is read here and handed to the console as a small `data:` URL, so the browser
 * calls no third-party site. Only two hosts are ever asked, never followed to another, the answer
 * is bounded and checked to be an image, and a failure is a missing logo (the console keeps its
 * box), never an error.
 */
import { dataUrlOf, getFrom, PictureKeep } from "#src/packages/remote-image";

const API = "https://api.github.com";
const AVATARS = "https://avatars.githubusercontent.com";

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

export class Logos {
  private readonly kept = new PictureKeep();

  constructor(private readonly fetchImpl: Fetch = fetch) {}

  /** The `data:` URL of the logo for a repository address, or null. */
  async of(address: string | null): Promise<string | null> {
    const repository = githubRepositoryOf(address);
    if (!repository) return null;
    // Ten rows of a list that share an owner ask once.
    return this.kept.of(`${repository.owner}/${repository.repo}`.toLowerCase(), () =>
      this.fetchLogo(repository),
    );
  }

  private async fetchLogo({ owner, repo }: { owner: string; repo: string }) {
    const info = await getFrom(
      this.fetchImpl,
      `${API}/repos/${owner}/${repo}`,
      "application/vnd.github+json",
    );
    if (!info) return null;
    const body = (await info.json()) as { owner?: { avatar_url?: unknown } } | null;
    const avatar = body?.owner?.avatar_url;
    if (typeof avatar !== "string") return null;
    // Only the avatar host and the form it gives (`/u/<id>`): what the API said is not trusted further.
    const url = URL.canParse(avatar) ? new URL(avatar) : null;
    if (!url || url.origin !== AVATARS || !/^\/u\/\d+$/.test(url.pathname)) return null;
    const picture = await getFrom(
      this.fetchImpl,
      `${AVATARS}${url.pathname}?s=64`,
      "image/png,image/jpeg",
    );
    return picture ? dataUrlOf(picture) : null;
  }
}
