import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runtimeFiles } from "./runtime-files";

describe("the runtime of the extensions, as the tool ships it", () => {
  it("asks for Drizzle in each file that imports it, and gives none of them to the others", () => {
    const files = runtimeFiles(join(import.meta.dirname, "../../extension-sdk"));
    const sources = files.filter((file) => file.path.endsWith(".ts"));
    const forgotten = sources.filter(
      (file) => /from "drizzle-orm/.test(file.content) && file.needs !== "drizzle-orm",
    );
    const reaching = sources.filter(
      (file) =>
        file.needs === undefined &&
        /from "(?:\.\/|\.\.\/)*table\/(?!define-table)/.test(file.content),
    );

    expect(sources.some((file) => file.needs === "drizzle-orm")).toBe(true);
    expect(forgotten.map((file) => file.path)).toEqual([]);
    expect(reaching.map((file) => file.path)).toEqual([]);
  });
});
