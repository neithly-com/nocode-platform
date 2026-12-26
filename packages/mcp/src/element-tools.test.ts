import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createEvent } from "@repo/element-index";
import { describe, expect, it } from "vitest";

import { createApi } from "#src/api";
import { createServer } from "#src/server";

const P = "11111111-1111-4111-8111-111111111111";
const HEAD = "a".repeat(40);
const SHA = "b".repeat(40);
const REPO = `/projects/${P}/repository`;
const MODULE = "apps/api/src/orders/orders.module.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
const SCHEMA = "packages/db/src/schema.ts";

const ordersModule = `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { OrdersController } from "#src/orders/orders.controller";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  controllers: [OrdersController],
  providers: [
    CheckoutWorkflow,
  ],
})
export class OrdersModule {}
`;

const ordersController = `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { checkoutInput, CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@ApiTags("orders")
@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/checkout")
  async checkout(@Body({ schema: checkoutInput }) body: z.output<typeof checkoutInput>) {
    return this.workflows.run(CheckoutWorkflow, body);
  }
}
`;

const schema = `// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/orders.table";
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`;

const files: Record<string, string> = {
  [MODULE]: ordersModule,
  [CONTROLLER]: ordersController,
  [SCHEMA]: schema,
};

const index = {
  elements: [
    {
      kind: "table",
      path: "packages/db/src/tables/orders.table.ts",
      name: "orders",
      declaredAs: "ordersTable",
      columns: [{ name: "id", type: "uuid" }],
    },
    {
      kind: "table",
      path: "packages/db/src/tables/accounts.table.ts",
      name: "accounts",
      declaredAs: "accountsTable",
      columns: [
        { name: "id", type: "uuid", primaryKey: true },
        { name: "email", type: "text" },
        { name: "passwordHash", type: "text", private: true },
      ],
    },
    {
      kind: "event",
      path: "apps/api/src/orders/events/order-paid.event.ts",
      name: "order.paid",
      declaredAs: "orderPaidEvent",
    },
  ],
};

interface Put {
  branch: string;
  drafts: { path: string; content: string; base: string; baseSha: string | null }[];
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const addressOf = (input: Parameters<typeof fetch>[0]) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

/** The server over a fake project: a module, its controller, the schema, one table, one event. */
async function connect(drafted: Record<string, string> = {}) {
  const puts: Put[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(addressOf(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const route = `${method} ${url.pathname}`;
    const path = url.searchParams.get("path") ?? "";
    if (route === `GET ${REPO}`) {
      return json({
        workspace: { defaultBranch: "main", branches: [{ name: "feature/x", head: HEAD }] },
      });
    }
    if (route === `GET ${REPO}/drafts`) {
      return json({ drafts: Object.keys(drafted).map((at) => ({ path: at, kind: "added" })) });
    }
    if (route === `GET ${REPO}/drafts/file`) {
      const content = drafted[path];
      return content === undefined
        ? json({ message: "No draft" }, 404)
        : json({ content, encoding: "utf-8", updatedAt: "t", base: HEAD, baseSha: null });
    }
    if (route === `GET ${REPO}/file`) {
      const text = files[path];
      return text === undefined
        ? json({ message: "No such file" }, 404)
        : json({ content: text, encoding: "utf-8", commit: HEAD, sha: SHA });
    }
    if (route === `GET ${REPO}/tree`) {
      return path === "apps/api/src/orders"
        ? json({
            entries: [
              { type: "file", path: MODULE },
              { type: "file", path: CONTROLLER },
            ],
          })
        : json({ message: "No such folder" }, 404);
    }
    if (route === `GET ${REPO}/index`) return json(index);
    if (route === `POST ${REPO}/format`) return json({ content: body.content });
    if (route === `PUT ${REPO}/drafts/batch`) {
      puts.push(body);
      return json({ drafts: [] });
    }
    return json({ message: `No route ${route}` }, 404);
  };
  const server = createServer(createApi({ url: "http://t.test", key: "nck_s" }, fetchImpl), {
    writes: true,
  });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, puts };
}

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { text: string }[])[0]!.text;
const base = { projectId: P, branch: "feature/x" };

describe("the tools that create elements", () => {
  it("are not offered without writes", async () => {
    const server = createServer(createApi({ url: "http://t.test" }, async () => json({})));
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    expect(tools.some((tool) => tool.name.startsWith("create_"))).toBe(false);
  });

  it("create a function in the nearest module, all files saved together from the head", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_function",
      arguments: { ...base, folder: "apps/api/src/orders", slug: "send-reminders" },
    });
    expect(result.isError).toBeFalsy();
    const saved = JSON.parse(textOf(result)) as {
      saved: { path: string; added: boolean }[];
      problems: unknown[];
    };
    expect(saved.saved.map((file) => file.path)).toContain(
      "apps/api/src/orders/functions/send-reminders.function.ts",
    );
    expect(saved.problems).toEqual([]);
    const draft = puts[0]!.drafts.find((item) => item.path === MODULE)!;
    expect(draft.content).toContain("SendReminders");
    // A changed file starts from what was read, a new one from the head with no blob.
    expect(draft).toMatchObject({ base: HEAD, baseSha: SHA });
    expect(
      puts[0]!.drafts.find((item) => item.path.endsWith("send-reminders.function.ts")),
    ).toMatchObject({
      base: HEAD,
      baseSha: null,
    });
  });

  it("create an event, refusing a name that exists", async () => {
    const { client, puts } = await connect();
    const created = await client.callTool({
      name: "create_event",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "order.shipped",
        fields: [{ name: "orderId", type: "uuid" }],
      },
    });
    expect(created.isError).toBeFalsy();
    expect(puts[0]!.drafts.some((item) => item.path.endsWith("order-shipped.event.ts"))).toBe(true);
    const again = await client.callTool({
      name: "create_event",
      arguments: { ...base, folder: "apps/api/src/orders", name: "order.paid", fields: [] },
    });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("exists already");
  });

  it("create a table with a relation to a table found by its name", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_table",
      arguments: {
        ...base,
        name: "shipments",
        columns: [
          { name: "order_id", type: "relation", references: "orders" },
          { name: "status", type: "enum", values: ["pending", "sent"], default: "pending" },
        ],
      },
    });
    expect(result.isError).toBeFalsy();
    const table = puts[0]!.drafts.find(
      (item) => item.path === "packages/db/src/tables/shipments.table.ts",
    )!;
    expect(table.content).toContain("ordersTable");
    expect(puts[0]!.drafts.find((item) => item.path === SCHEMA)!.content).toContain(
      "shipments.table",
    );
  });

  it("see a table and an event that are not committed yet", async () => {
    const made = createEvent(
      { folder: "apps/api/src/orders", name: "order.lost", fields: [] },
      { path: MODULE, text: ordersModule },
    );
    const lostEvent = "files" in made ? made.files[0]!.text : "";
    const { client, puts } = await connect({
      "packages/db/src/tables/owners.table.ts": `import { pgTable, uuid } from "drizzle-orm/pg-core";

export const ownersTable = pgTable("owners", { id: uuid().primaryKey() });
`,
      "apps/api/src/orders/events/order-lost.event.ts": lostEvent,
    });
    const table = await client.callTool({
      name: "create_table",
      arguments: {
        ...base,
        name: "pets",
        columns: [
          { name: "owner_id", type: "relation", references: "owners" },
          { name: "visits", type: "int", default: 0 },
        ],
      },
    });
    expect(table.isError).toBeFalsy();
    const written = puts[0]!.drafts.find((item) => item.path.endsWith("pets.table.ts"))!.content;
    expect(written).toContain("ownersTable");
    expect(written).toContain(".default(0)");
    const workflow = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "Find order",
        trigger: { type: "event", event: "order.lost" },
      },
    });
    expect(textOf(workflow)).not.toContain("No event named");
    expect(workflow.isError).toBeFalsy();
  });

  it("add the uniqueness and the indexes of a new table, refusing an unknown column", async () => {
    const { client, puts } = await connect();
    const table = {
      ...base,
      name: "pets",
      columns: [{ name: "chip", type: "string", unique: true }],
    };
    const result = await client.callTool({
      name: "create_table",
      arguments: { ...table, indexes: [{ kind: "unique", columns: ["chip", "created_at"] }] },
    });
    expect(result.isError).toBeFalsy();
    const written = puts[0]!.drafts.find((item) => item.path.endsWith("pets.table.ts"))!.content;
    expect(written).toContain(".unique()");
    expect(written).toMatch(/unique\([^)]*\)\.on\(/);
    const refused = await client.callTool({
      name: "create_table",
      arguments: { ...table, indexes: [{ kind: "index", columns: ["nope"] }] },
    });
    expect(refused.isError).toBe(true);
    expect(puts).toHaveLength(1);
  });

  it("make a folder a module, imported by the module above", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_module",
      arguments: { ...base, folder: "apps/api/src/orders/shipping" },
    });
    expect(result.isError).toBeFalsy();
    const drafts = puts[0]!.drafts;
    expect(drafts.find((item) => item.path === MODULE)!.content).toContain("OrdersShippingModule");
    expect(drafts.map((item) => item.path)).toContain(
      "apps/api/src/orders/shipping/shipping.module.ts",
    );
  });

  it("change a table that exists, all the changes or none", async () => {
    const { client, puts } = await connect({
      "packages/db/src/tables/pets.table.ts": `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const petsTable = snakeCase.table("pets", {
  id: uuid().primaryKey(),
  chip: text().notNull(),
});
`,
    });
    const table = { ...base, table: "pets" };
    const result = await client.callTool({
      name: "edit_table",
      arguments: {
        ...table,
        changes: [
          { kind: "add-column", column: { name: "visits", type: "int", default: 0 } },
          { kind: "set-unique", column: "chip", unique: true },
          { kind: "set-optional", column: "chip", optional: true },
          { kind: "add-index", index: { kind: "index", columns: ["chip", "visits"] } },
        ],
      },
    });
    expect(textOf(result)).toContain("pets.table.ts");
    const written = puts[0]!.drafts[0]!.content;
    expect(written).toContain(".default(0)");
    expect(written).toContain("chip: text().unique(),");
    expect(written).toMatch(/index\([^)]*\)\.on\(/);
    const refused = await client.callTool({
      name: "edit_table",
      arguments: { ...table, changes: [{ kind: "set-unique", column: "nope", unique: true }] },
    });
    expect(refused.isError).toBe(true);
    expect(puts).toHaveLength(1);
  });

  it("change the routes of a controller: add, document, add a block, all or none", async () => {
    const path = "apps/api/src/orders/orders.controller.ts";
    const { client, puts } = await connect({
      "apps/api/src/apps/user.guard.ts": "export {};\n",
      "packages/db/src/roles.ts":
        'export const ROLES = ["admin"] as const satisfies readonly string[];\n',
      [path]: `import { Controller, Get } from "@nestjs/common";
import { ordersTable } from "@repo/db";

@Controller("orders")
export class OrdersController {
  @Get()
  async list() {
    return [];
  }
}
`,
    });
    const result = await client.callTool({
      name: "edit_route",
      arguments: {
        ...base,
        path,
        changes: [
          { kind: "document", route: "GET /orders", summary: "List the orders" },
          { kind: "document-response", route: "GET /orders", status: 404, description: "No order" },
          {
            kind: "add-block",
            route: "GET /orders",
            place: "last",
            block: { does: "list", table: "ordersTable" },
          },
          {
            kind: "new-route",
            method: "DELETE",
            path: "x",
            table: "ordersTable",
            does: "delete",
            access: "public",
            summary: "Remove",
          },
          {
            kind: "new-route",
            method: "POST",
            path: "y",
            table: "ordersTable",
            does: "insert",
            access: "user",
            roles: ["admin"],
            status: 202,
          },
        ],
      },
    });
    expect(result.isError).toBeFalsy();
    const written = puts[0]!.drafts[0]!.content;
    expect(written).toContain('@ApiOperation({ summary: "List the orders" })');
    expect(written).toContain('@ApiResponse({ status: 404, description: "No order" })');
    expect(written).toContain("const rows = await this.db.select().from(ordersTable);");
    expect(written).toContain("@Delete(");
    expect(written).not.toContain("@ForKey()");
    expect(written).toContain('@ForUser({ roles: ["admin"] })');
    expect(written).toContain("@HttpCode(202)");
    for (const bad of [
      {
        kind: "new-route",
        method: "POST",
        path: "z",
        table: "ordersTable",
        does: "insert",
        roles: ["admin"],
      },
      {
        kind: "new-route",
        method: "POST",
        path: "z",
        table: "ordersTable",
        does: "insert",
        access: "key",
        roles: ["admin"],
      },
      {
        kind: "new-route",
        method: "GET",
        path: "z",
        table: "ordersTable",
        does: "list",
        status: 202,
      },
      {
        kind: "new-route",
        method: "GET",
        path: "z",
        table: "ordersTable",
        crud: true,
        status: 202,
      },
    ]) {
      const unclear = await client.callTool({
        name: "edit_route",
        arguments: { ...base, path, changes: [bad] },
      });
      expect(unclear.isError).toBe(true);
      expect(puts).toHaveLength(1);
    }
    const bare = await connect({ [path]: "export class X {}\n" });
    const user = { kind: "new-route", method: "GET", path: "z", access: "user" } as const;
    const noGuard = await bare.client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [user] },
    });
    expect(noGuard.isError).toBe(true);
    expect(JSON.stringify(noGuard.content)).toContain("user.guard.ts");
    const unknownRole = await client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [{ ...user, roles: ["boss"] }] },
    });
    expect(unknownRole.isError).toBe(true);
    expect(JSON.stringify(unknownRole.content)).toContain("boss");
    // A table that holds secrets: public needs a yes, and no route reads or writes them.
    const accounts = {
      kind: "new-route",
      method: "GET",
      path: "accounts",
      table: "accountsTable",
      crud: true,
    } as const;
    const unasked = await client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [{ ...accounts, access: "public" }] },
    });
    expect(unasked.isError).toBe(true);
    expect(JSON.stringify(unasked.content)).toContain("secret");
    const before = puts.length;
    const safe = await client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [{ ...accounts, access: "key" }] },
    });
    expect(safe.isError).toBeFalsy();
    const accountsCode = puts[before]!.drafts[0]!.content;
    expect(accountsCode).not.toContain("passwordHash");
    expect(accountsCode).toContain("select({ id: accountsTable.id, email: accountsTable.email })");
    expect(accountsCode).toContain('const accepted: string[] = ["email"];');
    const nothing = await client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [{ ...accounts, table: "ghostTable" }] },
    });
    expect(nothing.isError).toBe(true);
    const refused = await client.callTool({
      name: "edit_route",
      arguments: { ...base, path, changes: [{ kind: "remove-route", route: "GET /nothing" }] },
    });
    expect(refused.isError).toBe(true);
    expect(puts).toHaveLength(2);
  });

  it("create several workflows, saying which were made before one is refused", async () => {
    const { client, puts } = await connect();
    const route = (name: string, path: string) => ({
      folder: "apps/api/src/orders",
      name,
      trigger: { type: "http", method: "GET", path, access: "public" },
    });
    const made = await client.callTool({
      name: "create_workflows",
      arguments: { ...base, workflows: [route("List orders", "/orders")] },
    });
    expect(made.isError).toBeFalsy();
    const refused = await client.callTool({
      name: "create_workflows",
      arguments: {
        ...base,
        workflows: [route("Find order", "/orders/:id"), route("Bad", "no-slash")],
      },
    });
    expect(textOf(refused)).toContain("Already made: Find order");
    expect(puts).toHaveLength(2);
  });

  it("refuse a relation to a table that does not exist, naming those that do", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_table",
      arguments: {
        ...base,
        name: "shipments",
        columns: [{ name: "x_id", type: "relation", references: "nothing" }],
      },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("orders");
    expect(puts).toHaveLength(0);
  });

  it("create an HTTP workflow, its route in the controller of the module", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "Ship order",
        trigger: { type: "http", method: "POST", path: "/orders/:id/ship", access: "public" },
      },
    });
    expect(result.isError).toBeFalsy();
    const paths = puts[0]!.drafts.map((item) => item.path);
    expect(paths).toEqual(
      expect.arrayContaining([MODULE, CONTROLLER, "apps/api/src/orders/ship-order.workflow.ts"]),
    );
    expect(puts[0]!.drafts.find((item) => item.path === CONTROLLER)!.content).toContain(
      "/orders/:id/ship",
    );
  });

  it("refuses an HTTP workflow with no access: a route left open is chosen, never a default", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "Ship order",
        trigger: { type: "http", method: "POST", path: "/orders/:id/ship" },
      },
    });
    expect(result.isError).toBe(true);
    expect(puts).toHaveLength(0);
  });

  it("create an event workflow, finding the event by its name in the application", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "Notify carrier",
        trigger: { type: "event", event: "order.paid" },
      },
    });
    expect(result.isError).toBeFalsy();
    expect(
      puts[0]!.drafts.find((item) => item.path.endsWith("notify-carrier.workflow.ts"))!.content,
    ).toContain("orderPaidEvent");
    const unknown = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "X",
        trigger: { type: "event", event: "nope" },
      },
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("order.paid");
  });

  it("create a workflow on an event of an extension just added, drafts included (ADR 0097)", async () => {
    const { client, puts } = await connect({
      "packages/acme--stripe/src/paid.event.ts": `import { event } from "@repo/extension-sdk";
import { z } from "zod";

export default event("Paid", { orderId: z.string() });
`,
      "apps/api/src/extensions.ts": `import { engineEvent } from "@repo/extension-sdk/workflow";
import acmeStripe0 from "@repo/acme--stripe/src/paid.event";

export const stripePaidEvent = engineEvent("acme--stripe.paid", acmeStripe0);
`,
    });
    const result = await client.callTool({
      name: "create_workflow",
      arguments: {
        ...base,
        folder: "apps/api/src/orders",
        name: "Thank customer",
        trigger: { type: "event", event: "acme--stripe.paid" },
      },
    });
    expect(result.isError).toBeFalsy();
    const { content } = puts[0]!.drafts.find((item) =>
      item.path.endsWith("thank-customer.workflow.ts"),
    )!;
    expect(content).toContain('import { stripePaidEvent } from "#src/extensions";');
    expect(content).toContain("event: stripePaidEvent.name");
  });

  const registry = {
    "packages/workflow/src/registry.ts": "export interface Trigger {\n  schedule?: string;\n}\n",
  };
  const nightly = {
    ...base,
    folder: "apps/api/src/orders",
    name: "Close orders",
    trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },
  };

  it("create a workflow started on a schedule, with no route", async () => {
    const { client, puts } = await connect(registry);
    const result = await client.callTool({ name: "create_workflow", arguments: nightly });
    expect(result.isError).toBeFalsy();
    const written = puts[0]!.drafts.find((item) => item.path.endsWith("close-orders.workflow.ts"))!;
    expect(written.content).toContain(
      'trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" }',
    );
    expect(puts[0]!.drafts.map((item) => item.path)).not.toContain(CONTROLLER);
  });

  it("refuse a schedule where the engine of the project has none", async () => {
    const { client, puts } = await connect();
    const result = await client.callTool({ name: "create_workflow", arguments: nightly });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("does not start workflows on a schedule");
    expect(puts).toHaveLength(0);
  });

  it.each([
    ["six fields", "0 0 6 * * *", "Europe/Paris", "five fields"],
    ["a field out of range", "0 25 * * *", "Europe/Paris", "never starts"],
    ["a day that never comes", "0 6 31 2 *", "Europe/Paris", "never starts"],
    ["an unknown time zone", "0 6 * * *", "Europe/Nowhere", "Europe/Nowhere"],
  ])("refuse a schedule with %s", async (_, schedule, timezone, why) => {
    const { client, puts } = await connect(registry);
    const result = await client.callTool({
      name: "create_workflows",
      arguments: {
        ...base,
        workflows: [{ ...nightly, trigger: { type: "cron", schedule, timezone } }],
      },
    });
    expect(textOf(result)).toContain(why);
    expect(puts).toHaveLength(0);
  });

  it("refuse a folder outside an application, and a folder with no module", async () => {
    const { client } = await connect();
    const outside = await client.callTool({
      name: "create_function",
      arguments: { ...base, folder: "packages/db", slug: "x" },
    });
    expect(outside.isError).toBe(true);
    expect(textOf(outside)).toContain("src folder of an application");
    const none = await client.callTool({
      name: "create_function",
      arguments: { ...base, folder: "apps/api/src/billing", slug: "x" },
    });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("No module");
  });
});
