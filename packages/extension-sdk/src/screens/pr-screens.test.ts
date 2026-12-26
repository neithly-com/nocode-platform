import { readFileSync } from "node:fs";

import { screen as screenSchema } from "@repo/extensions/screens";
import { describe, expect, it } from "vitest";

import { data, declarationOf } from "./data";
import * as matrix from "./fixtures/ts/matrix";
import * as named from "./fixtures/ts/named";
import * as profiles from "./fixtures/ts/profiles";
import * as scope from "./fixtures/ts/scope";
import { boolean, integer, list, shape, string } from "./index";
import { DOCUMENT } from "./refs";
import type { ScreenDefinition } from "./screen";

// Kept in the test file: the SDK is copied into generated projects without the tests, and they
// have no `@repo/extensions`, so no other file of the package may import it.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (value: unknown): value is { [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The English sentence of a key such as `matrix.title`, in the nested object of `locales/en.json`. */
function sentence(words: unknown, key: string): string {
  const found = key
    .split(".")
    .reduce<unknown>((at, part) => (isObject(at) ? at[part] : undefined), words);
  if (typeof found !== "string") throw new Error(`No English text for the key ${key}`);
  return found;
}

/** The JSON of a screen with its `{ "key": … }` texts replaced by their English sentence. */
export function inEnglish(value: unknown, words: unknown): Json {
  if (Array.isArray(value)) return value.map((one) => inEnglish(one, words));
  if (!isObject(value)) return value as Json;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "key" && typeof value.key === "string")
    return sentence(words, value.key);
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [name, inEnglish(one, words)]),
  );
}

/** Paths of `raw` that `parsed` no longer has: what the schema of `@repo/extensions` drops. */
export function droppedKeys(raw: unknown, parsed: unknown, at = ""): string[] {
  if (Array.isArray(raw))
    return raw.flatMap((one, index) =>
      droppedKeys(one, Array.isArray(parsed) ? parsed[index] : undefined, `${at}[${index}]`),
    );
  if (!isObject(raw)) return [];
  const into = isObject(parsed) ? parsed : {};
  return Object.entries(raw).flatMap(([name, one]) =>
    name in into ? droppedKeys(one, into[name], `${at}.${name}`) : [`${at}.${name}`],
  );
}

/** Both forms as the console reads them, and what the schema drops from the one written by hand. */
export function compared(fixture: unknown, words: unknown, built: ScreenDefinition) {
  const hand = inEnglish(fixture, words);
  const parsed = screenSchema.parse(hand);
  return {
    hand: parsed,
    sdk: screenSchema.parse(JSON.parse(JSON.stringify(built.screen))),
    dropped: droppedKeys(hand, parsed),
  };
}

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
