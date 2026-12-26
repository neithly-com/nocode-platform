import { describe, expect, it } from "vitest";

import { projectRuntime, type RuntimeFile } from "./project-runtime";

const FILES: RuntimeFile[] = [
  { path: "package.json", content: `${JSON.stringify({ dependencies: { zod: "catalog:" } })}\n` },
  { path: "src/index.ts", content: "export {};\n" },
  { path: "src/table/index.ts", content: "export const table = 1;\n", needs: "drizzle-orm" },
];
const pathsOf = (files: { path: string }[]) => files.map((file) => file.path);

describe("the runtime of the extensions in a project", () => {
  it("has the tables, and the package they are made with, where the project has a database", () => {
    const files = projectRuntime(FILES, { database: true });

    expect(pathsOf(files)).toContain("src/table/index.ts");
    const manifest = files.find((file) => file.path === "package.json")!;
    expect(JSON.parse(manifest.content!).dependencies).toEqual({
      "drizzle-orm": "catalog:",
      zod: "catalog:",
    });
  });

  it("asks for no package a project without a database lacks", () => {
    const files = projectRuntime(FILES, { database: false });

    expect(pathsOf(files)).not.toContain("src/table/index.ts");
    expect(files.find((file) => file.path === "package.json")!.content).not.toContain("drizzle");
  });

  it("removes the files it had before its folders, which would no longer compile", () => {
    expect(projectRuntime(FILES, { database: true })).toContainEqual({
      path: "src/runtime.ts",
      content: null,
    });
  });
});
