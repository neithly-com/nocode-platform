import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  childrenFinish,
  claimsOf,
  defaultStatus,
  fieldsOfLabels,
  issueOfBranch,
  issuesClosedBy,
  issuesPartOf,
  levelOf,
  parentStatus,
  parentStatusPlaced,
  plan,
  type Pull,
  startingStatus,
  STATUS,
  statusOfOpen,
} from "#scripts/project-status";

const repository = "neithly-com/neithly-studio";

function pullRequest(
  base: string,
  action: string,
  { merged = false, draft = false, body = "", head = "feat/12-topic" } = {},
) {
  return {
    action,
    pull_request: { number: 99, draft, merged, body, base: { ref: base }, head: { ref: head } },
  };
}

describe("issueOfBranch", () => {
  it("reads the issue of a branch named by the type of its first commit", () => {
    expect(issueOfBranch("feat/12-fastapi-template")).toBe(12);
    expect(issueOfBranch("fix/7")).toBe(7);
    expect(issueOfBranch("docs/12-readme")).toBe(12);
  });

  it("reads the issue of a branch named by the type of its issue", () => {
    expect(issueOfBranch("task/12-fastapi-template")).toBe(12);
    expect(issueOfBranch("feature/7-guests")).toBe(7);
    expect(issueOfBranch("bug/30")).toBe(30);
    expect(issueOfBranch("epic/4-extensions")).toBe(4);
  });

  it("finds none in another branch, or a number that is not the issue", () => {
    expect(issueOfBranch("feat/fastapi")).toBeUndefined();
    expect(issueOfBranch("feat/12fastapi")).toBeUndefined();
    expect(issueOfBranch("promote/staging-b97821de")).toBeUndefined();
    expect(issueOfBranch("wip/12-readme")).toBeUndefined();
    expect(issueOfBranch("tasks/12-readme")).toBeUndefined();
    expect(issueOfBranch("claude/feat/12-topic")).toBeUndefined();
  });
});

describe("issuesClosedBy", () => {
  it("reads every closing keyword GitHub knows, in any case", () => {
    const text = "Closes #1, fixes #2 and Resolved: #3.\nclose #4 FIX #5 resolves #6";
    expect([...issuesClosedBy(text, repository)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("takes this repository named in full, and not another one", () => {
    const text = "Fixes neithly-com/neithly-studio#8, fixes other/repo#9";
    expect([...issuesClosedBy(text, repository)]).toEqual([8]);
  });

  it("leaves a mention that closes nothing", () => {
    expect([...issuesClosedBy("See #4, part of #5, closest #6", repository)]).toEqual([]);
  });
});

describe("plan", () => {
  it("puts the issue of a new branch in progress", () => {
    expect(plan("create", { ref: "fix/3-drop", ref_type: "branch" }, repository)).toEqual({
      kind: "issues",
      issues: [3],
      status: STATUS.inProgress,
    });
    expect(plan("create", { ref: "fix/3-drop", ref_type: "tag" }, repository)).toBeUndefined();
    expect(plan("create", { ref: "dev-2", ref_type: "branch" }, repository)).toBeUndefined();
  });

  it("moves the issues of a pull request to dev in review; the merge is a push to dev", () => {
    const body = "Closes #13";
    expect(plan("pull_request", pullRequest("dev", "opened", { body }), repository)).toEqual({
      kind: "issues",
      issues: [13, 12],
      status: STATUS.inReview,
    });
    expect(
      plan("pull_request", pullRequest("dev", "closed", { body, merged: true }), repository),
    ).toBeUndefined();
  });

  it("leaves a draft, a pull request closed without a merge, and one with no issue", () => {
    const draft = pullRequest("dev", "opened", { draft: true });
    expect(plan("pull_request", draft, repository)).toBeUndefined();
    expect(plan("pull_request", pullRequest("dev", "closed"), repository)).toBeUndefined();
    const none = pullRequest("dev", "opened", { head: "docs/readme" });
    expect(plan("pull_request", none, repository)).toBeUndefined();
  });

  it("puts a draft made ready in review", () => {
    expect(plan("pull_request", pullRequest("dev", "ready_for_review"), repository)).toEqual({
      kind: "issues",
      issues: [12],
      status: STATUS.inReview,
    });
  });

  it("puts in review an issue named once the pull request is open, unless it is closed", () => {
    const edited = pullRequest("dev", "edited", { body: "Closes #30", head: "claude/topic" });
    expect(plan("pull_request", edited, repository)).toEqual({
      kind: "issues",
      issues: [30],
      status: STATUS.inReview,
    });
    const part = pullRequest("dev", "edited", { body: "Part of #30", head: "task/30-topic" });
    expect(plan("pull_request", part, repository)).toBeUndefined();
    const closed = { ...edited, pull_request: { ...edited.pull_request, state: "closed" } };
    expect(plan("pull_request", closed, repository)).toBeUndefined();
  });

  it("reads the project again after a push to dev, staging or main, a promotion included", () => {
    for (const branch of ["dev", "staging", "main"]) {
      expect(plan("push", { ref: `refs/heads/${branch}` }, repository)).toEqual({
        kind: "reconcile",
      });
    }
    expect(plan("push", { ref: "refs/heads/feature/12-topic" }, repository)).toBeUndefined();
  });

  it("triages a new, reopened, moved or relabelled issue", () => {
    for (const action of ["opened", "reopened", "transferred", "labeled", "unlabeled"]) {
      expect(plan("issues", { action, issue: { number: 5 } }, repository)).toEqual({
        kind: "triage",
        issue: 5,
      });
    }
    expect(plan("issues", { action: "edited", issue: { number: 5 } }, repository)).toBeUndefined();
  });

  it("reads the project again when an issue is closed by hand, or when asked to", () => {
    expect(plan("issues", { action: "closed", issue: { number: 5 } }, repository)).toEqual({
      kind: "reconcile",
    });
    expect(plan("workflow_dispatch", {}, repository)).toEqual({ kind: "reconcile" });
  });

  it("does nothing for a promotion still open, or a pull request to another branch", () => {
    expect(plan("pull_request", pullRequest("main", "opened"), repository)).toBeUndefined();
    const other = pullRequest("feat/12-topic", "closed", { merged: true });
    expect(plan("pull_request", other, repository)).toBeUndefined();
  });
});

describe("defaultStatus", () => {
  it("makes a bug or a task ready, plans a feature or an epic", () => {
    expect(defaultStatus("Bug")).toBe(STATUS.ready);
    expect(defaultStatus("Task")).toBe(STATUS.ready);
    expect(defaultStatus("Feature")).toBe(STATUS.planned);
    expect(defaultStatus("Epic")).toBe(STATUS.planned);
  });

  it("leaves an issue with no type, or a type it does not know, as an idea", () => {
    expect(defaultStatus(null)).toBe(STATUS.idea);
    expect(defaultStatus(undefined)).toBe(STATUS.idea);
    expect(defaultStatus("Question")).toBe(STATUS.idea);
  });
});

describe("fieldsOfLabels", () => {
  it("reads the area and the priority of the labels, the first area first", () => {
    expect(fieldsOfLabels(["priority:high", "area:web", "area:api"])).toEqual({
      Area: "web",
      Priority: "high",
    });
  });

  it("gives nothing for a field no label names", () => {
    expect(fieldsOfLabels(["documentation"])).toEqual({ Area: undefined, Priority: undefined });
  });
});

describe("issuesPartOf", () => {
  it("reads the issues a text takes part in, and not those it closes", () => {
    const text = "Closes #1\nPart of #2, towards other/repo#3, refs neithly-com/neithly-studio#4";
    expect([...issuesPartOf(text, repository)]).toEqual([2, 4]);
  });
});

describe("levelOf", () => {
  it("says the furthest branch the code reached", () => {
    expect(levelOf(false, false)).toBe(STATUS.onDev);
    expect(levelOf(true, false)).toBe(STATUS.onStaging);
    expect(levelOf(true, true)).toBe(STATUS.released);
  });
});

describe("parentStatus", () => {
  it("follows the lowest sub-issue once all are on dev or further", () => {
    expect(parentStatus(["On dev", "On staging"])).toBe(STATUS.onDev);
    expect(parentStatus(["On staging", "Released"])).toBe(STATUS.onStaging);
    expect(parentStatus(["Released", "Released"])).toBe(STATUS.released);
  });

  it("is in progress as soon as one sub-issue is past ready", () => {
    expect(parentStatus(["Ready", "In progress"])).toBe(STATUS.inProgress);
    expect(parentStatus(["Ready", "On dev"])).toBe(STATUS.inProgress);
    expect(parentStatus(["In review", "Planned"])).toBe(STATUS.inProgress);
  });

  it("leaves a parent whose sub-issues have not started, or that has none", () => {
    expect(parentStatus(["Ready", "Planned"])).toBeUndefined();
    expect(parentStatus([undefined, "Idea"])).toBeUndefined();
    expect(parentStatus([])).toBeUndefined();
  });
});

describe("parentStatusPlaced", () => {
  it("does not wait for a sub-issue closed by hand, which no pull request places", () => {
    expect(
      parentStatusPlaced([
        { status: "On staging", byHand: false },
        { status: "On staging", byHand: false },
        { status: "On dev", byHand: true },
      ]),
    ).toBe(STATUS.onStaging);
  });

  it("still waits for a sub-issue that a pull request places", () => {
    expect(
      parentStatusPlaced([
        { status: "On staging", byHand: false },
        { status: "On dev", byHand: false },
      ]),
    ).toBe(STATUS.onDev);
  });

  it("does not wait for a sub-issue given up (closed as not planned)", () => {
    expect(
      parentStatusPlaced([
        { status: "On staging", byHand: false },
        { status: "On dev", byHand: false, givenUp: true },
      ]),
    ).toBe(STATUS.onStaging);
  });

  it("follows the sub-issues closed by hand when there is no other", () => {
    expect(parentStatusPlaced([{ status: "On dev", byHand: true }])).toBe(STATUS.onDev);
  });
});

describe("startingStatus", () => {
  it("gives the status of its type to an issue the project left with none or in Idea", () => {
    expect(startingStatus(undefined, "Bug")).toBe(STATUS.ready);
    expect(startingStatus(STATUS.idea, "Task")).toBe(STATUS.ready);
    expect(startingStatus(STATUS.idea, "Feature")).toBe(STATUS.planned);
    expect(startingStatus(undefined, null)).toBe(STATUS.idea);
  });

  it("leaves an idea with no type, and an issue placed already", () => {
    expect(startingStatus(STATUS.idea, null)).toBeUndefined();
    expect(startingStatus(STATUS.planned, "Bug")).toBeUndefined();
    expect(startingStatus(STATUS.inProgress, "Feature")).toBeUndefined();
  });
});

describe("claimsOf", () => {
  const open = { state: "OPEN" };
  const pull = (body: string, more: Partial<Pull> = {}): Pull => ({
    body,
    branch: "claude/topic",
    draft: false,
    ...more,
  });
  const merged = { mergedAt: "2026-12-20T10:00:00Z", level: STATUS.onStaging };
  const claim = (pulls: Pull[], issue: { state: string; reason?: string; reopenedAt?: string }) =>
    claimsOf(pulls, new Map([[7, issue]]), repository).get(7);

  it("puts in review the issue of an open pull request, from its text or its branch", () => {
    const inReview = { status: STATUS.inReview, close: false, partial: false };
    expect(claim([pull("Closes #7")], open)).toEqual(inReview);
    expect(claim([pull("", { branch: "task/7-topic" })], open)).toEqual(inReview);
  });

  it("closes the issue of a merged pull request, where its code is", () => {
    expect(claim([pull("Closes #7", merged)], open)).toEqual({
      status: STATUS.onStaging,
      close: true,
      partial: false,
    });
  });

  it("keeps in progress an issue that a draft or a part of the work names", () => {
    const inProgress = { status: STATUS.inProgress, close: false, partial: true };
    expect(claim([pull("Closes #7", { draft: true })], open)).toEqual(inProgress);
    expect(claim([pull("Part of #7", merged)], open)).toEqual(inProgress);
    expect(claim([pull("Part of #7", { branch: "task/7-topic" })], open)).toEqual(inProgress);
  });

  it("takes the lowest of several, and does not close while one is open", () => {
    const pulls = [pull("Closes #7", merged), pull("Fixes #7")];
    const inReview = { status: STATUS.inReview, close: false, partial: false };
    expect(claim(pulls, open)).toEqual(inReview);
    expect(claim(pulls.toReversed(), open)).toEqual(inReview);
  });

  it("does not close again an issue reopened after the merge, but does after a new one", () => {
    const reopened = { state: "OPEN", reason: "REOPENED", reopenedAt: "2026-12-21T10:00:00Z" };
    expect(claim([pull("Closes #7", merged)], reopened)).toEqual({
      status: STATUS.inProgress,
      close: false,
      partial: true,
    });
    const again = { mergedAt: "2026-12-22T10:00:00Z", level: STATUS.onDev };
    const finished = { status: STATUS.onDev, close: true, partial: false };
    expect(claim([pull("Closes #7", again)], reopened)).toEqual(finished);
    // The merged one that was not enough is still there, in either order.
    const both = [pull("Closes #7", again), pull("Closes #7", merged)];
    expect(claim(both, reopened)).toEqual(finished);
    expect(claim(both.toReversed(), reopened)).toEqual(finished);
  });

  it("closes an issue whose last pull request finishes it, after merged parts of the work", () => {
    const pulls = [pull("Part of #7", merged), pull("Closes #7", merged)];
    expect(claim(pulls, open)?.close).toBe(true);
    expect(claim(pulls.toReversed(), open)?.close).toBe(true);
    // Another part still open: not finished yet.
    expect(claim([...pulls, pull("Part of #7")], open)).toMatchObject({
      status: STATUS.inProgress,
      close: false,
    });
  });

  it("places a closed issue by what finished it, never by what is still open", () => {
    const done = { state: "CLOSED", reason: "COMPLETED" };
    expect(claim([pull("Closes #7", merged), pull("Closes #7")], done)?.status).toBe(
      STATUS.onStaging,
    );
    expect(claim([pull("Part of #7", merged)], done)).toBeUndefined();
    const byBranch = pull("Part of #7", { ...merged, branch: "task/7-topic" });
    expect(claim([byBranch], done)?.status).toBe(STATUS.onStaging);
  });

  it("says nothing of an issue that is not in the project", () => {
    expect(claimsOf([pull("Closes #8")], new Map([[7, open]]), repository).size).toBe(0);
  });
});

describe("childrenFinish", () => {
  const closed = { closed: true, closedAt: "2026-12-20T10:00:00Z" };

  it("finishes a parent once every sub-issue is closed", () => {
    expect(childrenFinish([closed, closed], undefined)).toBe(true);
    expect(childrenFinish([closed, { closed: false }], undefined)).toBe(false);
    expect(childrenFinish([], undefined)).toBe(false);
  });

  it("leaves open a parent reopened since, until another sub-issue is closed", () => {
    const reopened = "2026-12-21T10:00:00Z";
    expect(childrenFinish([closed, closed], reopened)).toBe(false);
    const later = { closed: true, closedAt: "2026-12-22T10:00:00Z" };
    expect(childrenFinish([closed, later], reopened)).toBe(true);
    // Closed by this very run: it has no date yet.
    expect(childrenFinish([closed, { closed: true }], reopened)).toBe(true);
  });
});

describe("statusOfOpen", () => {
  const claim = (status: Pull["level"] & string, partial = false) => ({
    status,
    close: false,
    partial,
  });

  it("follows the pull requests, down as well as up", () => {
    const inReview = claim(STATUS.inReview);
    expect(statusOfOpen({ status: STATUS.idea }, inReview, undefined, false)).toBe(STATUS.inReview);
    expect(statusOfOpen({ status: STATUS.onDev }, inReview, undefined, false)).toBe(
      STATUS.inReview,
    );
  });

  it("puts back in progress an issue whose pull request was closed without a merge", () => {
    const issue = { status: STATUS.inReview, type: "Bug" };
    expect(statusOfOpen(issue, undefined, undefined, false)).toBe(STATUS.inProgress);
  });

  it("starts an issue with no pull request by its type, and leaves one already started", () => {
    expect(statusOfOpen({ status: STATUS.idea, type: "Bug" }, undefined, undefined, false)).toBe(
      STATUS.ready,
    );
    const started = { status: STATUS.inProgress, type: "Bug" };
    expect(statusOfOpen(started, undefined, undefined, false)).toBeUndefined();
  });

  it("follows the sub-issues of a parent, unless its own pull request is further", () => {
    const parent = { status: STATUS.onDev, type: "Feature" };
    const partial = claim(STATUS.inProgress, true);
    expect(statusOfOpen(parent, partial, STATUS.onStaging, true)).toBe(STATUS.onStaging);
    expect(statusOfOpen(parent, undefined, STATUS.inProgress, true)).toBe(STATUS.inProgress);
    expect(statusOfOpen(parent, claim(STATUS.inReview), STATUS.inProgress, true)).toBe(
      STATUS.inReview,
    );
  });
});

describe("the workflow", () => {
  // Each label of a new issue started a run that took a runner and wrote nothing: only the labels
  // the script reads (its Area and Priority) are worth one.
  it("ignores a label that is neither an area nor a priority", () => {
    const workflow = readFileSync(
      new URL("../.github/workflows/project-status.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).toContain("!startsWith(github.event.label.name, 'area:')");
    expect(workflow).toContain("!startsWith(github.event.label.name, 'priority:')");
    expect(workflow).toContain(
      "github.event.action == 'labeled' || github.event.action == 'unlabeled'",
    );
  });
});
