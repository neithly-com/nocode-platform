import { expect, it } from "vitest";

import { worksIn } from "#src/components/organigram/add-part-menu";

const table = { local: "clientsTable", from: "@repo/db" };

it("tells where each part works: what needs the durable engine stays in workflows", () => {
  expect(worksIn({ kind: "if", condition: "true" }, "route")).toBe(true);
  expect(worksIn({ kind: "transaction", key: "save" }, "route")).toBe(true);
  expect(worksIn({ kind: "step", name: "rows", does: "list", table }, "route")).toBe(true);
  expect(
    worksIn({ kind: "step", name: "save", does: "insert", table, upsert: true }, "route"),
  ).toBe(true);
  expect(
    worksIn({ kind: "step", name: "call", does: "http", method: "GET", url: "x" }, "route"),
  ).toBe(true);
  expect(worksIn({ kind: "step", name: "run", does: "code" }, "route")).toBe(true);
  for (const part of [
    { kind: "sleep", key: "pause", duration: "1h" },
    { kind: "group", key: "group" },
    { kind: "lock", scope: "items" },
  ] as const) {
    expect(worksIn(part, "route")).toBe(false);
    expect(worksIn(part, "workflow")).toBe(true);
  }
});
