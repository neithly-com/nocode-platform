/**
 * Brings the releases that `CHANGELOG.md` lacks to `dev`, through a pull request, since the rules of
 * `dev` refuse a direct write (ADR 0065). Runs after `scripts/release.ts`, in a job of its own
 * (`.github/workflows/release.yml`): the image and the installers never wait for it.
 *
 * It reads the published releases rather than the one just made: a run that failed is made up for
 * by the next one, and running it again changes nothing.
 */
import { github, withRelease } from "#scripts/release";

/** The branch of the pull request. Only this script writes to it. */
const BRANCH = "task/release-changelog";

/** A tag that `scripts/release.ts` makes. */
const RELEASE_TAG = /^v\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/;

export type Release = {
  tag_name: string;
  body: string | null;
  /** Null for a draft. */
  published_at: string | null;
  prerelease: boolean;
};

/** The changelog with the releases it lacks on top, the newest first. */
export function withMissingReleases(changelog: string, releases: readonly Release[]) {
  return releases
    .flatMap(({ tag_name: tag, body, published_at, prerelease }) =>
      published_at && !prerelease && RELEASE_TAG.test(tag) && !changelog.includes(`\n## ${tag} (`)
        ? [{ tag, body: body ?? "", publishedAt: published_at }]
        : [],
    )
    .toSorted((one, other) => one.publishedAt.localeCompare(other.publishedAt))
    .reduce((text, { tag, body, publishedAt }) => {
      const notes = body
        .replaceAll("\r\n", "\n")
        .replace(/(?:\n+(?:<!--\n)?(?:Promotion: #\d+\n?)+(?:-->)?)+\s*$/, "");
      return withRelease(text, tag, publishedAt.slice(0, 10), notes);
    }, changelog);
}

/** What `read` answers, or nothing when GitHub says 404. */
async function found<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    if (String(error).includes(": 404")) return undefined;
    throw error;
  }
}

async function changelogAt(repository: string, ref: string) {
  const file = await found(
    github<{ content: string }>(`repos/${repository}/contents/CHANGELOG.md?ref=${ref}`),
  );
  return file ? Buffer.from(file.content, "base64").toString("utf8") : "";
}

/**
 * Puts the branch on a commit of its own above `dev`. The commit is made before the branch moves:
 * a branch put back on `dev` first would close its open pull request.
 */
async function pushChangelog(repository: string, dev: string, content: string) {
  const { tree } = await github<{ tree: { sha: string } }>(
    `repos/${repository}/git/commits/${dev}`,
  );
  const changed = await github<{ sha: string }>(`repos/${repository}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      base_tree: tree.sha,
      tree: [{ path: "CHANGELOG.md", mode: "100644", type: "blob", content }],
    }),
  });
  const commit = await github<{ sha: string }>(`repos/${repository}/git/commits`, {
    method: "POST",
    body: JSON.stringify({
      message: "chore: add the last release to the changelog",
      tree: changed.sha,
      parents: [dev],
    }),
  });
  const existing = await found(github(`repos/${repository}/git/ref/heads/${BRANCH}`));
  if (existing) {
    await github(`repos/${repository}/git/refs/heads/${BRANCH}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha, force: true }),
    });
  } else {
    await github(`repos/${repository}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: commit.sha }),
    });
  }
}

const DESCRIPTION = `Adds to \`CHANGELOG.md\` the notes of each GitHub Release it lacks. Written by \`scripts/release-changelog.ts\` after a release (ADR 0065); a later release updates this pull request.

It merges as any other: the reviewer approves its last commit, then auto-merge. Its CI is the run of \`CI\` started by hand on the branch, so the runs that wait for an approval here can be left alone.`;

async function openPullRequest(repository: string) {
  const [owner] = repository.split("/");
  const [open] = await github<{ html_url: string }[]>(
    `repos/${repository}/pulls?state=open&base=dev&head=${owner}:${BRANCH}`,
  );
  if (open) return open.html_url;
  try {
    const { html_url } = await github<{ html_url: string }>(`repos/${repository}/pulls`, {
      method: "POST",
      body: JSON.stringify({
        title: "chore: add the last release to the changelog",
        head: BRANCH,
        base: "dev",
        body: DESCRIPTION,
      }),
    });
    return html_url;
  } catch (error) {
    if (!String(error).includes("not permitted to create")) throw error;
    throw new Error(
      `The changelog is on the branch ${BRANCH}, but GitHub Actions may not open its pull request. ` +
        `Open it at https://github.com/${repository}/compare/dev...${BRANCH}, or tick "Allow GitHub ` +
        `Actions to create and approve pull requests" in Settings > Actions > General and run this ` +
        `job again.`,
      { cause: error },
    );
  }
}

/** Opens the pull request of the changelog, or updates it, when `dev` lacks a release. */
export async function bringChangelog(repository: string) {
  const releases = await github<Release[]>(`repos/${repository}/releases?per_page=100`);
  // One commit for the file and for the parent of the change: `dev` may move meanwhile.
  const dev = await github<{ object: { sha: string } }>(`repos/${repository}/git/ref/heads/dev`);
  const current = await changelogAt(repository, dev.object.sha);
  const next = withMissingReleases(current, releases);
  if (next === current) {
    console.log("The changelog of dev holds every release");
    return;
  }
  // Left alone when it says the same already: a new commit would lose its approval.
  if ((await changelogAt(repository, BRANCH)) !== next) {
    await pushChangelog(repository, dev.object.sha, next);
  }
  console.log(`Changelog: ${await openPullRequest(repository)}`);
  // GitHub holds the runs of a pull request opened with the token of a workflow until someone
  // approves them, but starts a run asked for by name. It reports `gate` on the same commit.
  await github(`repos/${repository}/actions/workflows/ci.yml/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: BRANCH }),
  });
}

if (import.meta.main) {
  await bringChangelog(process.env.GITHUB_REPOSITORY!);
}
