import { describe, expect, it } from "vitest";

import type { Review } from "#scripts/review-gate";
import { bodyFor, scopeOf, SIGNER, signatureFor } from "#scripts/sign-review";

const HEAD = "c0ffee";
const ADMINS = new Set(["owner"]);
const APPROVED = "Approved by reviewer: no blocking issue.";
const BLOCKED = "Blocked by reviewer: 1 blocking issue.";

function review(body: string, over: Partial<Review> = {}): Review {
  return { user: { login: "owner" }, body, state: "COMMENTED", commit_id: HEAD, ...over };
}

function signed(state: "APPROVED" | "CHANGES_REQUESTED", over: Partial<Review> = {}): Review {
  return review("", { user: { login: SIGNER }, state, ...over });
}

describe("signatureFor", () => {
  it("signs the verdict of an administrator on the last commit", () => {
    expect(signatureFor(HEAD, [review(APPROVED)], ADMINS)).toBe("APPROVE");
    expect(signatureFor(HEAD, [review(BLOCKED)], ADMINS)).toBe("REQUEST_CHANGES");
    expect(signatureFor(HEAD, [review("", { state: "APPROVED" })], ADMINS)).toBe("APPROVE");
  });

  it("signs a verdict once", () => {
    expect(signatureFor(HEAD, [review(APPROVED), signed("APPROVED")], ADMINS)).toBeUndefined();
    expect(
      signatureFor(HEAD, [review(BLOCKED), signed("CHANGES_REQUESTED")], ADMINS),
    ).toBeUndefined();
  });

  it("follows the administrator when the verdict changes", () => {
    const approvedThenBlocked = [review(APPROVED), signed("APPROVED"), review(BLOCKED)];
    expect(signatureFor(HEAD, approvedThenBlocked, ADMINS)).toBe("REQUEST_CHANGES");
    const blockedThenApproved = [review(BLOCKED), signed("CHANGES_REQUESTED"), review(APPROVED)];
    expect(signatureFor(HEAD, blockedThenApproved, ADMINS)).toBe("APPROVE");
  });

  it("refuses an approval it signed once the verdict is taken back", () => {
    const edited = [review("Looks fine"), signed("APPROVED")];
    expect(signatureFor(HEAD, edited, ADMINS)).toBe("REQUEST_CHANGES");
    const dismissed = [review(APPROVED, { state: "DISMISSED" }), signed("APPROVED")];
    expect(signatureFor(HEAD, dismissed, ADMINS)).toBe("REQUEST_CHANGES");
    // Already refused: nothing more to post.
    expect(signatureFor(HEAD, [...edited, signed("CHANGES_REQUESTED")], ADMINS)).toBeUndefined();
  });

  it("signs nothing without a verdict on the last commit", () => {
    expect(signatureFor(HEAD, [], ADMINS)).toBeUndefined();
    expect(signatureFor(HEAD, [review("Looks fine")], ADMINS)).toBeUndefined();
    expect(signatureFor(HEAD, [review(APPROVED, { commit_id: "0ld" })], ADMINS)).toBeUndefined();
    expect(signatureFor(HEAD, [review(APPROVED, { state: "DISMISSED" })], ADMINS)).toBeUndefined();
  });

  it("never signs the verdict of someone who is not an administrator", () => {
    const stranger = review(APPROVED, { user: { login: "stranger" } });
    expect(signatureFor(HEAD, [stranger], ADMINS)).toBeUndefined();
    expect(signatureFor(HEAD, [review(APPROVED, { user: null })], ADMINS)).toBeUndefined();
    // The App's own approval is no verdict to sign: with no administrator's behind it, it is refused.
    expect(signatureFor(HEAD, [signed("APPROVED")], ADMINS)).toBe("REQUEST_CHANGES");
    expect(signatureFor(HEAD, [signed("CHANGES_REQUESTED")], ADMINS)).toBeUndefined();
    // A stranger's approval after a refusal changes nothing.
    expect(signatureFor(HEAD, [review(BLOCKED), stranger], ADMINS)).toBe("REQUEST_CHANGES");
  });
});

describe("bodyFor", () => {
  it("starts with the words the gate reads, and names the review it signs", () => {
    const url = "https://github.com/o/r/pull/1#pullrequestreview-2";
    expect(bodyFor("APPROVE", url)).toBe(`Approved by reviewer: signed for the review ${url}.`);
    expect(bodyFor("REQUEST_CHANGES", url)).toMatch(/^Blocked by reviewer: /);
    expect(bodyFor("REQUEST_CHANGES", undefined)).toMatch(/^Blocked by reviewer: .*taken back/);
  });
});

describe("scopeOf", () => {
  it("looks at no pull request after a run of the queue", () => {
    expect(scopeOf({ event: "merge_group" })).toEqual([]);
  });

  it("looks at the pull request of a review, and at all of them when it cannot tell which", () => {
    expect(scopeOf({ event: "pull_request_review", pull_requests: [{ number: 7 }] })).toEqual([7]);
    expect(scopeOf({ event: "pull_request_review", pull_requests: [] })).toBe("all");
    expect(scopeOf({ event: "push" })).toBe("all");
    expect(scopeOf(undefined)).toBe("all");
  });
});
