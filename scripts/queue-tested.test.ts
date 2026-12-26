import { describe, expect, it } from "vitest";

import { testedByQueue, type Run } from "#scripts/queue-tested";

const SHA = "99135e06ab1b8de1837a0e5f9a98dbb60e4252c2";
const run = (over: Partial<Run> = {}): Run => ({
  head_sha: SHA,
  head_branch: "gh-readonly-queue/dev/pr-1911-4457d58d91be7372723a556dbdebb3d761b7b891",
  conclusion: "success",
  ...over,
});

describe("testedByQueue", () => {
  it("says true for a green run of the queue on this commit", () => {
    expect(testedByQueue([run()], SHA)).toBe(true);
  });

  it("says false when the queue has not tested this commit", () => {
    expect(testedByQueue([], SHA)).toBe(false);
    expect(testedByQueue([run({ head_sha: "0".repeat(40) })], SHA)).toBe(false);
  });

  it("says false for a run that is not over or not green", () => {
    for (const conclusion of [null, "failure", "cancelled", "skipped"]) {
      expect(testedByQueue([run({ conclusion })], SHA)).toBe(false);
    }
  });

  it("says false for a run that is not the queue of dev", () => {
    expect(testedByQueue([run({ head_branch: "gh-readonly-queue/staging/pr-1" })], SHA)).toBe(
      false,
    );
    expect(testedByQueue([run({ head_branch: "dev" })], SHA)).toBe(false);
  });

  it("says true if any run of the commit is green, an earlier one red", () => {
    expect(testedByQueue([run({ conclusion: "failure" }), run()], SHA)).toBe(true);
  });
});
