import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { data, declarationOf } from "./data";
import { compared } from "./fixtures/compare";
import * as matrix from "./fixtures/ts/matrix";
import * as named from "./fixtures/ts/named";
import * as profiles from "./fixtures/ts/profiles";
import * as scope from "./fixtures/ts/scope";
import { boolean, integer, list, shape, string } from "./index";
import { DOCUMENT } from "./refs";

/**
 * The screens of the first extensions of permissions, written by hand in JSON (extensions PRs 23
 * to 26, copied under `fixtures/pr/` at the heads named there), written again in TypeScript under
 * `fixtures/ts/`: both must give the console the same screen.
 */
const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/pr/${name}`, import.meta.url), "utf8"));

describe("the screens of extensions PR 23 to 26, written in TypeScript", () => {
  it("Profiles: the page and its columns of the matrix", () => {
    const words = read("profiles.en.json");
    for (const [name, built] of [
      ["profiles.screen.json", profiles.page],
      ["profile-columns.screen.json", profiles.columns],
    ] as const) {
      const both = compared(read(name), words, built);
      expect(both.sdk).toEqual(both.hand);
      expect(both.dropped).toEqual([]);
    }
  });

  it("Scope: the page, the cell of a role, of a profile, and the line", () => {
    const words = read("scope.en.json");
    for (const [name, built] of [
      ["scope.screen.json", scope.page],
      ["scope-cell.screen.json", scope.cell],
      ["scope-profile-cell.screen.json", scope.profileCell],
      ["scope-row.screen.json", scope.row],
    ] as const) {
      const both = compared(read(name), words, built);
      expect(both.sdk).toEqual(both.hand);
      expect(both.dropped).toEqual([]);
    }
  });

  it("Named permissions: the grid, its legend and the list of permissions", () => {
    const both = compared(
      read("named-permissions.screen.json"),
      read("named-permissions.en.json"),
      named.page,
    );
    expect(both.sdk).toEqual(both.hand);
    // What the format of dev does not know yet: both forms lose it, until its own PR lands.
    expect(both.dropped).toEqual([".body[1].usedBy"]);
    expect(JSON.stringify(named.page.screen)).toContain('"usedBy"');
  });

  it("Permissions: rights, roles, overview as a heat grid, and the simulation", () => {
    const both = compared(read("matrix.screen.json"), read("matrix.en.json"), matrix.page);
    expect(both.sdk).toEqual(both.hand);
    // What the format of dev does not know yet: both forms lose it, until its own PR lands.
    expect(both.dropped).toEqual([".body[0].tabs[3].body[1].choose"]);
    expect(JSON.stringify(matrix.page.screen)).toContain('"choose"');
  });

  it("the document of Permissions: its first content, its size limit and its sharing", () => {
    const place = data(
      "permissions",
      {
        version: integer(),
        adminBypass: boolean(),
        defaultRole: string(),
        tables: list(string()),
        roles: list(shape({ id: string(), name: string(), system: boolean() })),
      },
      {
        shared: true,
        maxBytes: 100000,
        initial: {
          version: 1,
          adminBypass: true,
          defaultRole: "r_user",
          roles: [
            { id: "r_admin", name: "Admin", system: true },
            { id: "r_user", name: "User" },
          ],
        },
      },
    );
    const document = place[DOCUMENT];
    expect(declarationOf(document)).toEqual(read("permissions.document.json"));
  });
});
