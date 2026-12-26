import { describe, expect, it } from "vitest";

import {
  countable,
  installDue,
  isMissingModule,
  silenced,
  unreadConfig,
} from "#src/lib/editor/install-due";

describe("the errors of a module not found, while an install is due (H1)", () => {
  it("knows a module TypeScript cannot resolve", () => {
    expect(
      isMissingModule("Cannot find module 'drizzle-orm' or its corresponding type declarations."),
    ).toBe(true);
    expect(
      isMissingModule(
        "Cannot find module '@repo/workflow' or its corresponding type declarations.",
      ),
    ).toBe(true);
    // A file of the project is no install: a typo there stays counted.
    expect(isMissingModule("Cannot find module './tables/x'.")).toBe(false);
    expect(isMissingModule("Cannot find module '#src/events/paid.event'.")).toBe(false);
    expect(isMissingModule("Cannot find name 'drizzle'.")).toBe(false);
    expect(isMissingModule("Type 'string' is not assignable to type 'number'.")).toBe(false);
  });

  it("is due while the server waits for an install, or a draft changes the packages", () => {
    expect(installDue("not-installed", [])).toBe(true);
    expect(installDue("installing", [])).toBe(true);
    expect(installDue("install-failed", [])).toBe(true);
    expect(installDue("ready", [{ path: "apps/api/package.json", kind: "modified" }])).toBe(true);
    expect(installDue("ready", [{ path: "packages/money/package.json", kind: "created" }])).toBe(
      true,
    );
    expect(installDue("ready", [{ path: "pnpm-workspace.yaml", kind: "modified" }])).toBe(true);
  });

  it("is due while a job installs the branch, for a server started before it", () => {
    expect(installDue("ready", [], true)).toBe(true);
    expect(installDue("ready", [], false)).toBe(false);
  });

  it("is not due for a server that reads an installed branch, nor for other drafts", () => {
    expect(installDue("ready", [])).toBe(false);
    expect(installDue("ready", [{ path: "apps/api/src/app.ts", kind: "modified" }])).toBe(false);
    // A package.json given up or removed brings nothing to install.
    expect(installDue("ready", [{ path: "apps/api/package.json", kind: "deleted" }])).toBe(false);
    // Only a file of that name: not `my-package.json`.
    expect(installDue("ready", [{ path: "docs/my-package.json", kind: "created" }])).toBe(false);
  });

  it("keeps every other error, and a missing module once nothing is due", () => {
    const errors = [
      {
        line: 1,
        message: "Cannot find module '@repo/workflow' or its corresponding type declarations.",
      },
      { line: 2, message: "Type 'string' is not assignable to type 'number'." },
    ];
    expect(countable(errors, true)).toEqual([errors[1]]);
    expect(countable(errors, false)).toEqual(errors);
  });

  it("counts an error said twice at one line once, so that every count of the editor agrees", () => {
    const twice = [
      { line: 3, message: "Property 'a' does not exist." },
      { line: 3, message: "Property 'a' does not exist." },
      { line: 4, message: "Property 'a' does not exist." },
    ];
    expect(countable(twice, false)).toEqual([twice[0], twice[2]]);
    expect(countable(twice, true)).toEqual([twice[0], twice[2]]);
  });
});

describe("the errors of a file left out whole, with no install or configuration (H1)", () => {
  const created = (path: string) => ({ path, kind: "added" });

  it("reads a file without the configuration that is still a draft", () => {
    // A new project: nothing under its root has its configuration read.
    const project = [created("package.json"), created("tsconfig.json")];
    expect(unreadConfig("apps/api/src/app.ts", [created("package.json")])).toBe(false);
    expect(unreadConfig("apps/api/src/app.ts", project)).toBe(true);
    // A new application: its files only.
    const app = [created("apps/web/tsconfig.json")];
    expect(unreadConfig("apps/web/src/main.ts", app)).toBe(true);
    expect(unreadConfig("apps/api/src/app.ts", app)).toBe(false);
    expect(unreadConfig("apps/webby/src/main.ts", app)).toBe(false);
  });

  it("reads a configuration that is committed, or only changed, as TypeScript's own", () => {
    expect(unreadConfig("src/a.ts", [{ path: "tsconfig.json", kind: "modified" }])).toBe(false);
    expect(unreadConfig("src/a.ts", [{ path: "tsconfig.json", kind: "deleted" }])).toBe(false);
    expect(unreadConfig("src/a.ts", [created("src/b.ts")])).toBe(false);
    expect(unreadConfig("src/a.ts", [created("docs/my-tsconfig.json")])).toBe(false);
  });

  it("is silenced while the packages are not there, or a job installs them", () => {
    for (const status of ["not-installed", "installing", "install-failed"] as const) {
      expect(silenced("src/a.ts", status, [])).toBe(true);
    }
    expect(silenced("src/a.ts", "ready", [], true)).toBe(true);
  });

  it("is not silenced for an installed branch with its configuration: a real error shows", () => {
    expect(silenced("src/a.ts", "ready", [])).toBe(false);
    // A package added in a draft only makes « Cannot find module » not count: not the rest.
    expect(silenced("src/a.ts", "ready", [{ path: "package.json", kind: "modified" }])).toBe(false);
  });
});
