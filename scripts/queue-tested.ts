/**
 * Whether the merge queue of dev already passed this very commit, for the CI of a push to dev
 * (`.github/workflows/ci.yml`, job `queue-tested`): the queue ran `ci`, `web-tests` and
 * `generated-project` on the merge it then fast-forwarded dev to, so the push to dev need not run
 * them again. Anything else (a commit the queue did not make, a run that is not over or not green,
 * a lookup that fails) says `false`, and the push runs everything.
 *
 * Printed as `tested=true|false`, for `$GITHUB_OUTPUT`.
 */
import { execFileSync } from "node:child_process";

export type Run = { head_sha: string; head_branch: string; conclusion: string | null };

/** A green run of the workflow on the branch the queue made for `sha`. */
export function testedByQueue(runs: Run[], sha: string) {
  return runs.some(
    (run) =>
      run.head_sha === sha &&
      run.head_branch.startsWith("gh-readonly-queue/dev/") &&
      run.conclusion === "success",
  );
}

function main() {
  const { GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
  let tested = false;
  try {
    if (GITHUB_REPOSITORY === undefined || GITHUB_SHA === undefined) throw new Error("no commit");
    const answer = execFileSync(
      "gh",
      [
        "api",
        `repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?event=merge_group&head_sha=${GITHUB_SHA}&per_page=100`,
      ],
      { encoding: "utf8" },
    );
    tested = testedByQueue(
      (JSON.parse(answer) as { workflow_runs: Run[] }).workflow_runs,
      GITHUB_SHA,
    );
  } catch (failure) {
    console.error(`Not known, so not tested: ${String(failure)}`);
  }
  console.log(`tested=${tested}`);
}

if (import.meta.main) {
  main();
}
