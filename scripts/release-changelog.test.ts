import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bringChangelog, type Release, withMissingReleases } from "#scripts/release-changelog";

function release(tag: string, over: Partial<Release> = {}): Release {
  return {
    tag_name: tag,
    body: `### Fixes\n\n- a fix of ${tag}\n\nPromotion: #854`,
    published_at: `${tag.slice(1, 11).replaceAll(".", "-")}T10:00:00Z`,
    prerelease: false,
    ...over,
  };
}

const FIRST = release("v2026.12.22");
const SECOND = release("v2026.12.23");

describe("withMissingReleases", () => {
  it("adds the releases the changelog lacks, the newest on top, without their promotion", () => {
    expect(withMissingReleases("", [SECOND, FIRST])).toBe(
      "# Changelog\n\nEach release of `main`, newest first. Its GitHub Release holds the same notes.\n\n" +
        "## v2026.12.23 (2026-12-23)\n\n#### Fixes\n\n- a fix of v2026.12.23\n\n" +
        "## v2026.12.22 (2026-12-22)\n\n#### Fixes\n\n- a fix of v2026.12.22\n",
    );
  });

  it("leaves out the promotions a release hides in a comment", () => {
    const hidden = release("v2026.12.22", { body: "A fix.\n\n<!--\nPromotion: #854\n-->" });
    expect(withMissingReleases("", [hidden]).endsWith("(2026-12-22)\n\nA fix.\n")).toBe(true);
  });

  it("changes nothing once every release is there", () => {
    const changelog = withMissingReleases("", [FIRST]);
    expect(withMissingReleases(changelog, [FIRST])).toBe(changelog);
  });

  it("tells a second release of a day from the first", () => {
    const changelog = withMissingReleases("", [release("v2026.12.22.2")]);
    expect(withMissingReleases(changelog, [FIRST])).toContain("\n## v2026.12.22 (");
  });

  it("leaves drafts, pre-releases and the tags of something else", () => {
    const others = [
      release("v2026.12.22", { published_at: null }),
      release("v2026.12.22", { prerelease: true }),
      release("desktop-dev", { published_at: "2026-12-22T10:00:00Z" }),
    ];
    expect(withMissingReleases("", others)).toBe("");
  });
});

/**
 * A GitHub that holds what the script reads and writes, and refuses a write to `dev` as its merge
 * queue does.
 */
class FakeGitHub {
  releases: Release[] = [FIRST];
  /** The changelog on each branch, by name. */
  files = new Map<string, string>();
  heads = new Map([["dev", "dev-1"]]);
  pulls: { head: string; base: string }[] = [];
  runs: { ref: string }[] = [];
  mayOpenPulls = true;
  /** Of the last commit made. */
  parents: string[] = [];
  private written = "";
  private commits = 0;

  readonly fetch = async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/repos/owner/tool/", "");
    const request = `${init.method ?? "GET"} ${path}`;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const branch = path.replace(/^git\/refs?\/heads\//, "");
    const answer = (value: unknown, status = 200) =>
      new Response(status === 204 ? null : JSON.stringify(value), { status });

    if (request === "GET releases") return answer(this.releases);
    if (request === "GET contents/CHANGELOG.md") {
      const ref = searchParams.get("ref")!;
      const content = this.files.get(ref === this.heads.get("dev") ? "dev" : ref);
      return content === undefined
        ? answer({ message: "Not Found" }, 404)
        : answer({ content: Buffer.from(content).toString("base64") });
    }
    if (request.startsWith("GET git/ref/heads/")) {
      const sha = this.heads.get(branch);
      return sha ? answer({ object: { sha } }) : answer({ message: "Not Found" }, 404);
    }
    if (request.startsWith("GET git/commits/")) return answer({ tree: { sha: "tree" } });
    if (request === "POST git/trees") {
      this.written = body.tree[0].content;
      return answer({ sha: "new-tree" }, 201);
    }
    if (request === "POST git/commits") {
      this.parents = body.parents;
      return answer({ sha: `commit-${++this.commits}` }, 201);
    }
    if (request === "POST git/refs" || request.startsWith("PATCH git/refs/heads/")) {
      const name = body.ref?.replace("refs/heads/", "") ?? branch;
      if (name === "dev") {
        return answer({ message: "Changes must be made through the merge queue" }, 409);
      }
      if (body.ref ? this.heads.has(name) : !this.heads.has(name)) return answer({}, 422);
      this.heads.set(name, body.sha);
      this.files.set(name, this.written);
      return answer({});
    }
    if (request === "GET pulls") {
      const head = searchParams.get("head")!.replace("owner:", "");
      return answer(this.pulls.filter((pull) => pull.head === head).map(() => ({ html_url: "" })));
    }
    if (request === "POST pulls") {
      if (!this.mayOpenPulls) {
        const message = "GitHub Actions is not permitted to create or approve pull requests.";
        return answer({ message }, 403);
      }
      this.pulls.push({ head: body.head, base: body.base });
      return answer({ html_url: "" }, 201);
    }
    if (request === "POST actions/workflows/ci.yml/dispatches") {
      this.runs.push(body);
      return answer(undefined, 204);
    }
    throw new Error(`Unexpected request: ${request}`);
  };
}

describe("bringChangelog", () => {
  const BRANCH = "task/release-changelog";
  let hub: FakeGitHub;

  beforeEach(() => {
    hub = new FakeGitHub();
    vi.stubGlobal("fetch", hub.fetch);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens a pull request to dev with the first release, and starts its CI", async () => {
    await bringChangelog("owner/tool");
    expect(hub.files.get(BRANCH)).toContain("## v2026.12.22 (2026-12-22)");
    expect(hub.pulls).toEqual([{ head: BRANCH, base: "dev" }]);
    expect(hub.runs).toEqual([{ ref: BRANCH }]);
    expect(hub.parents).toEqual(["dev-1"]);
    expect(hub.heads.get("dev")).toBe("dev-1");
  });

  it("opens nothing when dev holds every release", async () => {
    hub.files.set("dev", withMissingReleases("", [FIRST]));
    await bringChangelog("owner/tool");
    expect(hub.heads.has(BRANCH)).toBe(false);
    expect(hub.pulls).toEqual([]);
    expect(hub.runs).toEqual([]);
  });

  it("updates the open pull request with a release made meanwhile", async () => {
    await bringChangelog("owner/tool");
    hub.releases = [SECOND, FIRST];
    await bringChangelog("owner/tool");
    expect(hub.files.get(BRANCH)).toBe(withMissingReleases("", [FIRST, SECOND]));
    expect(hub.pulls).toHaveLength(1);
  });

  it("keeps the commit of the branch, and its approval, when run again", async () => {
    await bringChangelog("owner/tool");
    const approved = hub.heads.get(BRANCH);
    await bringChangelog("owner/tool");
    expect(hub.heads.get(BRANCH)).toBe(approved);
    expect(hub.pulls).toHaveLength(1);
  });

  it("says how to open the pull request when GitHub Actions may not", async () => {
    hub.mayOpenPulls = false;
    await expect(bringChangelog("owner/tool")).rejects.toThrow(
      `https://github.com/owner/tool/compare/dev...${BRANCH}`,
    );
    expect(hub.files.get(BRANCH)).toContain("## v2026.12.22 (2026-12-22)");
  });
});
