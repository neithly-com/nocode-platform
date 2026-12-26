import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import type { InstalledExtension } from "../extension/installed";
import { field, node } from "./node";
import { lendToNodes, nodeCalls, NodeError } from "./run-node";

const hash = node(
  "Hash a password",
  {
    description: "Gives the hash to keep.",
    icon: "key-round",
    input: { password: field("Password", z.string().min(3)) },
    output: { hash: z.string() },
  },
  ({ input, settings, db }) => ({
    hash: `${settings["salt"]}:${input.password}:${db as unknown as string}`,
    inside: "never given",
  }),
);
const extensions: InstalledExtension[] = [
  { slug: "ada--auth", settings: { salt: "s" }, nodes: { hash } },
];

describe("a node written by its name", () => {
  it("says to the editor what defineNode says", () => {
    expect(hash).toMatchObject({
      kind: "node",
      name: { en: "Hash a password", fr: "Hash a password" },
      icon: "key-round",
      fields: { password: { label: { en: "Password", fr: "Password" } } },
    });
    expect(hash).not.toHaveProperty("category");
  });

  it("is called by a workflow, typed by its fields, and gives only what its output says", async () => {
    lendToNodes({ db: "db" });
    const { hash: run } = nodeCalls(extensions, "ada--auth", { hash });
    expectTypeOf(run).parameters.toEqualTypeOf<[{ password: string }]>();
    expectTypeOf(run).returns.resolves.toEqualTypeOf<{ hash: string }>();

    expect(await run({ password: "abc" })).toEqual({ hash: "s:abc:db" });
    await expect(run({ password: "a" })).rejects.toThrow(NodeError);
  });
});
