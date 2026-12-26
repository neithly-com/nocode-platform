import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";
import { parse } from "yaml";

import { VERSIONS } from "#src/versions";

const root = join(import.meta.dirname, "../../..");

it("asks for the versions the tool is made with", async () => {
  const { catalog } = parse(await readFile(join(root, "pnpm-workspace.yaml"), "utf8")) as {
    catalog: Record<string, string>;
  };
  const versionOf = async (name: string) =>
    `^${JSON.parse(await readFile(join(root, "packages", name, "package.json"), "utf8")).version}`;

  expect(VERSIONS).toEqual({
    sdk: await versionOf("extension-sdk"),
    cli: await versionOf("cli"),
    drizzle: catalog["drizzle-orm"],
    nodeTypes: catalog["@types/node"],
    typescript: catalog["@typescript/native"]!.replace("npm:typescript@", ""),
    vite: catalog["vite"],
    vitest: catalog["vitest"],
    zod: catalog["zod"],
  });
});
