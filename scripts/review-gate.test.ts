import { describe, expect, it } from "vitest";

import {
  pullRequestOfQueue,
  type Review,
  statusToWrite,
  verdictOf,
  quotaResets,
  verdictOn,
  waitForQuota,
} from "#scripts/review-gate";

const HEAD = "c0ffee";
const TRUSTED = new Set(["owner", "eunbi-the-ferret[bot]"]);
const APPROVED = "Approved by reviewer: no blocking issue.";
const BLOCKED = "Blocked by reviewer: 1 blocking issue.";

function review(body: string, over: Partial<Review> = {}): Review {
  return { user: { login: "owner" }, body, state: "COMMENTED", commit_id: HEAD, ...over };
}

describe("verdictOf", () => {
  it("reads the state of a review, or the first words of a comment", () => {
    expect(verdictOf(review("", { state: "APPROVED" }))).toBe("approved");
    expect(verdictOf(review("", { state: "CHANGES_REQUESTED" }))).toBe("blocked");
    expect(verdictOf(review(APPROVED))).toBe("approved");
    expect(verdictOf(review(BLOCKED))).toBe("blocked");
  });

  it("decides nothing from another comment, or from a review taken back", () => {
    expect(verdictOf(review(""))).toBeUndefined();
    expect(verdictOf({ state: "COMMENTED", body: null })).toBeUndefined();
    expect(verdictOf(review("Not approved by reviewer yet"))).toBeUndefined();
    expect(verdictOf(review("> Approved by reviewer: no blocking issue."))).toBeUndefined();
    expect(verdictOf(review(APPROVED, { state: "DISMISSED" }))).toBeUndefined();
    expect(verdictOf(review(APPROVED, { state: "PENDING" }))).toBeUndefined();
  });
});

describe("verdictOn", () => {
  it("accepts the approval of the last commit", () => {
    expect(verdictOn(HEAD, [review(APPROVED)], TRUSTED)).toBe("approved");
    const bot = review("", { user: { login: "eunbi-the-ferret[bot]" }, state: "APPROVED" });
    expect(verdictOn(HEAD, [bot], TRUSTED)).toBe("approved");
  });

  it("does not carry an approval over to a commit pushed after it", () => {
    expect(verdictOn(HEAD, [review(APPROVED, { commit_id: "0ld" })], TRUSTED)).toBeUndefined();
    expect(verdictOn(HEAD, [review(APPROVED, { commit_id: null })], TRUSTED)).toBeUndefined();
  });

  it("keeps the last verdict, whatever is said after it", () => {
    expect(verdictOn(HEAD, [review(APPROVED), review(BLOCKED)], TRUSTED)).toBe("blocked");
    expect(verdictOn(HEAD, [review(BLOCKED), review(APPROVED)], TRUSTED)).toBe("approved");
    expect(verdictOn(HEAD, [review(APPROVED), review("")], TRUSTED)).toBe("approved");
  });

  it("ignores the review of someone who cannot push to the repository", () => {
    const stranger = { user: { login: "stranger" }, state: "APPROVED" };
    expect(verdictOn(HEAD, [review("", stranger)], TRUSTED)).toBeUndefined();
    expect(verdictOn(HEAD, [review(BLOCKED), review("", stranger)], TRUSTED)).toBe("blocked");
    expect(verdictOn(HEAD, [review(APPROVED, { user: null })], TRUSTED)).toBeUndefined();
  });
});

describe("pullRequestOfQueue", () => {
  it("reads the number in the name of a branch of the queue", () => {
    const branch = "gh-readonly-queue/dev/pr-1059-67d626158359b74ec93bcb64fd9777d7df7e9b02";
    expect(pullRequestOfQueue(branch)).toBe(1059);
    expect(pullRequestOfQueue(`refs/heads/${branch}`)).toBe(1059);
  });

  it("reads nothing in another branch", () => {
    expect(pullRequestOfQueue("task/pr-12-abc")).toBeUndefined();
    expect(pullRequestOfQueue("gh-readonly-queue/main/pr-12-abc")).toBeUndefined();
  });
});

describe("statusToWrite", () => {
  it("writes a verdict once", () => {
    expect(statusToWrite("approved", undefined)?.state).toBe("success");
    expect(statusToWrite("blocked", undefined)?.state).toBe("failure");
    expect(statusToWrite("approved", "success")).toBeUndefined();
    expect(statusToWrite("blocked", "failure")).toBeUndefined();
  });

  it("changes the status with the verdict", () => {
    expect(statusToWrite("approved", "failure")?.state).toBe("success");
    expect(statusToWrite("blocked", "success")?.state).toBe("failure");
    // The approval was dismissed.
    expect(statusToWrite(undefined, "success")?.state).toBe("failure");
  });

  it("leaves a commit nobody reviewed without a status, except in the queue", () => {
    expect(statusToWrite(undefined, undefined)).toBeUndefined();
    expect(statusToWrite(undefined, undefined, true)?.state).toBe("failure");
  });
});

describe("waitForQuota", () => {
  const NOW = Date.parse("2026-12-26T20:53:42Z");
  const answer = (status: number, headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (name: string) => headers[name] ?? null },
  });

  it("waits until the quota comes back when that is soon", () => {
    const reset = String(NOW / 1000 + 120);
    expect(
      waitForQuota(
        answer(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }),
        "",
        NOW,
      ),
    ).toBe(121_000);
    expect(waitForQuota(answer(429, { "retry-after": "30" }), "", NOW)).toBe(30_000);
    expect(waitForQuota(answer(403), "API rate limit exceeded for installation", NOW)).toBe(60_000);
  });

  it("gives up when the quota comes back after the limit, to hold no runner for an hour", () => {
    const reset = String(NOW / 1000 + 1800);
    expect(
      waitForQuota(
        answer(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }),
        "",
        NOW,
      ),
    ).toBeUndefined();
  });

  it("leaves any other refusal to fail at once", () => {
    expect(
      waitForQuota(answer(403), "Resource not accessible by integration", NOW),
    ).toBeUndefined();
    expect(waitForQuota(answer(404), "rate limit", NOW)).toBeUndefined();
    expect(waitForQuota(answer(500), "", NOW)).toBeUndefined();
  });
});

describe("quotaResets", () => {
  const headers = (values: Record<string, string>) => ({
    get: (name: string) => values[name] ?? null,
  });

  it("says when the quota comes back, so that the next run need not guess", () => {
    expect(quotaResets(headers({ "x-ratelimit-reset": "1798324106" }))).toBe(
      " (the quota resets at 2026-12-26T22:28:26.000Z)",
    );
    expect(quotaResets(headers({ "retry-after": "30" }))).toBe(" (retry after 30 s)");
    expect(quotaResets(headers({}))).toBe("");
  });
});
