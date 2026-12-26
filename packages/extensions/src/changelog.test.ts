import { describe, expect, it } from "vitest";

import { mentions, notesBetween, readChangelog, silentVersions } from "./changelog";

const TEXT = `# Changelog

What changes in Basic Auth.

## [Unreleased]

- Nothing yet.

## [2.0.0] - 2026-12-20

### Changed

- The table \`users\` is now \`accounts\`.

\`\`\`md
## 9.9.9 is an example
\`\`\`

## v1.10.0 (2026-12-02)

- Faster.

## 1.9.0

## 1.2.0 - 2026-11-01

- First.

## Thanks

To everyone.

[2.0.0]: https://github.com/acme/auth/releases/tag/v2.0.0
`;

describe("the changelog of an extension", () => {
  it("is read by version, with its date, each keeping its own parts and examples", () => {
    const notes = readChangelog(TEXT);
    expect(notes.map(({ version, date }) => [version, date])).toEqual([
      ["2.0.0", "2026-12-20"],
      ["1.10.0", "2026-12-02"],
      ["1.2.0", "2026-11-01"],
    ]);
    expect(notes[0]!.text).toContain("### Changed");
    expect(notes[0]!.text).toContain("## 9.9.9 is an example");
    expect(notes[2]!.text).toBe("- First.");
    // Nothing under it but where its heading leads.
    expect(readChangelog("## [3.0.0]\n\n[3.0.0]: https://github.com/a/b\n")).toEqual([]);
    expect(readChangelog("Not a changelog")).toEqual([]);
  });

  it("gives no date that is not a day", () => {
    const dates = ["2026-13-45", "2026-02-30", "soon", "2026-02-28"];
    const text = dates
      .map((date, minor) => `## 1.${minor}.0 - ${date}\n\n- A change.`)
      .join("\n\n");
    expect(readChangelog(text).map(({ date }) => date)).toEqual([null, null, null, "2026-02-28"]);
  });

  it("is read in a time that grows with its size alone", () => {
    const start = performance.now();
    readChangelog(`## 1.0.0\n${"[\n".repeat(200_000)}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("gives the versions an update goes through, the newest first, and those that say nothing", () => {
    const notes = notesBetween(TEXT, "1.2.0", "2.0.0");
    expect(notes.map(({ version }) => version)).toEqual(["2.0.0", "1.10.0"]);
    expect(notesBetween(TEXT, "1.2.0", "1.10.0").map(({ version }) => version)).toEqual(["1.10.0"]);
    // Known of the registry, whatever its order; the version installed and a later one are not asked.
    const known = ["2.1.0", "2.0.0", "1.10.0", "1.9.0", "1.3.0", "1.2.0"];
    expect(silentVersions(known, notes, "1.2.0", "2.0.0")).toEqual(["1.3.0", "1.9.0"]);
    // Not listed anywhere: the version asked is known all the same.
    expect(silentVersions([], [], "1.2.0", "2.0.0")).toEqual(["2.0.0"]);
  });

  it.each([
    ["The table `users` is now `accounts`.", "basic_auth_users", true],
    ["basic_auth_users is gone.", "basic_auth_users", true],
    ["BASIC_AUTH_TOKEN_TTL is replaced.", "BASIC_AUTH_TOKEN_TTL", true],
    ["Column `sessions.expiresAt` renamed.", "expires_at", true],
    // A word of the sentence, not the name of a table.
    ["Our users sign in faster.", "basic_auth_users", false],
    ["`users_archive` is new.", "basic_auth_users", false],
  ])("%s names %s: %s", (note, original, expected) => {
    expect(mentions(note, { original }, "basic-auth")).toBe(expected);
  });
});
