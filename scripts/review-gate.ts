/**
 * Says on a pull request to `dev` whether its last commit is approved, as the commit status
 * `reviewer-approval` (`.github/workflows/review.yml`), which the rules of `dev` require (ADR 0063).
 *
 * GitHub's own required review cannot be used: the agents open and review pull requests with the
 * account of the owner, and GitHub refuses that an author approves their own pull request. So a
 * verdict is an approval of GitHub or a review whose text starts with `Approved by reviewer`, and
 * it holds for the commit it was given on: a commit pushed afterwards has no status, and waits.
 */
import { readFileSync } from "node:fs";

/** The name of the status. No job may have it: the rules would take its check for the status. */
export const CONTEXT = "reviewer-approval";

/** The App that posts the reviews from the owner's machine: no collaborator, but trusted. */
const REVIEW_BOT = "eunbi-the-ferret[bot]";

export type Review = {
  user: { login: string } | null;
  body: string | null;
  state: string;
  /** Null once the commit is gone from GitHub. */
  commit_id: string | null;
};

export type Verdict = "approved" | "blocked";

/** What one review decides. A plain comment, or the answers to a thread, decide nothing. */
export function verdictOf({ state, body }: Pick<Review, "state" | "body">): Verdict | undefined {
  if (state === "DISMISSED" || state === "PENDING") return undefined;
  if (state === "APPROVED") return "approved";
  if (state === "CHANGES_REQUESTED") return "blocked";
  const text = (body ?? "").trimStart();
  if (/^approved by reviewer\b/i.test(text)) return "approved";
  if (/^blocked by reviewer\b/i.test(text)) return "blocked";
  return undefined;
}

/**
 * The verdict on a commit: the last one given on it, the reviews being in the order of GitHub, the
 * oldest first. The repository is public, and anyone may review: only `trusted` people count.
 */
export function verdictOn(
  commit: string,
  reviews: readonly Review[],
  trusted: ReadonlySet<string>,
) {
  return reviews
    .filter((review) => review.commit_id === commit && trusted.has(review.user?.login ?? ""))
    .map(verdictOf)
    .findLast((verdict) => verdict !== undefined);
}

/** The pull request of a branch of the merge queue: `gh-readonly-queue/dev/pr-<number>-<base>`. */
export function pullRequestOfQueue(ref: string) {
  const found = /^(?:refs\/heads\/)?gh-readonly-queue\/dev\/pr-(\d+)-[0-9a-f]+$/.exec(ref);
  return found ? Number(found[1]) : undefined;
}

type Status = { state: "success" | "failure"; description: string };

/**
 * The status to write, or none when the one there already says it. A commit nobody reviewed is left
 * without a status, which blocks as well: a red cross would say that something is wrong. In the
 * queue (`answer`) a refusal is written, or the entry would wait for the status until it times out.
 */
export function statusToWrite(
  verdict: Verdict | undefined,
  current: string | undefined,
  answer = false,
): Status | undefined {
  if (verdict === "approved") {
    return current === "success"
      ? undefined
      : { state: "success", description: "The last commit is approved" };
  }
  if (current === "failure" || (verdict === undefined && current === undefined && !answer)) {
    return undefined;
  }
  return {
    state: "failure",
    description:
      verdict === "blocked" ? "The reviewer asks for changes" : "The last commit is not approved",
  };
}

type PullRequest = { number: number; head: { sha: string }; base: { ref: string } };

/**
 * How long to wait before asking again, when GitHub refuses a request for want of quota; none when
 * the refusal is of another kind, or when the quota comes back later than `limit`: the job then
 * ends in error, with the time to run it again, rather than hold a runner for most of an hour.
 * The token of a workflow has 1 000 requests an hour for the whole repository, all runs together.
 */
export function waitForQuota(
  response: { status: number; headers: { get(name: string): string | null } },
  text: string,
  now: number,
  limit = 3 * 60_000,
) {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const asked = Number(response.headers.get("retry-after"));
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  if (!/rate limit/i.test(text) && !exhausted && !asked) return undefined;
  const wait = asked > 0 ? asked * 1000 : reset > 0 ? reset * 1000 - now + 1000 : 60_000;
  return wait <= limit ? Math.max(wait, 1000) : undefined;
}

/** When the quota comes back, from the headers of GitHub, for the error that says it ran out. */
export function quotaResets(headers: { get(name: string): string | null }) {
  const reset = Number(headers.get("x-ratelimit-reset"));
  const after = Number(headers.get("retry-after"));
  if (reset > 0) return ` (the quota resets at ${new Date(reset * 1000).toISOString()})`;
  if (after > 0) return ` (retry after ${after} s)`;
  return "";
}

async function github<T>(path: string, init: RequestInit = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`https://api.github.com/${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
      },
    });
    if (response.ok) return (await response.json()) as T;
    const text = await response.text();
    const wait = waitForQuota(response, text, Date.now());
    if (wait === undefined || attempt >= 3) {
      throw new Error(`GitHub ${path}: ${response.status} ${text}${quotaResets(response.headers)}`);
    }
    console.log(`Quota of the API used up: waiting ${Math.ceil(wait / 1000)} s.`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function all<T>(path: string) {
  const found: T[] = [];
  for (let page = 1; ; page++) {
    const next = await github<T[]>(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    found.push(...next);
    if (next.length < 100) return found;
  }
}

/** What the repository said of a login, kept for the run: the same few people review every pull request. */
const permissions = new Map<string, string>();

/** Those who can push to the repository. A login GitHub does not know is trusted with nothing. */
async function trustedAmong(repository: string, logins: ReadonlySet<string>) {
  const trusted = new Set<string>();
  for (const login of logins) {
    if (login === REVIEW_BOT) trusted.add(login);
    else if (!login.endsWith("[bot]")) {
      let permission = permissions.get(login);
      if (permission === undefined) {
        ({ permission } = await github<{ permission: string }>(
          `repos/${repository}/collaborators/${login}/permission`,
        ));
        permissions.set(login, permission);
      }
      if (permission === "admin" || permission === "write") trusted.add(login);
    }
  }
  return trusted;
}

/**
 * Writes the status of a pull request on its last commit, or on the one the queue tests. It reads
 * again after it writes, until nothing is left to write: a review posted meanwhile has a run of its
 * own, whose status this one may have replaced with an older verdict.
 */
async function report(repository: string, pull: PullRequest, queued?: string) {
  const commit = queued ?? pull.head.sha;
  for (let attempt = 0; attempt < 5; attempt++) {
    const reviews = (await all<Review>(`repos/${repository}/pulls/${pull.number}/reviews`)).filter(
      (review) => review.commit_id === pull.head.sha && verdictOf(review) !== undefined,
    );
    const authors = new Set(reviews.flatMap((review) => review.user?.login ?? []));
    const verdict = verdictOn(pull.head.sha, reviews, await trustedAmong(repository, authors));

    const { statuses } = await github<{ statuses: { context: string; state: string }[] }>(
      `repos/${repository}/commits/${commit}/status?per_page=100`,
    );
    const current = statuses.find((status) => status.context === CONTEXT)?.state;
    const status = statusToWrite(verdict, current, queued !== undefined);
    console.log(
      `#${pull.number} ${commit}: ${verdict ?? "no verdict"}, ${status?.state ?? "kept"}`,
    );
    if (!status) return;
    await github(`repos/${repository}/statuses/${commit}`, {
      method: "POST",
      body: JSON.stringify({ ...status, context: CONTEXT }),
    });
  }
  throw new Error(`The status of ${commit} does not settle`);
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY!;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8")) as {
    pull_request?: { number: number };
    merge_group?: { head_ref: string; head_sha: string };
  };
  const read = (number: number) => github<PullRequest>(`repos/${repository}/pulls/${number}`);

  if (event.merge_group) {
    const { head_ref, head_sha } = event.merge_group;
    const number = pullRequestOfQueue(head_ref);
    if (number === undefined) throw new Error(`No pull request in the name of ${head_ref}`);
    await report(repository, await read(number), head_sha);
  } else if (event.pull_request) {
    // Read again: the event may be older than the last push.
    const pull = await read(event.pull_request.number);
    await report(repository, pull);
    // Already in the queue: a refusal must reach the commits that the queue tests.
    const branches = await github<{ object: { sha: string } }[]>(
      `repos/${repository}/git/matching-refs/heads/gh-readonly-queue/dev/pr-${pull.number}-`,
    );
    for (const { object } of branches) await report(repository, pull, object.sha);
  } else {
    // A push to dev: every open pull request, which makes up for a missed event, except those whose
    // status already refuses: a refusal blocks and is never stale in the dangerous way, and the next
    // review of the pull request, or the run of the queue, settles it. Reading every review of every
    // pull request after each of ten merges an hour used up the quota of the token (#2031); the
    // approvals are kept in sight, a review taken back whose event was missed must still turn a
    // success into a refusal.
    for (const pull of await all<PullRequest>(`repos/${repository}/pulls?state=open&base=dev`)) {
      try {
        const { statuses } = await github<{ statuses: { context: string; state: string }[] }>(
          `repos/${repository}/commits/${pull.head.sha}/status?per_page=100`,
        );
        if (statuses.some((status) => status.context === CONTEXT && status.state === "failure")) {
          continue;
        }
        await report(repository, pull);
      } catch (error) {
        // The others are still read; the run ends in error.
        console.error(`#${pull.number}: ${String(error)}`);
        process.exitCode = 1;
      }
    }
  }
}

if (import.meta.main) {
  await main();
}
