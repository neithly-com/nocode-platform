import { describe, expect, it } from "vitest";

import { check } from "./check";
import type { CheckProject } from "./define-check";

const files: Record<string, string> = {
  "rules.json": `{ "role": "ghost" }`,
  "roles/admin.json": "{}",
};
const project: CheckProject = {
  read: (path) => Promise.resolve(files[path]),
  list: (prefix) => Promise.resolve(Object.keys(files).filter((path) => path.startsWith(prefix))),
};

const rules = check("Rules point to existing roles", async ({ read, list, problem }) => {
  const role = JSON.parse((await read("rules.json")) ?? "{}").role as string;
  if (!(await list("roles/")).includes(`roles/${role}.json`)) {
    problem("rules.json", `The role ${role} does not exist`, "role");
  }
  problem("roles/admin.json", "Said without a place");
});

describe("a check written by its name", () => {
  it("makes what defineCheck makes", () => {
    expect(rules).toMatchObject({ kind: "check", name: "Rules point to existing roles" });
  });

  it("gives the problems it said, with the place when it said one", async () => {
    expect(await rules.run(project)).toEqual([
      { file: "rules.json", message: "The role ghost does not exist", path: "role" },
      { file: "roles/admin.json", message: "Said without a place" },
    ]);
  });

  it("starts again with no problem at each run", async () => {
    await rules.run(project);
    expect(await rules.run(project)).toHaveLength(2);
  });

  it("gives none when it found nothing wrong", async () => {
    expect(await check("Nothing", () => {}).run(project)).toEqual([]);
  });
});
