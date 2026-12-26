import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BODY_LIMIT,
  changesOf,
  type Commit,
  nextTag,
  pullRequestsByCommit,
  latestReleased,
  refuseOlder,
  releasedAs,
  startOf,
  releaseNotes,
  releaseNotesThatFit,
  summaryOf,
  titlesOf,
  withRelease,
} from "#scripts/release";

describe("nextTag", () => {
  const day = new Date("2026-12-19T15:00:00Z");

  it("names a release by its day, and counts the next ones of the same day", () => {
    expect(nextTag(day, new Set())).toBe("v2026.12.19");
    expect(nextTag(day, new Set(["v2026.12.19"]))).toBe("v2026.12.19.2");
    expect(nextTag(day, new Set(["v2026.12.19", "v2026.12.19.2"]))).toBe("v2026.12.19.3");
    expect(nextTag(day, new Set(["v2026.12.18"]))).toBe("v2026.12.19");
  });
});

const REPOSITORY = "owner/tool";

function link(number: number) {
  return `[#${number}](https://github.com/owner/tool/pull/${number})`;
}

describe("releaseNotes", () => {
  it("groups the changes by kind, with their scope and pull request, each once", () => {
    const notes = releaseNotes(
      [
        { message: "fix(web): keep the page when a refetch fails\n\nWhy.", pullRequest: 12 },
        { message: "feat: run an application in Python", pullRequest: 10 },
        { message: "feat(api): name the runs", pullRequest: 11 },
        { message: "fix(web): keep the page when a refetch fails", pullRequest: 12 },
        { message: "docs: add v2026.12.18 to the changelog" },
        { message: "perf(executor): index a branch once" },
      ],
      REPOSITORY,
    );
    expect(notes).toBe(
      [
        "### ✨ Features",
        "",
        `- **API**: name the runs (${link(11)})`,
        `- run an application in Python (${link(10)})`,
        "",
        "### 🐛 Fixes",
        "",
        `- **Console**: keep the page when a refetch fails (${link(12)})`,
        "",
        "### ⚡ Performance",
        "",
        "- **Execution and updates**: index a branch once",
      ].join("\n"),
    );
  });

  it("puts breaking changes first, and leaves what concerns no user", () => {
    const notes = releaseNotes(
      [
        { message: "feat(api)!: rename the routes of the runs" },
        { message: "fix(db): drop a column\n\nBREAKING CHANGE: the column goes." },
        { message: "test(web): steady a test" },
        { message: "refactor(web): move a file" },
        { message: "Merge dev into feat/12" },
      ],
      REPOSITORY,
    );
    expect(notes.split("\n\n").slice(0, 2)).toEqual([
      "### ⚠️ Breaking changes",
      "- **API**: rename the routes of the runs\n- **API**: drop a column",
    ]);
    expect(notes).not.toContain("steady");
    expect(notes).not.toContain("move a file");
  });

  it("says a pull request once, by its title, whatever its commits", () => {
    const pull = { pullRequest: 12, title: "feat(web): rename a column from its menu" };
    const notes = releaseNotes(
      [
        { ...pull, message: "feat(web): add the dialog" },
        { ...pull, message: "fix(api): read the name again" },
        { ...pull, message: "Merge pull request #12 from owner/rename" },
        { message: "fix(web): steady a wait", pullRequest: 13, title: "test(web): steady a test" },
      ],
      REPOSITORY,
    );
    expect(notes).toBe(
      `### ✨ Features\n\n- **Console**: rename a column from its menu (${link(12)})`,
    );
  });

  it("lists the commits of a pull request whose title has no type", () => {
    const pull = { pullRequest: 12, title: "Rename a column" };
    const notes = releaseNotes(
      [
        { ...pull, message: "feat(web): add the dialog" },
        { ...pull, message: "fix(web): read the name again" },
      ],
      REPOSITORY,
    );
    expect(notes).toBe(
      `### ✨ Features\n\n- **Console**: add the dialog (${link(12)})\n\n` +
        `### 🐛 Fixes\n\n- **Console**: read the name again (${link(12)})`,
    );
  });

  it("keeps a commit that breaks something, whatever the title of its pull request", () => {
    const notes = releaseNotes(
      [
        {
          message: "feat(api)!: drop the merge requests",
          pullRequest: 12,
          title: "refactor(api): remove the merge requests",
        },
        { message: "fix(web): a step", pullRequest: 13, title: "feat(web)!: rename the pages" },
      ],
      REPOSITORY,
    );
    expect(notes).toBe(
      [
        "### ⚠️ Breaking changes",
        `- **Console**: rename the pages (${link(13)})\n- **API**: drop the merge requests (${link(12)})`,
        "### ✨ Features",
        `- **Console**: rename the pages (${link(13)})`,
      ].join("\n\n"),
    );
  });

  it("says when a release changes nothing for the users", () => {
    expect(releaseNotes([{ message: "ci: cache the store" }], REPOSITORY)).toBe(
      "No change for the users of the tool.",
    );
  });
});

describe("the lines of a section", () => {
  const many = Array.from({ length: 9 }, (_, index) => ({ message: `feat(web): page ${index}` }));

  it("stay in view up to ten, and fold by area past them", () => {
    const ten = [{ message: "feat(cli): check" }, ...many];
    expect(releaseNotes(ten, REPOSITORY)).not.toContain("<details>");

    const notes = releaseNotes([{ message: "feat(mcp): read the logs" }, ...ten], REPOSITORY);
    expect(notes).toContain(
      "<details>\n<summary><b>Console</b> (9)</summary>\n\n- page 0\n- page 1\n",
    );
    expect(notes).toMatch(
      /<b>Command line and MCP<\/b> \(2\)<\/summary>\n\n- read the logs\n- check\n\n<\/details>$/,
    );
  });

  it("go under General when no area holds their scope, and under the first of two scopes", () => {
    const notes = releaseNotes(
      [{ message: "fix(novelty): settle a point" }, { message: "fix(api,web): sort the runs" }],
      REPOSITORY,
    );
    expect(notes).toBe("### 🐛 Fixes\n\n- **API**: sort the runs\n- settle a point");
  });
});

describe("the summary", () => {
  const URL = "https://github.com/owner/tool/commits/v2026.12.19";

  it("is the section of that name in the pull request of the promotion", () => {
    const description =
      "Intro\r\n\r\n## Summary\r\n\r\n<!-- For the users. -->\r\nTwo\r\nlines.\r\n\r\n## Why\r\n\r\nBecause.";
    expect(summaryOf(description)).toBe("Two\nlines.");
    expect(summaryOf("## Why\n\nBecause.\n\n## Summary\n\nThe last one.")).toBe("The last one.");
    expect(summaryOf("## Summary\n\nIn short.\n\n---\n_Generated_")).toBe("In short.");
  });

  it("is nothing without that section, or when it is empty", () => {
    expect(summaryOf(null)).toBeUndefined();
    expect(summaryOf("## Summary of the work\n\nNo.")).toBeUndefined();
    expect(summaryOf("## Summary\n\n<!-- To write. -->\n\n## Why")).toBeUndefined();
  });

  it("opens the notes, which are made without it too", () => {
    const changes = [{ message: "fix: a fix" }];
    const without = "### 🐛 Fixes\n\n- a fix";
    expect(releaseNotesThatFit(changes, REPOSITORY, "In short.", URL)).toBe(
      `In short.\n\n[All commits](${URL})`,
    );
    expect(releaseNotes(changes, REPOSITORY)).toBe(without);
  });

  it("stands for the list of the commits, but not for the breaking changes it says nothing of", () => {
    const changes = [{ message: "fix: a fix" }, { message: "feat!: a break" }];
    expect(releaseNotesThatFit(changes, REPOSITORY, "In short.", URL)).toBe(
      `In short.\n\n### ⚠️ Breaking changes\n\n- a break\n\n[All commits](${URL})`,
    );
    const said = "In short.\n\n### Before you update\n\nBack up.";
    expect(releaseNotesThatFit(changes, REPOSITORY, said, URL)).toBe(
      `${said}\n\n[All commits](${URL})`,
    );
  });

  it("is not followed by an empty fold when nothing changes for the users", () => {
    const hidden = { message: "feat!: a break", pullRequest: 12, title: "refactor: a move" };
    expect(releaseNotes([hidden], REPOSITORY, "In short.")).toBe(
      `In short.\n\n### ⚠️ Breaking changes\n\n- a break (${link(12)})`,
    );
    expect(releaseNotes([{ message: "ci: a cache" }], REPOSITORY, "In short.")).toBe(
      "In short.\n\nNo change for the users of the tool.",
    );
  });
});

describe("the number of a pull request", () => {
  it("is not repeated when the subject ends with it", () => {
    const notes = releaseNotes(
      [
        { message: "fix(web): name the settings (#601)", pullRequest: 601 },
        { message: "fix(web): undo a change (#601)", pullRequest: 602 },
      ],
      REPOSITORY,
    );
    expect(notes).toContain(`- **Console**: name the settings (${link(601)})\n`);
    expect(notes).toContain(`- **Console**: undo a change (${link(601)}) (${link(602)})`);
  });
});

function made(sha: string, message: string, ...parents: string[]): Commit {
  return { sha, commit: { message }, parents: parents.map((parent) => ({ sha: parent })) };
}

describe("pullRequestsByCommit", () => {
  it("gives each commit the pull request whose merge brought it", () => {
    const commits = [
      made("a1", "feat: a, first", "old"),
      made("rebased", "fix: rebased onto dev", "old"),
      made("a2", "feat: a, second", "a1"),
      made("m10", "Merge pull request #10 from owner/a", "rebased", "a2"),
      made("b1", "feat: b", "rebased"),
      // The branch of 11 took dev in: what 10 brought stays its own.
      made("b2", "Merge dev into b", "b1", "m10"),
      made("m11", "Merge pull request #11 from owner/b\n\nfeat: b", "m10", "b2"),
      made("squashed", "feat: c (#12)", "m11"),
    ];
    const found = pullRequestsByCommit(commits, "squashed");
    expect(Object.fromEntries(found)).toEqual({
      a1: 10,
      a2: 10,
      m10: 10,
      b1: 11,
      b2: 11,
      m11: 11,
      squashed: 12,
    });
  });
});

describe("titlesOf", () => {
  it("reads the title under the subject of the merge commit, when it is there", () => {
    const titles = titlesOf([
      made("m10", "Merge pull request #10 from owner/a\n\nfeat(web): rename a column\n\nMore."),
      made("m11", "Merge pull request #11 from owner/b"),
      made("c", "fix: a fix\n\nMerge pull request #12 from owner/c"),
    ]);
    expect(Object.fromEntries(titles)).toEqual({ 10: "feat(web): rename a column" });
  });
});

describe("changesOf", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A GitHub that holds the commits of a promotion, given by pages of 100. */
  function hold(commits: readonly Commit[], total = commits.length) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      const path = pathname.replace("/repos/owner/tool/", "");
      asked.push(path);
      if (path === "commits/promotion") {
        return Response.json(made("promotion", "Merge", "main", commits.at(-1)!.sha));
      }
      if (path.startsWith("compare/main...")) {
        const from = (Number(searchParams.get("page")) - 1) * 100;
        return Response.json({ total_commits: total, commits: commits.slice(from, from + 100) });
      }
      return Response.json([
        { number: 7, merged_at: null, base: { ref: "dev" } },
        { number: 8, merged_at: "2026-12-20T10:00:00Z", base: { ref: "main" } },
        { number: 9, merged_at: "2026-12-20T10:00:00Z", base: { ref: "dev" } },
      ]);
    });
    return asked;
  }

  it("reads every commit of a promotion larger than the 250 of its pull request", async () => {
    const commits = Array.from({ length: 320 }, (_, index) =>
      made(`c${index}`, `feat: change ${index}`, index === 0 ? "old" : `c${index - 1}`),
    );
    const asked = hold([...commits, made("merge", "Merge pull request #10 from a", "old", "c319")]);
    const changes = await changesOf("owner/tool", "promotion");
    expect(changes).toHaveLength(321);
    expect(changes[0]).toEqual({ message: "feat: change 0", pullRequest: 10 });
    expect(changes[319]).toEqual({ message: "feat: change 319", pullRequest: 10 });
    // One for the promotion and four pages: none for each commit.
    expect(asked).toHaveLength(5);
  });

  it("asks GitHub for a commit that no merge brought, and takes the merged pull request", async () => {
    const asked = hold([
      made("rebased", "fix: rebased onto dev", "old"),
      made("build", "0.1.0", "rebased"),
    ]);
    expect(await changesOf("owner/tool", "promotion")).toEqual([
      { message: "fix: rebased onto dev", pullRequest: 9 },
      { message: "0.1.0" },
    ]);
    // Not for the commit that the notes leave out.
    expect(asked).not.toContain("commits/build/pulls");
  });

  it("gives each commit the title of its pull request", async () => {
    hold([
      made("one", "fix: a step", "old"),
      made("merge", "Merge pull request #10 from owner/a\n\nfeat: the whole", "old", "one"),
    ]);
    const [step] = await changesOf("owner/tool", "promotion");
    expect(step).toEqual({ message: "fix: a step", pullRequest: 10, title: "feat: the whole" });
  });

  it("compares from the start it is given, to carry the promotions before it", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname.replace("/repos/owner/tool/", "");
      asked.push(path);
      if (path === "commits/promotion")
        return Response.json(made("promotion", "Merge", "tip", "head"));
      if (path.endsWith("/pulls")) return Response.json([]);
      return Response.json({ total_commits: 1, commits: [made("head", "feat: one", "x")] });
    });
    await changesOf("owner/tool", "promotion", "older");
    expect(asked).toContain("compare/older...head");
    expect(asked).not.toContain("compare/tip...head");
  });

  it("stops when GitHub holds commits back, rather than release with notes that miss them", async () => {
    hold([made("one", "feat: one", "old")], 2);
    await expect(changesOf("owner/tool", "promotion")).rejects.toThrow("1 of 2 commits");
  });
});

describe("withRelease", () => {
  it("starts the changelog, and puts each new release above the others", () => {
    const first = withRelease("", "v2026.12.19", "2026-12-19", "### Fixes\n\n- a fix");
    expect(first).toBe(
      "# Changelog\n\nEach release of `main`, newest first. Its GitHub Release holds the same notes.\n\n" +
        "## v2026.12.19 (2026-12-19)\n\n#### Fixes\n\n- a fix\n",
    );
    const second = withRelease(first, "v2026.12.20", "2026-12-20", "### Features\n\n- a feature");
    expect(second.indexOf("## v2026.12.20")).toBeLessThan(second.indexOf("## v2026.12.19"));
    expect(second.match(/# Changelog/g)).toHaveLength(1);
    expect(second.endsWith("#### Fixes\n\n- a fix\n")).toBe(true);
  });
});

describe("releaseNotesThatFit", () => {
  const url = "https://github.com/owner/tool/pull/9/commits";
  // The first release had 2,300 commits and notes of 136,000 characters; GitHub takes 125,000.
  const many = Array.from({ length: 2000 }, (_, index) => ({
    message: `feat(web): change number ${index} of the console, said at some length`,
    pullRequest: index + 1,
  }));

  it("keeps every change when the notes fit", () => {
    const changes = [{ message: "feat: run an application in Python", pullRequest: 10 }];
    expect(releaseNotesThatFit(changes, REPOSITORY, undefined, url)).toBe(
      releaseNotes(changes, REPOSITORY),
    );
  });

  it("keeps the notes of a long promotion under the limit, with a link to the rest", () => {
    expect(releaseNotes(many, REPOSITORY).length).toBeGreaterThan(BODY_LIMIT);
    const notes = releaseNotesThatFit(many, REPOSITORY, undefined, url, 40);
    expect(notes.length).toBeLessThanOrEqual(BODY_LIMIT - 40);
    expect(notes).toMatch(
      /…and \d+ more: \[all the changes\]\(https:\/\/github.com\/owner\/tool\/pull\/9\/commits\)/,
    );
  });

  it("keeps the breaking changes whole even when everything else is cut to a link", () => {
    const changes = [
      ...Array.from({ length: 30 }, (_, index) => ({ message: `feat(api)!: break ${index}` })),
      ...many,
    ];
    const notes = releaseNotes(changes, REPOSITORY, undefined, { limit: 0, url });
    expect(notes).toContain("break 29");
    expect(notes).not.toContain("change number 5 ");
  });

  it("never cuts the breaking changes before the other sections", () => {
    const changes = [{ message: "feat(api)!: rename the routes of the runs" }, ...many];
    const notes = releaseNotesThatFit(changes, REPOSITORY, undefined, url);
    expect(notes).toContain("rename the routes of the runs");
  });
});

describe("releasedAs", () => {
  it("reads the lines that a release hides in a comment", () => {
    const hidden = [{ tag_name: "v1", body: "Notes.\n\n<!--\nPromotion: #854\n-->" }];
    expect(releasedAs(hidden, 854)).toBe("v1");
  });

  const releases = [
    { tag_name: "v2026.12.24", body: "### Fixes\n\n- a fix\n\nPromotion: #854" },
    { tag_name: "v2026.12.20", body: "Promotion: #7" },
    { tag_name: "draft", body: null },
  ];

  it("finds the release of a promotion, by the line the release writes", () => {
    expect(releasedAs(releases, 854)).toBe("v2026.12.24");
    expect(releasedAs(releases, 7)).toBe("v2026.12.20");
  });

  it("does not take a promotion for another with the same digits", () => {
    expect(releasedAs(releases, 85)).toBeUndefined();
    expect(releasedAs(releases, 8540)).toBeUndefined();
  });
});

describe("startOf", () => {
  afterEach(() => vi.unstubAllGlobals());

  /**
   * The history of `main`: merge commits of promotions, newest first, each with the one before as
   * first parent. `withWorkflow` lists the commits whose tree holds `release.yml`.
   */
  function history(merges: readonly string[], withWorkflow: readonly string[]) {
    vi.stubGlobal("fetch", async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      const path = pathname.replace("/repos/owner/tool/", "");
      if (path === "contents/.github/workflows/release.yml") {
        return withWorkflow.includes(searchParams.get("ref")!)
          ? Response.json({})
          : new Response("{}", { status: 404 });
      }
      const sha = path.replace("commits/", "");
      const at = merges.indexOf(sha);
      const message =
        at === -1 ? "feat: something" : `Merge pull request #${at + 100} from a/staging`;
      const parents = [merges[at + 1] ?? "root", ...(at === -1 ? [] : [`head${at}`])];
      return Response.json(made(sha, message, ...parents));
    });
  }

  it("starts at the tip when the promotion before has a release", async () => {
    history(["m2", "m1"], ["m2", "m1"]);
    expect(
      await startOf("owner/tool", "m2", [
        { tag_name: "v2026.12.20", body: "x\n\nPromotion: #100" },
      ]),
    ).toEqual({ start: "m2", covered: [] });
  });

  it("goes back over the promotions that were never released, down to the one before the workflow", async () => {
    // m3 and m2 hold the workflow and have no release; m1 was merged before it existed.
    history(["m3", "m2", "m1"], ["m3", "m2"]);
    expect(await startOf("owner/tool", "m3", [])).toEqual({ start: "m1", covered: [101, 100] });
  });

  it("stops at a commit that is no promotion", async () => {
    history(["m1"], ["m1"]);
    expect(await startOf("owner/tool", "plain", [])).toEqual({ start: "plain", covered: [] });
  });
});

describe("latestReleased", () => {
  it("gives the newest promotion that a release carries, whatever its place in the body", () => {
    expect(
      latestReleased([
        { body: "notes\n\nPromotion: #854\nPromotion: #1512" },
        { body: "Promotion: #1400" },
        { body: null },
      ]),
    ).toBe(1512);
    expect(latestReleased([])).toBe(0);
  });
});

describe("refuseOlder", () => {
  const releases = [{ body: "notes\n\nPromotion: #854\nPromotion: #900" }];

  it("refuses a promotion older than one released already", () => {
    expect(() => refuseOlder(releases, 853)).toThrow("#853 is older than #900");
  });

  it("lets through a newer promotion, and any when none was released", () => {
    expect(() => refuseOlder(releases, 901)).not.toThrow();
    expect(() => refuseOlder([], 1)).not.toThrow();
  });
});
