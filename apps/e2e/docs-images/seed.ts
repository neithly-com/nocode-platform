/**
 * Makes the example project on a tool with no account yet: `node docs-images/seed.ts`, with the
 * API running and `pnpm --filter @repo/mcp build` done. It goes through the MCP server, so the
 * project is written as the tool writes it, and follows what the tool generates.
 */
import { readFileSync } from "node:fs";

import { PROJECT } from "#docs-images/config";
import { mcp } from "#docs-images/mcp";

const { call, close } = await mcp("/session/first-account");

const project = JSON.parse(
  await call("create_project", {
    ...PROJECT,
    applications: [{ slug: "api", name: "API", type: "api" }],
  }),
) as { id: string };
const on = { projectId: project.id, branch: "dev" };
const orders = "apps/api/src/orders";
const source = (file: string) => readFileSync(`docs-images/project/${file}.txt`, "utf8");

await call("create_table", {
  ...on,
  name: "orders",
  columns: [
    { name: "customer_email", type: "string" },
    { name: "total", type: "decimal" },
    { name: "status", type: "enum", values: ["pending", "paid", "invoiced"], default: "pending" },
  ],
});
await call("create_function", { ...on, folder: orders, slug: "send-invoice" });
await call("create_workflow", {
  ...on,
  folder: orders,
  name: "Confirm order",
  trigger: { type: "http", method: "POST", path: "/orders/:id/confirm", access: "key" },
});
await call("write_file", {
  ...on,
  path: `${orders}/functions/send-invoice.function.ts`,
  content: source("send-invoice.function.ts"),
});
await call("write_file", {
  ...on,
  path: `${orders}/confirm-order.workflow.ts`,
  content: source("confirm-order.workflow.ts"),
});
await call("commit_changes", { ...on, message: "feat: confirm an order and send its invoice" });
close();
console.log(`${PROJECT.name} is ready`);
