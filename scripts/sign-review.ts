/**
 * Signs the reviewer's verdict with the GitHub App of the agents (`.github/workflows/sign-review.yml`,
 * ADR 0073). The cloud sessions can only post with the account of the owner, so their verdict is a
 * comment that GitHub does not take for an approval. This copies the last verdict of an administrator
 * on the last commit of each open pull request to `dev` as a review of the App: an approval, or a
 * request for changes. It never decides anything itself.
 */
import { readFileSync } from "node:fs";

import {
  type Review,
  verdictOf,
  verdictOn,
  type Verdict,
  quotaResets,
  waitForQuota,
} from "#scripts/review-gate";

/** The App that signs. Its reviews are read back, so that a verdict is signed once. */
export const SIGNER = "eunbi-the-ferret[bot]";

export type SignEvent = "APPROVE" | "REQUEST_CHANGES";

/**
 * What the App posts on a commit: the last verdict that one of the `admins` gave on it, unless the
 * App already gave the same one. `admins` never holds the App itself. An approval the App signed
 * whose verdict was then taken back (edited into a plain comment, dismissed) is refused: without it,
 * the App's approval would keep `reviewer-approval` green on its own.
 */
export function signatureFor(
  commit: string,
  reviews: readonly Review[],
  admins: ReadonlySet<string>,
): SignEvent | undefined {
  const asked = verdictOn(commit, reviews, admins);
  const signed: Verdict | undefined = verdictOn(commit, reviews, new Set([SIGNER]));
  if (asked === undefined) return signed === "approved" ? "REQUEST_CHANGES" : undefined;
  if (signed === asked) return undefined;
  return asked === "approved" ? "APPROVE" : "REQUEST_CHANGES";
}

/**
 * The text of the App's review, in the words the gate reads: the review it signs, or, with none,
 * that the verdict it had signed was taken back.
 */
export function bodyFor(event: SignEvent, source: string | undefined) {
  if (source === undefined) return "Blocked by reviewer: the verdict signed here was taken back.";
  const verdict = event === "APPROVE" ? "Approved by reviewer" : "Blocked by reviewer";
  return `${verdict}: signed for the review ${source}.`;
}

type PullRequest = {
  number: number;
  state?: string;
  base?: { ref: string };
  head: { sha: string; repo: { full_name: string } | null };
};

type FullReview = Review & { html_url: string };

async function github<T>(token: string, path: string, init: RequestInit = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`https://api.github.com/${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
      },
    });
    if (response.ok) return (await response.json()) as T;
    const text = await response.text();
    // The quota of the token of a workflow is shared by every run of the repository.
    const wait = waitForQuota(response, text, Date.now());
    if (wait === undefined || attempt >= 3) {
      throw new Error(`GitHub ${path}: ${response.status} ${text}${quotaResets(response.headers)}`);
    }
    console.log(`Quota of the API used up: waiting ${Math.ceil(wait / 1000)} s.`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function all<T>(token: string, path: string) {
  const found: T[] = [];
  for (let page = 1; ; page++) {
    const next = await github<T[]>(
      token,
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    found.push(...next);
    if (next.length < 100) return found;
  }
}

/** The administrators among the authors: only they can ask for a signature. */
async function adminsAmong(token: string, repository: string, logins: ReadonlySet<string>) {
  const admins = new Set<string>();
  for (const login of logins) {
    if (login.endsWith("[bot]")) continue;
    const { permission } = await github<{ permission: string }>(
      token,
      `repos/${repository}/collaborators/${login}/permission`,
    );
    if (permission === "admin") admins.add(login);
  }
  return admins;
}

async function sign(read: string, write: string, repository: string, pull: PullRequest) {
  // A fork gets no signature: its branch is not the owner's. Nor a pull request that is closed or
  // aimed elsewhere than `dev`, which the list of the open ones never held and one read may.
  if (pull.head.repo?.full_name !== repository) return;
  if (pull.state !== undefined && (pull.state !== "open" || pull.base?.ref !== "dev")) return;
  const commit = pull.head.sha;
  const reviews = await all<FullReview>(read, `repos/${repository}/pulls/${pull.number}/reviews`);
  const authors = new Set(
    reviews.filter((review) => review.commit_id === commit).flatMap((r) => r.user?.login ?? []),
  );
  const admins = await adminsAmong(read, repository, authors);
  const event = signatureFor(commit, reviews, admins);
  if (!event) return;
  // The review whose verdict is signed: the last one that gave a verdict, not a later comment.
  const source = reviews.findLast(
    (review) =>
      review.commit_id === commit &&
      admins.has(review.user?.login ?? "") &&
      verdictOf(review) !== undefined,
  );
  await github(write, `repos/${repository}/pulls/${pull.number}/reviews`, {
    method: "POST",
    body: JSON.stringify({
      commit_id: commit,
      event,
      body: bodyFor(event, source?.html_url),
    }),
  });
  console.log(`#${pull.number} ${commit}: ${event}`);
}

/**
 * The pull requests to look at for the run of `Review` that woke this one: none for a run of the
 * queue (it signs nothing: a review has its own run), the one of a review for that review, and all
 * for a push to `dev`, which makes up for a missed event. Reading every open pull request after each
 * run of `Review` made hundreds of requests a run, and used up the quota of the token.
 */
export function scopeOf(run: { event: string; pull_requests?: { number: number }[] } | undefined) {
  if (run?.event === "merge_group") return [];
  if (run?.event === "pull_request_review" && run.pull_requests?.length) {
    return run.pull_requests.map((pull) => pull.number);
  }
  return "all" as const;
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY!;
  // The token of the App reads as well as posts: the one of the workflow has 1 000 requests an hour
  // for the whole repository, all runs together, and this job asked for far more than that (#2031).
  // The App's own quota is apart. It reads what it needs of a pull request, and only posts reviews.
  const write = process.env.SIGNER_TOKEN!;
  const read = write;
  const { workflow_run: run } = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8"),
  ) as {
    workflow_run?: { event: string; pull_requests?: { number: number }[] };
  };
  const scope = scopeOf(run);
  const pulls =
    scope === "all"
      ? await all<PullRequest>(read, `repos/${repository}/pulls?state=open&base=dev`)
      : await Promise.all(
          scope.map((number) => github<PullRequest>(read, `repos/${repository}/pulls/${number}`)),
        );
  for (const pull of pulls) {
    try {
      await sign(read, write, repository, pull);
    } catch (error) {
      console.error(`#${pull.number}: ${String(error)}`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  await main();
}
