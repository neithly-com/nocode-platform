import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");

/** The text of a job of the workflow, up to the next one. */
function job(name: string) {
  const from = workflow.indexOf(`\n  ${name}:\n`);
  const rest = workflow.slice(from + 1);
  const next = /\n {2}[a-z0-9-]+:\n/.exec(rest);
  return from === -1 ? "" : rest.slice(0, next?.index);
}

/** The script of `gate`, run as the runner does, with the results of the jobs it needs. */
function gate(results: string) {
  const script = job("gate").split("run: |\n")[1] ?? "";
  return spawnSync("bash", ["-e", "-c", script], { env: { RESULTS: results } }).status;
}

describe("the runs of dev and of staging", () => {
  it("wait for each other instead of being cancelled, in one group each", () => {
    expect(workflow).toContain(
      "github.event_name == 'push' && github.ref == 'refs/heads/dev' && 'dev'",
    );
    expect(workflow).toContain("github.ref == 'refs/heads/staging' && 'staging'");
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.ref != 'refs/heads/dev' && github.ref != 'refs/heads/staging' }}",
    );
  });

  it("promote only a commit that dev-ci marks as green", () => {
    expect(job("mark-dev")).toContain("needs.gate.result == 'success'");
    expect(job("promote")).toContain("needs: mark-dev");
    expect(job("promote")).toContain("if: ${{ !cancelled() && needs.mark-dev.result == 'success'");
  });
});

describe("the push to dev the merge queue already passed", () => {
  it("looks only on pushes to dev, with the right to read the runs", () => {
    expect(job("queue-tested")).toContain(
      "github.event_name == 'push' && github.ref == 'refs/heads/dev'",
    );
    expect(job("queue-tested")).toContain("actions: read");
    expect(job("queue-tested")).toContain("contents: read");
  });

  it("skips ci, web-tests and generated-project only on a true answer, never check-project", () => {
    for (const name of ["ci", "web-tests", "generated-project"]) {
      expect(job(name)).toContain("needs.queue-tested.outputs.tested != 'true'");
      // A skipped queue-tested (pull request, queue) must not skip them: the condition of the job
      // itself, not a comment, carries the status function.
      const condition = /\n {4}if: (?:>-\n)?([^\n]*(?:\n {6}[^\n]*)*)/.exec(job(name))?.[1] ?? "";
      expect(condition).toContain("!cancelled()");
    }
    expect(job("check-project")).not.toContain("queue-tested");
  });
});

describe("gate", () => {
  // A job that needs a failed one is skipped: `gate` sees the failure only if it needs it too.
  it("waits for the e2e and for the ci they come after", () => {
    expect(job("e2e")).toContain("needs: [changes, ci]");
    expect(job("gate")).toMatch(/needs: \[changes, ci, web-tests, e2e,/);
  });

  it("has the image built once ci passed, from the layers the published images left", () => {
    expect(job("images")).toContain("needs: [changes, ci]");
    expect(job("images")).toContain("cache-from: type=gha");
    // Writing them from each pull request would push the caches of turbo out.
    expect(job("images")).not.toContain("cache-to");
    expect(job("bootstrap")).toContain("needs: [changes, ci]");
  });

  // On Linux only: the script is that of the runner.
  it.runIf(process.platform === "linux")("fails when ci is red and the e2e are skipped", () => {
    expect(gate("success failure success skipped success success skipped skipped")).toBe(1);
    expect(gate("success cancelled success skipped success success skipped skipped")).toBe(1);
  });

  it.runIf(process.platform === "linux")("passes when a job is skipped as not concerned", () => {
    expect(gate("success success skipped skipped skipped skipped skipped skipped")).toBe(0);
  });
});
