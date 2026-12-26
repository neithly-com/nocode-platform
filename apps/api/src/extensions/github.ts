import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

/** The most bytes a repository's archive may weigh: an extension is a manifest and a model. */
export const MAX_ARCHIVE = 50 * 1024 * 1024;

/** Why GitHub gave no answer to use, as the API says it (`problem`). */
export class GitHubError extends Error {
  constructor(
    readonly problem: "repository_not_found" | "ref_not_found" | "github_unavailable" | "too_large",
    message: string,
  ) {
    super(message);
  }
}

/** What reaches GitHub: `fetch`, or the tests' own. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Newest first, by the numbers in them (`v1.10.0` after `v1.9.2`), then by name. */
export function byVersion(tags: readonly string[]) {
  const numbers = (tag: string) => (tag.match(/\d+/g) ?? []).map(Number);
  return tags.toSorted((a, b) => {
    const [x, y] = [numbers(a), numbers(b)];
    for (let index = 0; index < Math.max(x.length, y.length); index += 1) {
      const difference = (y[index] ?? -1) - (x[index] ?? -1);
      if (difference !== 0) return difference;
    }
    return a.localeCompare(b);
  });
}

/**
 * The public repositories extensions are imported from (ADR 0032), read without a token: the
 * API of GitHub for its branch, tags and commits, then the archive of a commit. Unauthenticated,
 * GitHub allows 60 requests an hour from one address; an import takes three or four.
 */
export class GitHub {
  constructor(private readonly get: Fetch = (url, init) => fetch(url, init)) {}

  private async api(path: string, notFound: GitHubError["problem"], accept?: string) {
    let response: Response;
    try {
      response = await this.get(`https://api.github.com/${path}`, {
        headers: {
          Accept: accept ?? "application/vnd.github+json",
          "User-Agent": "neithly-studio",
        },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new GitHubError(
        "github_unavailable",
        `GitHub does not answer: ${(error as Error).message}`,
      );
    }
    // A private repository answers 404 too, to whoever has no access.
    if (response.status === 404 || response.status === 422) {
      throw new GitHubError(notFound, `Not found on GitHub: ${path}`);
    }
    if (!response.ok) {
      throw new GitHubError("github_unavailable", `GitHub answered ${response.status} for ${path}`);
    }
    return response;
  }

  /** The number GitHub gives `repository`, which no rename or transfer changes. */
  async repositoryId(repository: string) {
    const about = (await (
      await this.api(`repos/${repository}`, "repository_not_found")
    ).json()) as { id?: unknown };
    if (typeof about.id !== "number") {
      throw new GitHubError("github_unavailable", `GitHub gave no number for ${repository}`);
    }
    return about.id;
  }

  /** Its default branch and its tags, the latest first. */
  async describe(repository: string) {
    const about = (await (
      await this.api(`repos/${repository}`, "repository_not_found")
    ).json()) as {
      default_branch: string;
    };
    const tags = (await (
      await this.api(`repos/${repository}/tags?per_page=100`, "repository_not_found")
    ).json()) as { name: string }[];
    return { defaultBranch: about.default_branch, tags: byVersion(tags.map((tag) => tag.name)) };
  }

  /** The commit a tag or a branch is at. */
  async commitOf(repository: string, ref: string) {
    const response = await this.api(
      `repos/${repository}/commits/${encodeURIComponent(ref)}`,
      "ref_not_found",
      "application/vnd.github.sha",
    );
    const sha = (await response.text()).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new GitHubError("github_unavailable", `GitHub gave no commit for ${ref}`);
    }
    return sha;
  }

  /** The text of one file of `repository` at `ref`, if there is one there. */
  async file(repository: string, ref: string, path: string) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    try {
      const response = await this.api(
        `repos/${repository}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
        "ref_not_found",
        "application/vnd.github.raw+json",
      );
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubError && error.problem === "ref_not_found") return undefined;
      throw error;
    }
  }

  /** Unpacks the files of `commit` into `into`, and gives the folder they are in. */
  async download(repository: string, commit: string, into: string) {
    let response: Response;
    try {
      response = await this.get(`https://codeload.github.com/${repository}/tar.gz/${commit}`, {
        headers: { "User-Agent": "neithly-studio" },
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new GitHubError(
        "github_unavailable",
        `GitHub does not answer: ${(error as Error).message}`,
      );
    }
    if (response.status === 404) throw new GitHubError("ref_not_found", `No commit ${commit}`);
    if (!response.ok) {
      throw new GitHubError(
        "github_unavailable",
        `GitHub answered ${response.status} for the archive`,
      );
    }
    if (Number(response.headers.get("content-length") ?? 0) > MAX_ARCHIVE) {
      throw new GitHubError("too_large", "The archive of the repository is too large");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_ARCHIVE) {
      throw new GitHubError("too_large", "The archive of the repository is too large");
    }
    await mkdir(into, { recursive: true });
    const archive = join(into, "archive.tar.gz");
    await writeFile(archive, bytes);
    const unpacked = join(into, "files");
    await mkdir(unpacked);
    // GitHub puts every file under one folder, `<name>-<commit>`: it is taken away.
    await promisify(execFile)(
      "tar",
      ["-xzf", archive, "-C", unpacked, "--strip-components=1", "--no-same-owner"],
      { timeout: 60_000 },
    );
    return unpacked;
  }
}
