/**
 * Makes a release when a promotion is merged into `main` (`.github/workflows/release.yml`): a
 * tag named by the date, notes made from the Conventional Commits the promotion brings, and a GitHub
 * Release with them. `scripts/release-changelog.ts` then brings the notes to `CHANGELOG.md`.
 */
import { appendFileSync, readFileSync } from "node:fs";

/** The sections of the notes, in their order. The other types concern no one who uses the tool. */
const SECTIONS = [
  ["feat", "✨ Features"],
  ["fix", "🐛 Fixes"],
  ["perf", "⚡ Performance"],
] as const;

/** What the scopes of the commits are called for the people who use the tool, in the order shown. */
const AREAS: readonly (readonly [name: string, scopes: readonly string[]])[] = [
  ["Console", ["web"]],
  ["API", ["api", "db", "schemas", "environment-reader"]],
  ["Generated projects", ["generator", "workflow"]],
  ["Reading of the code", ["element-index", "definition"]],
  ["Extensions", ["extensions", "extension-sdk", "app-kinds"]],
  ["Execution and updates", ["executor", "supervisor", "updater", "queue"]],
  ["Command line and MCP", ["cli", "mcp"]],
  ["Desktop application", ["desktop"]],
];

/** The area of a change with no scope, or with one that no area holds. */
const GENERAL = "General";

/** Past this many lines, a section folds them by area. */
const LINES_IN_VIEW = 10;

/**
 * GitHub refuses the body of a release past 125,000 characters. A promotion that follows a long
 * time on `staging` is past it (the first one, 2,300 commits, made 136,000), and a release that
 * GitHub refuses holds back the image and the installers with it.
 */
export const BODY_LIMIT = 120_000;

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^()]*)\))?(?<breaking>!)?: (?<subject>\S.*)$/;

/** A commit, with the pull request that brought it. */
export type Change = { message: string; pullRequest?: number; title?: string };

/** A commit as GitHub gives it: its first parent is the branch it was made on. */
export type Commit = {
  sha: string;
  commit: { message: string };
  parents: readonly { sha: string }[];
};

/**
 * The pull request that brought each commit to the branch that ends at `head`, by commit, read from
 * the merge commits. Asking GitHub for each commit would spend, on a large promotion, the 1,000
 * calls an hour that the token of a workflow has. A commit rebased onto the branch is not found.
 */
export function pullRequestsByCommit(commits: readonly Commit[], head: string) {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const branch: Commit[] = [];
  for (let at = bySha.get(head); at; at = bySha.get(at.parents[0]?.sha ?? "")) branch.push(at);

  const found = new Map<string, number>();
  const seen = new Set<string>();
  // The oldest first: what a merge brought is what the branch did not hold before it.
  for (const { sha, commit, parents } of branch.toReversed()) {
    seen.add(sha);
    const merge = /^Merge pull request #(\d+) |\(#(\d+)\)$/.exec(commit.message.split("\n")[0]!);
    const pullRequest = Number(merge?.[1] ?? merge?.[2]);
    if (pullRequest) found.set(sha, pullRequest);
    const brought = parents.slice(1).map((parent) => parent.sha);
    for (let next = brought.pop(); next; next = brought.pop()) {
      const one = bySha.get(next);
      if (!one || seen.has(next)) continue;
      seen.add(next);
      if (pullRequest) found.set(next, pullRequest);
      brought.push(...one.parents.map((parent) => parent.sha));
    }
  }
  return found;
}

/**
 * The title of each pull request, by number, as GitHub writes it under the subject of the merge
 * commit. The merge commit of one merged by other means may not have it.
 */
export function titlesOf(commits: readonly Commit[]) {
  const titles = new Map<number, string>();
  for (const { commit } of commits) {
    const [subject = "", ...body] = commit.message.split(/\r?\n/);
    const number = Number(/^Merge pull request #(\d+) /.exec(subject)?.[1]);
    const title = body.find((line) => line.trim() !== "")?.trim();
    if (number && title) titles.set(number, title);
  }
  return titles;
}

/** The tag of a release on a day: `v2026.12.19`, then `v2026.12.19.2` for a second one. */
export function nextTag(day: Date, existing: ReadonlySet<string>) {
  const base = `v${day.toISOString().slice(0, 10).replaceAll("-", ".")}`;
  if (!existing.has(base)) return base;
  for (let count = 2; ; count++) {
    if (!existing.has(`${base}.${count}`)) return `${base}.${count}`;
  }
}

function areaOf(scope: string | undefined) {
  const first = scope?.split(",")[0]!.trim() ?? "";
  return AREAS.find(([, scopes]) => scopes.includes(first))?.[0] ?? GENERAL;
}

/**
 * The first `limit` lines of a section, in the order they are shown, and how many it leaves out.
 */
function firstLines(areas: ReadonlyMap<string, ReadonlySet<string>>, limit: number) {
  let left = limit;
  const kept = new Map<string, Set<string>>();
  for (const name of [...AREAS.map(([one]) => one), GENERAL]) {
    const lines = [...(areas.get(name) ?? [])];
    if (lines.length === 0) continue;
    kept.set(name, new Set(lines.slice(0, left)));
    left = Math.max(0, left - lines.length);
  }
  const total = [...areas.values()].reduce((count, lines) => count + lines.size, 0);
  return { kept, omitted: total - Math.min(total, limit) };
}

/** The changes of a section, by area: a line each, or folded lists when there are many. */
function listed(areas: ReadonlyMap<string, ReadonlySet<string>>) {
  const named = [...AREAS.map(([name]) => name), GENERAL].flatMap((name) => {
    const lines = areas.get(name);
    return lines && lines.size > 0 ? [{ name, lines: [...lines] }] : [];
  });
  if (named.reduce((count, { lines }) => count + lines.length, 0) <= LINES_IN_VIEW) {
    return named
      .flatMap(({ name, lines }) =>
        lines.map((line) => (name === GENERAL ? `- ${line}` : `- **${name}**: ${line}`)),
      )
      .join("\n");
  }
  return named
    .map(({ name, lines }) => {
      const list = lines.map((line) => `- ${line}`).join("\n");
      // GitHub reads the Markdown inside only after a blank line. The API unfolds this very form
      // for the console, which reads no HTML (apps/api/src/tool/release-notes.ts).
      return `<details>\n<summary><b>${name}</b> (${lines.length})</summary>\n\n${list}\n\n</details>`;
    })
    .join("\n\n");
}

/**
 * The notes of a release, in Markdown: the summary if there is one, then a section per kind, a line per pull request: its title, whose type decides the section. Its commits are the
 * steps of the work, too many and too fine for whoever uses the tool; only one that breaks something
 * is said too. A commit whose pull request has no title with a type makes a line itself. A line is
 * said once. The numbers are links written out: GitHub makes one of `#12` in a release, but not in a
 * file.
 */
export function releaseNotes(
  changes: readonly Change[],
  repository: string,
  summary?: string,
  /** Where the rest is read, when a section is cut to fit (`limit`). */
  more?: { limit: number; url: string },
) {
  const kinds = new Map<string, Map<string, Set<string>>>();
  const add = (kind: string, area: string, line: string) => {
    const areas = kinds.get(kind) ?? new Map<string, Set<string>>();
    kinds.set(kind, areas.set(area, (areas.get(area) ?? new Set()).add(line)));
  };
  const read = (header: string, pullRequest: number | undefined) => {
    const parsed = HEADER.exec(header.trim());
    if (!parsed) return undefined;
    const { type, scope, breaking, subject } = parsed.groups!;
    const number = pullRequest === undefined ? "" : ` (#${pullRequest})`;
    // The subject of a squashed pull request ends with it already.
    const line = `${subject}${subject!.endsWith(number) ? "" : number}`.replaceAll(
      /\(#(\d+)\)/g,
      `([#$1](https://github.com/${repository}/pull/$1))`,
    );
    return { type: type!, area: areaOf(scope), line, breaking: breaking !== undefined };
  };
  for (const { message, pullRequest, title } of changes) {
    const [header = "", ...body] = message.split(/\r?\n/);
    const commit = read(header, pullRequest);
    // A title with no type says no section: its commits speak then, rather than be lost.
    const told = (title === undefined ? undefined : read(title, pullRequest)) ?? commit;
    if (told) add(told.type, told.area, told.line);
    if (told?.breaking) add("breaking", told.area, told.line);
    if (commit && (commit.breaking || body.some((one) => one.startsWith("BREAKING CHANGE:")))) {
      add("breaking", commit.area, commit.line);
    }
  }
  const sections = [["breaking", "⚠️ Breaking changes"] as const, ...SECTIONS].flatMap(
    ([kind, title]) => {
      const areas = kinds.get(kind);
      if (!areas) return [];
      // The breaking changes stay whole: they are what whoever updates must read.
      const { kept, omitted } =
        more && kind !== "breaking" ? firstLines(areas, more.limit) : { kept: areas, omitted: 0 };
      const rest = omitted > 0 ? `\n\n…and ${omitted} more: [all the changes](${more!.url}).` : "";
      return [`### ${title}\n\n${listed(kept)}${rest}`];
    },
  );
  if (sections.length === 0) sections.push("No change for the users of the tool.");
  return [...(summary ? [summary] : []), ...sections].join("\n\n");
}

/**
 * The notes of a release that has a summary: the summary, written for the users, and a link to the
 * commits in place of their list. A summary with no "Before you update" says nothing of what breaks,
 * so the breaking changes then follow it.
 */
function shortNotes(changes: readonly Change[], repository: string, summary: string, url: string) {
  const breaking = /before you update/i.test(summary)
    ? []
    : releaseNotes(changes, repository)
        .split(/\n\n(?=### )/)
        .filter((section) => section.startsWith("### ⚠️"));
  return [summary, ...breaking, `[All commits](${url})`].join("\n\n");
}

/**
 * The short notes when there is a summary. Else the notes with every change if they fit in a release, else the most changes per section that do:
 * the rest is one link away, in the commits of the promotion.
 */
export function releaseNotesThatFit(
  changes: readonly Change[],
  repository: string,
  summary: string | undefined,
  url: string,
  /** What the body holds besides the notes. */
  reserved = 0,
) {
  const room = BODY_LIMIT - reserved;
  if (summary) {
    const short = shortNotes(changes, repository, summary, url);
    if (short.length <= room) return short;
  }
  const whole = releaseNotes(changes, repository, summary);
  if (whole.length <= room) return whole;
  for (const limit of [400, 200, 100, 50, 25, 10, 5, 0]) {
    const cut = releaseNotes(changes, repository, summary, { limit, url });
    if (cut.length <= room) return cut;
  }
  // A summary longer than the room: the notes without it.
  return releaseNotes(changes, repository, undefined, { limit: 0, url });
}

/**
 * The section `## Summary` of the pull request of a promotion, which opens the notes. It ends at the
 * next section, or at the line that comes before the footer of a tool.
 */
export function summaryOf(description: string | null) {
  const [, after] = (description ?? "")
    .replaceAll("\r\n", "\n")
    .replaceAll(/<!--.*?-->/gs, "")
    .split(/^## Summary *$/m);
  return after?.split(/^(?:## |---$)/m)[0]!.trim() || undefined;
}

const INTRO =
  "# Changelog\n\nEach release of `main`, newest first. Its GitHub Release holds the same notes.\n";

/** The changelog with the section of a release on top; what was there stays below it. */
export function withRelease(changelog: string, tag: string, date: string, notes: string) {
  const section = `## ${tag} (${date})\n\n${notes.replaceAll(/^### /gm, "#### ")}\n`;
  const first = changelog.search(/^## /m);
  const past = first === -1 ? "" : `\n${changelog.slice(first)}`;
  return `${INTRO}\n${section}${past}`;
}

/** Calls the API of GitHub with the token of the workflow. */
export async function github<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
    },
  });
  if (!response.ok) throw new Error(`GitHub ${path}: ${response.status} ${await response.text()}`);
  // No content: the answer to a workflow started by name.
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/**
 * The changes that a promotion brought to `main`, read from its merge commit. The commits of its
 * pull request would not do: GitHub gives 250 of them at most.
 */
export async function changesOf(repository: string, merge: string, from?: string) {
  const { parents } = await github<Commit>(`repos/${repository}/commits/${merge}`);
  const [tip, head] = parents;
  if (!tip || !head) throw new Error(`${merge} is not the merge commit of a promotion`);
  // `from`: where the notes start, when earlier promotions have no release (`startOf`).
  const before = { sha: from ?? tip.sha };

  const commits: Commit[] = [];
  for (let page = 1; ; page++) {
    const compared = await github<{ total_commits: number; commits: Commit[] }>(
      `repos/${repository}/compare/${before.sha}...${head.sha}?per_page=100&page=${page}`,
    );
    commits.push(...compared.commits);
    if (commits.length >= compared.total_commits) break;
    // Notes that miss changes say nothing of it: no release rather than a wrong one.
    if (compared.commits.length === 0) {
      throw new Error(`GitHub gave ${commits.length} of ${compared.total_commits} commits`);
    }
  }

  const known = pullRequestsByCommit(commits, head.sha);
  const titles = titlesOf(commits);
  const changes: Change[] = [];
  for (const { sha, commit } of commits) {
    let pullRequest = known.get(sha);
    // Rebased onto dev, as pull requests were before its merge queue. GitHub also names the open
    // pull requests whose branch holds the commit.
    if (pullRequest === undefined && HEADER.test(commit.message.split("\n")[0]!)) {
      type Pull = {
        number: number;
        title: string;
        merged_at: string | null;
        base: { ref: string };
      };
      const pulls = await github<Pull[]>(`repos/${repository}/commits/${sha}/pulls`);
      const merged = pulls.find((pull) => pull.merged_at && pull.base.ref === "dev");
      pullRequest = merged?.number;
      if (merged?.title) titles.set(merged.number, merged.title);
    }
    const title = pullRequest === undefined ? undefined : titles.get(pullRequest);
    changes.push({
      message: commit.message,
      ...(pullRequest ? { pullRequest } : {}),
      ...(title ? { title } : {}),
    });
  }
  return changes;
}

/** More promotions than this are not walked back: no release is that late. */
const MOST_PROMOTIONS_BACK = 20;

/**
 * Where the notes of a release start: the tip of `main` before the promotion, or, when the
 * promotions just before it were never released, the tip before the first of them. The first
 * release of `main` failed to start; the promotion after it must bring the notes and the image of
 * both, not those of the small fix alone. The walk stops at a promotion that has a release, and at
 * the first one that was merged before `release.yml` was on `main`: that one was never meant to
 * be released, or its notes would be those of the whole history.
 */
export async function startOf(
  repository: string,
  tip: string,
  releases: readonly { tag_name: string; body: string | null }[],
) {
  let start = tip;
  const covered: number[] = [];
  for (let step = 0; step < MOST_PROMOTIONS_BACK; step++) {
    const { parents, commit } = await github<Commit>(`repos/${repository}/commits/${start}`);
    const number = Number(/^Merge pull request #(\d+) /.exec(commit.message)?.[1]);
    const [before] = parents;
    if (!number || parents.length < 2 || !before) break;
    if (releasedAs(releases, number)) break;
    try {
      await github(`repos/${repository}/contents/.github/workflows/release.yml?ref=${start}`);
    } catch (error) {
      if (String(error).includes(": 404")) break;
      throw error;
    }
    covered.unshift(number);
    start = before.sha;
  }
  return { start, covered };
}

/** What a release needs of the promotion that made it. */
export type Promotion = {
  number: number;
  body: string | null;
  merged: boolean;
  merge_commit_sha: string;
  base: { ref: string };
};

/**
 * The promotion to release: the pull request of the event, or, in a run by hand, the one whose
 * number was typed (`workflow_dispatch`), read from GitHub.
 */
async function promotionOf(repository: string) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8")) as {
    pull_request?: Promotion;
  };
  if (event.pull_request) return event.pull_request;
  const number = Number(process.env.PROMOTION);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`"${process.env.PROMOTION}" is not the number of a pull request`);
  }
  return await github<Promotion>(`repos/${repository}/pulls/${number}`);
}

/** The tag of the release a promotion made already, if any: a run by hand makes no second one. */
export function releasedAs(
  releases: readonly { tag_name: string; body: string | null }[],
  promotion: number,
) {
  const marker = new RegExp(`^Promotion: #${promotion}\\s*$`, "m");
  return releases.find((release) => marker.test(release.body ?? ""))?.tag_name;
}

/**
 * The newest promotion that a release carries, of those in `releases`: a run by hand for an older
 * one would tag today's date over older commits.
 */
export function latestReleased(releases: readonly { body: string | null }[]) {
  const numbers = releases.flatMap(({ body }) =>
    [...(body ?? "").matchAll(/^Promotion: #(\d+)\s*$/gm)].map((one) => Number(one[1])),
  );
  return numbers.length > 0 ? Math.max(...numbers) : 0;
}

/** Throws when a release carries a promotion newer than `promotion`. */
export function refuseOlder(releases: readonly { body: string | null }[], promotion: number) {
  const newest = latestReleased(releases);
  if (promotion < newest) {
    throw new Error(`#${promotion} is older than #${newest}, which was released already`);
  }
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY!;
  const promotion = await promotionOf(repository);
  if (!promotion.merged || promotion.base.ref !== "main") {
    // An event of the workflow that is no promotion is no error; a run by hand on one is.
    if (process.env.PROMOTION) {
      throw new Error(`#${promotion.number} is not a pull request merged into main`);
    }
    return;
  }

  const releases = await github<{ tag_name: string; body: string | null }[]>(
    `repos/${repository}/releases?per_page=100`,
  );
  const already = releasedAs(releases, promotion.number);
  if (already) {
    if (process.env.PROMOTION) {
      throw new Error(`#${promotion.number} was released already, as ${already}`);
    }
    return;
  }

  // A run by hand for a promotion older than one released already would tag today's date over
  // older commits.
  if (process.env.PROMOTION) refuseOlder(releases, promotion.number);

  const { parents } = await github<Commit>(
    `repos/${repository}/commits/${promotion.merge_commit_sha}`,
  );
  const { start, covered } = await startOf(repository, parents[0]?.sha ?? "", releases);
  const changes = await changesOf(repository, promotion.merge_commit_sha, start);

  const tags = await github<{ name: string }[]>(`repos/${repository}/tags?per_page=100`);
  const tag = nextTag(new Date(), new Set(tags.map((one) => one.name)));
  // Each promotion that this release carries, so that none is released twice.
  // In a comment, which GitHub does not show.
  const promotions = [...covered, promotion.number].map((one) => `Promotion: #${one}`);
  const footer = `\n\n<!--\n${promotions.join("\n")}\n-->`;
  const notes = releaseNotesThatFit(
    changes,
    repository,
    summaryOf(promotion.body),
    `https://github.com/${repository}/commits/${tag}`,
    footer.length,
  );
  const release = await github<{ html_url: string }>(`repos/${repository}/releases`, {
    method: "POST",
    body: JSON.stringify({
      tag_name: tag,
      target_commitish: promotion.merge_commit_sha,
      name: tag,
      body: `${notes}${footer}`,
    }),
  });
  console.log(`Released ${tag}: ${release.html_url}`);
  // The jobs that publish the release read it (release.yml).
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\n`);
}

if (import.meta.main) {
  await main();
}
