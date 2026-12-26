import { describe, expect, it } from "vitest";

import { adoptRoles, droppedSpellings, markScoped, oldRoleNames } from "./adopt-roles";

const shipped = JSON.stringify({
  version: 1,
  adminBypass: true,
  defaultRole: "r_user",
  tables: [],
  roles: [
    { id: "r_admin", name: "Admin", system: true },
    { id: "r_user", name: "User" },
  ],
  rules: {},
});

describe("adoptRoles", () => {
  it("reads the names of ROLES, whatever the quotes", () => {
    expect(oldRoleNames(`export const ROLES = ["admin", 'editor'] as const;`)).toEqual([
      "admin",
      "editor",
    ]);
    expect(oldRoleNames(`export const ROLES = [] as const;`)).toEqual([]);
    expect(oldRoleNames(undefined)).toEqual([]);
  });

  it("names the spelling of a role that is not kept (#1748)", () => {
    expect(
      droppedSpellings(`export const ROLES = ["admin", "Admin", "editor", "editor"] as const;`),
    ).toEqual([{ kept: "admin", dropped: "Admin" }]);
    expect(droppedSpellings(`export const ROLES = ["admin", "user"] as const;`)).toEqual([]);
  });

  it("adds the roles the project had under Admin, with ids that do not change", () => {
    const text = adoptRoles(
      shipped,
      `export const ROLES = ["admin", "Shop Manager", "user"] as const;`,
    );
    const roles = JSON.parse(text).roles;
    // "admin" and "user" are the two of the file, written as the rows and the routes write them.
    expect(roles).toEqual([
      { id: "r_admin", name: "admin", system: true },
      { id: "r_user", name: "user" },
      { id: "r_shop_manager", name: "Shop Manager", parent: "r_admin" },
    ]);
  });

  it("gives each person of a project the role their row names, to the letter (#1733)", () => {
    const old = ["admin", "USER", "courier", "Shop Manager", "back-office", "Admin"];
    const text = adoptRoles(
      shipped,
      `export const ROLES = [${old.map((name) => `"${name}"`).join(", ")}] as const;`,
    );
    const { roles } = JSON.parse(text) as { roles: { id: string; name: string }[] };
    // The extension copies `auth_users.role` by this exact match, and routes name roles the same.
    const given = (name: string) => roles.filter((role) => role.name === name).map((r) => r.id);
    expect(old.slice(0, 5).map(given)).toEqual([
      ["r_admin"],
      ["r_user"],
      ["r_courier"],
      ["r_shop_manager"],
      ["r_back_office"],
    ]);
    // Two spellings of one name would be two roles of the same name: the file is refused for it.
    const lower = roles.map((role) => role.name.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });

  it("lets the one-time copy of the extension find each person's role again", () => {
    const text = adoptRoles(shipped, `export const ROLES = ["admin", "user", "manager"] as const;`);
    const { roles } = JSON.parse(text) as { roles: { id: string; name: string }[] };
    // As `role-of.ts` of the extension does it, from `auth_users.role`.
    const idOfName = (name: string) => roles.find((role) => role.name === name)?.id;
    expect(["admin", "user", "manager"].map(idOfName)).toEqual(["r_admin", "r_user", "r_manager"]);
  });

  it("keeps the shipped file as it is when there is no role to adopt", () => {
    expect(adoptRoles(shipped, `export const ROLES = [] as const;`)).toBe(shipped);
  });

  it("gives another id to a name that would take one already taken", () => {
    const text = adoptRoles(shipped, `export const ROLES = ["a-b", "a b"] as const;`);
    expect(JSON.parse(text).roles.map((role: { id: string }) => role.id)).toEqual([
      "r_admin",
      "r_user",
      "r_a_b",
      "r_a_b_2",
    ]);
  });
});

describe("markScoped", () => {
  it("marks the rules file as narrowed by Scope, once", () => {
    const marked = markScoped(shipped)!;
    expect(JSON.parse(marked).scoped).toBe(true);
    expect(markScoped(marked)).toBe(marked);
  });

  it("leaves a file that cannot be read to the check of the project", () => {
    expect(markScoped("{ nope")).toBeUndefined();
  });
});
