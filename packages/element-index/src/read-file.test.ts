import { Parser } from "@lezer/common";
import { describe, expect, it, vi } from "vitest";

import {
  applyChanges,
  combine,
  editWorkflow,
  indexProject,
  kindOfPath,
  namesAt,
  readFile,
  walkOutline,
} from "./index";
import { sourceOf } from "./syntax";
import type { IndexedWorkflow, OutlineNode } from "./types";

// What the reader makes of code written as the generator writes it, and as a person might.

const SHIP_ORDER = `import { emit, group, rollback, sleep, step, Step, stepInfo, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest, type HttpResponse } from "@repo/workflow/runtime";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { orderCreatedEvent } from "#src/orders/order-created.event";

@Workflow({
  slug: "ship-order",
  name: "Expédier une commande",
  version: 2,
  trigger: { type: "event", event: orderCreatedEvent.name },
  input: orderCreatedEvent.schema,
  emits: ["shipping.failed"],
  waits: ["order.delivered"],
})
export class ShipOrderWorkflow implements WorkflowRun<unknown> {
  async run(input: { order_id: string }) {
    const invoice = await this.invoice(input);
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
        const delivered = await waitFor("order.delivered", { key: "delivered", match: { order_id: input.order_id }, timeout: "7d" });
        if (await step("late", async () => delivered === null)) {
          throw new WorkflowError(504, "Never delivered");
        }
      } catch {
        await rollback();
        await emit("shipping.failed", { order_id: input.order_id });
      } finally {
        await this.report();
      }
    });
    const rounds = await step("survey", async () => [1, 2, 3]);
    for (const [index, round] of rounds.entries()) {
      await group(\`survey[\${index}]\`, () => this.ask(round));
    }
    console.log(invoice);
    return invoice;
  }

  @Step()
  async invoice(input: { order_id: string }) {
    return sendInvoice.run({ ...stepInfo() }, input);
  }

  @Step({ attempts: 3, undo: "cancel_label" })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels" });
  }

  @Step()
  async cancel_label(label: HttpResponse) {
    return httpRequest({ method: "DELETE", url: \`https://carrier.example/labels/\${label.body.id}\` });
  }

  @Step({ transactional: true })
  async report() {
    return { done: true };
  }

  @Step()
  async ask(round: number) {
    return round;
  }
}
`;

const keysOf = (outline: OutlineNode[]): string[] =>
  outline.flatMap((node) => {
    const own = "fullKey" in node && node.fullKey !== undefined ? [node.fullKey] : [];
    switch (node.kind) {
      case "step":
        return [...own, ...keysOf(node.undo)];
      case "try":
        return [...keysOf(node.try), ...keysOf(node.catch), ...keysOf(node.finally)];
      case "if":
        return [...keysOf(node.checks), ...keysOf(node.whenTrue), ...keysOf(node.whenFalse)];
      case "for":
        return keysOf(node.body);
      case "group":
        return [...own, ...keysOf(node.body)];
      default:
        return own;
    }
  });

function workflowOf(path: string, text: string) {
  const [element] = readFile(path, text).elements;
  expect(element?.kind).toBe("workflow");
  return element as IndexedWorkflow;
}

describe("readFile", () => {
  it("knows an element by the suffix of its file, in any folder", () => {
    expect(kindOfPath("apps/api/src/orders/ship-order.workflow.ts")).toBe("workflow");
    expect(kindOfPath("apps/api/src/x/order-paid.event.ts")).toBe("event");
    expect(kindOfPath("packages/db/src/tables/orders.table.ts")).toBe("table");
    expect(kindOfPath("apps/api/src/billing/send-invoice.function.ts")).toBe("function");
    expect(kindOfPath("apps/api/src/orders/orders.module.ts")).toBe("module");
    expect(kindOfPath("apps/api/src/orders/workflows/ship-order.ts")).toBeUndefined();
    expect(readFile("README.md", "# x").elements).toEqual([]);
  });

  it("reads a workflow's identity from its decorator, even before export class", () => {
    const workflow = workflowOf("apps/api/src/orders/ship-order.workflow.ts", SHIP_ORDER);

    expect(workflow).toMatchObject({
      declaredAs: "ShipOrderWorkflow",
      slug: "ship-order",
      name: "Expédier une commande",
      version: 2,
      trigger: {
        type: "event",
        reference: { local: "orderCreatedEvent", from: "#src/orders/order-created.event" },
      },
      declared: { emits: ["shipping.failed"], waits: ["order.delivered"] },
      emits: ["shipping.failed"],
      waits: ["order.delivered"],
    });
    expect(workflow.at.line).toBe(6);
  });

  it("reads the escapes of a string as JavaScript does, a tab typed beside them", () => {
    // A tab as typed, then `\n` written: JSON refuses the first, and must still read the second.
    const text = `@Workflow({ slug: "pay\torder\\n", trigger: { type: "manual" } })
export class PayOrderWorkflow {
  async run() {}
}
`;
    expect(workflowOf("apps/api/src/orders/pay-order.workflow.ts", text).slug).toBe("pay\torder\n");
  });

  it("outlines the calls to the engine with their keys as the journal has them", () => {
    const workflow = workflowOf("apps/api/src/orders/ship-order.workflow.ts", SHIP_ORDER);

    expect(keysOf(workflow.outline)).toEqual([
      "invoice",
      "shipping",
      "shipping.label",
      "undo:shipping.label.cancel_label",
      "shipping.cool_down",
      "shipping.delivered",
      "shipping.late",
      "shipping.report",
      "survey",
      // A group whose function is an expression: its step is read all the same.
      "survey[*]",
      "survey[*].ask",
    ]);
  });

  it("says what each step does, its conditions, loops, failures and answer", () => {
    const { outline } = workflowOf("apps/api/src/orders/ship-order.workflow.ts", SHIP_ORDER);
    const [invoice, group, survey, loop, code, answer] = outline;

    expect(invoice).toMatchObject({ kind: "step", does: "function", detail: "sendInvoice" });
    expect(group).toMatchObject({ kind: "group", fullKey: "shipping" });
    const shipping = group?.kind === "group" ? group.body[0] : undefined;
    expect(shipping?.kind).toBe("try");
    if (shipping?.kind !== "try") return;
    const [label, coolDown, delivered, check] = shipping.try;
    expect(label).toMatchObject({
      kind: "step",
      does: "http",
      detail: "POST https://carrier.example/labels",
      attempts: 3,
    });
    expect(label?.kind === "step" && label.undo[0]).toMatchObject({
      does: "http",
      detail: "DELETE https://carrier.example/labels/${label.body.id}",
    });
    expect(coolDown).toMatchObject({ kind: "sleep", duration: "1h" });
    expect(delivered).toMatchObject({ kind: "wait", event: "order.delivered", timeout: "7d" });
    expect(check).toMatchObject({
      kind: "if",
      condition: 'await step("late", async () => delivered === null)',
      whenTrue: [{ kind: "fail", status: 504, message: "Never delivered" }],
      whenFalse: [],
    });
    expect(shipping.catch.map((node) => node.kind)).toEqual(["rollback", "emit"]);
    expect(shipping.finally).toMatchObject([{ kind: "step", does: "transaction" }]);
    expect(survey).toMatchObject({ kind: "step", key: "survey", does: "code" });
    expect(loop).toMatchObject({ kind: "for", over: "rounds.entries()" });
    expect(code?.kind).toBe("code");
    expect(answer).toMatchObject({ kind: "return", value: "invoice" });
  });

  // The reminders of « Facturer un chantier » were one block of code in the Pile, and « Essayer »
  // said « 1 étape »: the group was assigned, not declared, and the loop counted a turn (test of
  // 2026-12-13, J36).
  it("reads a loop that repeats while a condition holds, and a group whose result is assigned (J36)", () => {
    const { outline } = workflowOf(
      "apps/api/src/factures/facturer.workflow.ts",
      `import { group, sleep, Step, waitFor } from "@repo/workflow";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

const RELANCES = 2;

@Workflow({ slug: "facturer", trigger: { type: "event", event: "chantier.termine" } })
export class FacturerWorkflow implements WorkflowRun<unknown> {
  async run(input: { chantier_id: string }) {
    let validation: unknown = null;
    try {
      for (let tour = 1; validation === null && tour <= RELANCES; tour++) {
        validation = await group(\`relance[\${tour}]\`, async () => {
          await this.relancer(input.chantier_id);
          return waitFor("facture.validee", { key: "validee", timeout: "2m" });
        });
      }
      let reste = 2;
      while (reste > 0) {
        await sleep("1m", { key: "pause" });
        reste -= 1;
      }
      do {
        await sleep("1s", { key: "souffle" });
      } while (validation === null);
    } catch {
      return null;
    }
  }

  @Step()
  async relancer(id: string) {
    return id;
  }
}
`,
    );
    const tried = outline[1]?.kind === "try" ? outline[1].try : [];
    const [loop, , repeat, again] = tried;
    expect(loop).toMatchObject({
      kind: "for",
      over: "",
      while: "validation === null && tour <= RELANCES",
      body: [
        {
          kind: "group",
          fullKey: "relance[*]",
          body: [
            { kind: "step", fullKey: "relance[*].relancer" },
            { kind: "wait", fullKey: "relance[*].validee", event: "facture.validee" },
            { kind: "return" },
          ],
        },
      ],
    });
    expect(repeat).toMatchObject({
      kind: "for",
      while: "reste > 0",
      body: [{ kind: "sleep", key: "pause" }, { kind: "code" }],
    });
    expect(again).toMatchObject({
      kind: "for",
      while: "validation === null",
      body: [{ kind: "sleep", key: "souffle" }],
    });
  });

  it("keeps the lines of each part, for the frames of the steps and the breakpoints", () => {
    const { outline } = workflowOf("apps/api/src/orders/ship-order.workflow.ts", SHIP_ORDER);
    const shipping = outline[1];

    expect(outline[0]?.at.line).toBe(17);
    expect(shipping?.at).toMatchObject({ line: 18, endLine: 32 });
  });

  it("reads defineWorkflow as well as the decorator", () => {
    const workflow = workflowOf(
      "apps/api/src/ping.workflow.ts",
      `import { defineWorkflow, sleep } from "@repo/workflow";

export const ping = defineWorkflow({
  slug: "ping",
  trigger: { type: "event", event: "pinged" },
  input: z.object({}),
  async run(_ctx) {
    await sleep("1s", { key: "wait" });
  },
});`,
    );

    expect(workflow).toMatchObject({
      declaredAs: "ping",
      slug: "ping",
      version: 1,
      trigger: { type: "event", event: "pinged" },
    });
    expect(keysOf(workflow.outline)).toEqual(["wait"]);
  });

  it("reads the route of an HTTP workflow and its description", () => {
    const workflow = workflowOf(
      "apps/api/src/orders/create-order.workflow.ts",
      `@Workflow({ slug: "create-order", trigger: { type: "http" }, route: { method: "POST", path: "/orders" }, description: "Crée une commande." })
export class CreateOrderWorkflow {}`,
    );

    expect(workflow).toMatchObject({
      trigger: { type: "http", method: "POST", path: "/orders" },
      description: "Crée une commande.",
      outline: [],
    });
  });

  it("refuses a pause and a wait in an HTTP workflow, which runs in the request", () => {
    const path = "apps/api/src/orders/ship-order.workflow.ts";
    const http = SHIP_ORDER.replace(
      'trigger: { type: "event", event: orderCreatedEvent.name }',
      'trigger: { type: "http" }, route: { method: "POST", path: "/ship" }',
    );
    expect(http).not.toBe(SHIP_ORDER);

    const refused = readFile(path, http).problems.filter(({ code }) => code === "wait-in-http");
    const lines = http.split("\n");

    // Each one where it is written: the editor marks the line.
    expect(
      refused
        .map(({ message }) => message.match(/\((\w+)\)/)?.[1] ?? "")
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["sleep", "waitFor"]);
    for (const problem of refused) {
      expect(problem.severity).toBe("error");
      expect(lines[problem.at!.line - 1]).toMatch(/sleep\(|waitFor\(/);
    }
    // Durable, the same workflow may wait.
    expect(readFile(path, SHIP_ORDER).problems.map(({ code }) => code)).not.toContain(
      "wait-in-http",
    );
  });

  it("warns of a step that can be undone in an HTTP workflow, where an undo is not durable", () => {
    const path = "apps/api/src/orders/ship-order.workflow.ts";
    const http = SHIP_ORDER.replace(
      'trigger: { type: "event", event: orderCreatedEvent.name }',
      'trigger: { type: "http" }, route: { method: "POST", path: "/ship" }',
    );

    const warned = readFile(path, http).problems.filter(({ code }) => code === "undo-in-http");

    // The step label, which cancel_label undoes: allowed, said once.
    expect(warned).toMatchObject([
      { severity: "warning", message: expect.stringContaining("while it undoes label") },
    ]);
    expect(http.split("\n")[warned[0]!.at!.line - 1]).toContain("label");
    expect(readFile(path, SHIP_ORDER).problems.map(({ code }) => code)).not.toContain(
      "undo-in-http",
    );
  });

  it("says what it cannot read, and a file whose suffix promises an element it does not declare", () => {
    const read = readFile(
      "apps/api/src/orders/odd.workflow.ts",
      `const SLUG = "odd";
@Workflow({ slug: SLUG, trigger: { type: "manual" } })
export class OddWorkflow {}`,
    );
    expect(read.problems.map((problem) => problem.code)).toEqual(["slug-not-literal"]);
    expect(read.elements[0]).toMatchObject({ trigger: { type: "manual" } });

    expect(
      readFile("apps/api/src/orders/empty.workflow.ts", "export const x = 1;").problems,
    ).toMatchObject([{ code: "no-workflow", severity: "warning" }]);
  });

  it("reads an event, its fields and its description", () => {
    const [event] = readFile(
      "apps/api/src/orders/order-created.event.ts",
      `export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid(), "quantity": z.int() }), { description: "Commande créée" });`,
    ).elements;

    expect(event).toMatchObject({
      kind: "event",
      declaredAs: "orderCreatedEvent",
      name: "order.created",
      description: "Commande créée",
      fields: ["order_id", "quantity"],
    });
  });

  it("reads a table and the type of its columns", () => {
    const [table] = readFile(
      "packages/db/src/tables/orders.table.ts",
      `export const ordersTable = snakeCase.table("orders", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  quantity: integer().notNull(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});`,
    ).elements;

    expect(table).toMatchObject({
      kind: "table",
      name: "orders",
      columns: [
        { name: "id", type: "uuid" },
        { name: "quantity", type: "integer" },
        { name: "created_at", type: "timestamp" },
      ],
    });
  });

  it("reads the table of a module, wrapped in defineTable, without a warning", () => {
    const read = readFile(
      "packages/neithly-com--basic-auth/src/users.table.ts",
      `import { defineTable } from "@repo/extension-sdk";
import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const basicAuthUsers = defineTable(
  snakeCase.table("basic_auth_users", {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull().unique(),
  }),
);`,
    );

    expect(read.elements).toMatchObject([
      {
        kind: "table",
        name: "basic_auth_users",
        declaredAs: "basicAuthUsers",
        columns: [
          { name: "id", type: "uuid" },
          { name: "email", type: "text" },
        ],
      },
    ]);
    expect(read.problems).toEqual([]);
  });

  it("reads the values a text column lists, the mode and the size a column is given (P15)", () => {
    const [table] = readFile(
      "packages/db/src/tables/orders.table.ts",
      `const orderStatus = pgEnum("order_status", ["pending", "paid"]);
const STATES = ["a", "b"];

export const ordersTable = snakeCase.table("orders", {
  state: text({ enum: ["new", "sent"] }).notNull(),
  priority: varchar("priority", { length: 8, enum: ["low", "high"] }),
  status: orderStatus().notNull(),
  kind: text({ enum: STATES }),
  shipped_on: date({ mode: "date" }),
  paid_at: timestamp({ withTimezone: true, mode: "string" }),
  paid: boolean().notNull(),
  total: numeric({ precision: 12, scale: 2 }),
  tags: text({ enum: ["gift", "fragile"] }).array(),
});`,
    ).elements;

    expect(table).toMatchObject({ kind: "table", name: "orders" });
    expect(
      table?.kind === "table" && table.columns.map(({ at: _at, ...column }) => column),
    ).toEqual([
      { name: "state", type: "text", values: ["new", "sent"], required: true, notNull: true },
      // After its name too.
      { name: "priority", type: "varchar", values: ["low", "high"], size: { length: 8 } },
      // A pgEnum of its file gives its values.
      {
        name: "status",
        type: "orderStatus",
        values: ["pending", "paid"],
        required: true,
        notNull: true,
      },
      // A list in a constant is code: no values read.
      { name: "kind", type: "text" },
      { name: "shipped_on", type: "date", mode: "date" },
      { name: "paid_at", type: "timestamp", mode: "string" },
      { name: "paid", type: "boolean", required: true, notNull: true },
      { name: "total", type: "numeric", size: { precision: 12, scale: 2 } },
      // A list of them: what a value of it is not.
      { name: "tags", type: "text", values: ["gift", "fragile"], array: true },
    ]);
  });

  // Its form shows whether a row may leave a column empty, its key, its default and the table it
  // points at (gardening test of 2026-12-14, J3).
  it("reads whether a column is not null, the key, its default and the column it points at", () => {
    const [table] = readFile(
      "packages/db/src/tables/sites.table.ts",
      `export const sitesTable = snakeCase.table("sites", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  client_id: uuid()
    .notNull()
    .references(() => clientsTable.id, { onDelete: "cascade" }),
  parent_id: uuid().references((): AnyPgColumn => sitesTable.id),
  urgent: boolean().notNull().default(false),
  note: text().default("aucune"),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});`,
    ).elements;

    expect(
      table?.kind === "table" &&
        table.columns.map(
          ({ name, notNull, primaryKey, default: given, defaultNow, references }) => ({
            name,
            ...(notNull ? { notNull } : {}),
            ...(primaryKey ? { primaryKey } : {}),
            ...(given === undefined ? {} : { default: given }),
            ...(defaultNow ? { defaultNow } : {}),
            ...(references ? { references } : {}),
          }),
        ),
    ).toEqual([
      { name: "id", primaryKey: true, default: "sql`uuidv7()`" },
      {
        name: "client_id",
        notNull: true,
        references: { table: "clientsTable", column: "id", onDelete: "cascade" },
      },
      { name: "parent_id", references: { table: "sitesTable", column: "id" } },
      { name: "urgent", notNull: true, default: "false" },
      { name: "note", default: '"aucune"' },
      { name: "created_at", notNull: true, defaultNow: true },
    ]);
  });

  // The drawer of an insert said the other columns took their default, of one not null with
  // none too (test of 2026-12-13): what an insert must give is read from the definition.
  it("reads which columns an insert must give, and which the database or Drizzle fills", () => {
    const [table] = readFile(
      "packages/db/src/tables/orders.table.ts",
      `export const ordersTable = snakeCase.table("orders", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  number: serial(),
  code: text().primaryKey(),
  client: text().notNull(),
  total: doublePrecision().notNull(),
  status: text().notNull().default("new"),
  token: text().notNull().$defaultFn(() => "x"),
  updated_at: timestamp().notNull().$onUpdate(() => new Date()),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  rank: integer().generatedAlwaysAsIdentity(),
  note: text(),
});`,
    ).elements;

    expect(
      table?.kind === "table" &&
        table.columns.map(({ name, required, filled }) => ({ name, required, filled })),
    ).toEqual([
      { name: "id", required: undefined, filled: true },
      { name: "number", required: undefined, filled: true },
      // A primary key with nothing to fill it.
      { name: "code", required: true, filled: undefined },
      { name: "client", required: true, filled: undefined },
      { name: "total", required: true, filled: undefined },
      { name: "status", required: undefined, filled: true },
      { name: "token", required: undefined, filled: true },
      { name: "updated_at", required: undefined, filled: true },
      { name: "created_at", required: undefined, filled: true },
      { name: "rank", required: undefined, filled: true },
      // Null when it is given nothing: neither.
      { name: "note", required: undefined, filled: undefined },
    ]);
  });

  it("reads half-typed code without failing", () => {
    const whole = 'await sleep("1h", { key: "cool_down" });';
    expect(SHIP_ORDER).toContain(whole);
    const read = readFile(
      "apps/api/src/orders/ship-order.workflow.ts",
      SHIP_ORDER.replace(whole, 'await sleep("1h", '),
    );

    expect(read.elements[0]).toMatchObject({ slug: "ship-order" });
  });

  it("reads the node of a module: its name in both languages, its category, icon and input", () => {
    const path = "packages/neithly-com--basic-auth/src/hash-password.node.ts";
    const read = readFile(
      path,
      `import { defineNode } from "@repo/extension-sdk";
import { z } from "zod";

import { hashPassword } from "./password";

export default defineNode({
  name: { en: "Hash a password", fr: "Chiffrer un mot de passe" },
  description: "Gives the hash to keep instead of the password.",
  category: "auth",
  icon: "key-round",
  input: z.object({ password: z.string().min(8) }),
  output: z.object({ hash: z.string() }),
  run: async ({ password }) => ({ hash: await hashPassword(password) }),
});
`,
    );
    expect(read.problems).toEqual([]);
    expect(read.elements).toEqual([
      expect.objectContaining({
        kind: "node",
        path,
        extension: "neithly-com--basic-auth",
        slug: "hash-password",
        label: { en: "Hash a password", fr: "Chiffrer un mot de passe" },
        description: {
          en: "Gives the hash to keep instead of the password.",
          fr: "Gives the hash to keep instead of the password.",
        },
        category: "auth",
        icon: "key-round",
        schema: { fields: [expect.objectContaining({ name: "password", type: "text" })] },
      }),
    ]);
    // Written otherwise than as a default export of defineNode: nothing to offer.
    expect(readFile(path, "export const node = 1;\n").elements).toEqual([]);
  });

  it("reads a node written in short functions as the same one written with defineNode", () => {
    const path = "packages/ada--auth/src/hash-password.node.ts";
    const inputOf = (text: string) => {
      const { elements, problems } = readFile(path, text);
      expect(problems).toEqual([]);
      return elements.map((element) => {
        if (element.kind !== "node") throw new Error("Not a node");
        const { at: _, schema, ...node } = element;
        return { ...node, fields: schema?.fields.map(({ at: _at, ...field }) => field) };
      });
    };
    const short = inputOf(`import { field, node } from "@repo/extension-sdk";
import { z } from "zod";
export default node(
  "Hash a password",
  {
    description: "Gives the hash to keep.",
    category: "auth",
    icon: "key-round",
    input: { password: field("Password", z.string().min(8)), rounds: field("Rounds", z.number().optional()) },
  },
  async ({ input }) => ({ hash: input.password }),
);
`);
    const long = inputOf(`import { defineNode } from "@repo/extension-sdk";
import { z } from "zod";
export default defineNode({
  name: "Hash a password",
  description: "Gives the hash to keep.",
  category: "auth",
  icon: "key-round",
  input: z.object({ password: z.string().min(8), rounds: z.number().optional() }),
  fields: {
    password: { label: { en: "Password", fr: "Password" } },
    rounds: { label: { en: "Rounds", fr: "Rounds" } },
  },
  run: async ({ password }) => ({ hash: password }),
});
`);

    expect(short).toEqual(long);
    expect(short[0]!.fields).toHaveLength(2);
  });

  it("lists a short node that says no category under the name of its extension", () => {
    const path = "packages/ada--basic-auth/src/hash.node.ts";
    const text = `import { node } from "@repo/extension-sdk";
export default node("Hash", { input: {} }, () => ({}));
`;
    expect(readFile(path, text).elements).toEqual([
      expect.objectContaining({ extension: "ada--basic-auth", category: "basic-auth" }),
    ]);
    const long = text.replace(
      'node("Hash", { input: {} }, () => ({}))',
      "defineNode({ input: {} })",
    );
    expect(readFile(path, long).elements[0]).not.toHaveProperty("category");
  });

  it("does not take a function of the project called node for that of the SDK", () => {
    const text = `import { node } from "./tree";
export default node("Hash", { input: {} }, () => ({}));
`;
    expect(readFile("packages/ada--auth/src/hash.node.ts", text).elements).toEqual([]);
  });
});

describe("indexProject", () => {
  const event = {
    path: "apps/api/src/orders/order-created.event.ts",
    text: `export const orderCreatedEvent = defineEvent("order.created", z.object({}));`,
  };
  const module = {
    path: "apps/api/src/orders/orders.module.ts",
    text: `import { ShipOrderWorkflow } from "#src/orders/ship-order.workflow";
@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}`,
  };
  const workflow = { path: "apps/api/src/orders/ship-order.workflow.ts", text: SHIP_ORDER };

  it("gives a trigger the name of the event it imports", () => {
    const index = indexProject([event, module, workflow]);

    expect(index.elements.find((element) => element.kind === "workflow")).toMatchObject({
      trigger: { type: "event", event: "order.created" },
    });
    expect(index.problems).toEqual([]);
  });

  it("finds a workflow that no module registers, and a trigger that names no event", () => {
    const codes = indexProject([workflow]).problems.map((problem) => problem.code);

    expect(codes).toEqual(["trigger-event-unknown", "workflow-in-no-module"]);
  });

  it("finds the same slug twice in the same version, but not an old version kept beside", () => {
    const kept = {
      path: "apps/api/src/orders/ship-order.v1.workflow.ts",
      text: SHIP_ORDER.replace("version: 2", "version: 1"),
    };
    const copy = { path: "apps/api/src/orders/ship-order-copy.workflow.ts", text: SHIP_ORDER };
    const keptModule = {
      ...module,
      text: `import { ShipOrderWorkflow } from "#src/orders/ship-order.workflow";
import { ShipOrderWorkflow as Kept } from "#src/orders/ship-order.v1.workflow";
@Module({ providers: [ShipOrderWorkflow, Kept] })
export class OrdersModule {}`,
    };

    expect(
      indexProject([event, keptModule, workflow, kept]).problems.map((problem) => problem.code),
    ).not.toContain("duplicate-workflow");
    expect(
      indexProject([event, module, workflow, copy]).problems.filter(
        (problem) => problem.code === "duplicate-workflow",
      ),
    ).toHaveLength(2);
  });

  it("compares what a decorator says it emits and waits for with what the code does", () => {
    const silent = {
      ...workflow,
      text: SHIP_ORDER.replace(
        'await emit("shipping.failed", { order_id: input.order_id });',
        "",
      ).replace('waits: ["order.delivered"]', "waits: []"),
    };

    expect(indexProject([event, module, silent]).problems.map((problem) => problem.code)).toEqual([
      "declared-emits-unused",
      "undeclared-waits",
    ]);
  });

  it("reads an event its decorator declares by its definition, as it reads the trigger's (K31)", () => {
    const problemsOf = (emits: string, waits: string) =>
      indexProject([
        event,
        module,
        {
          path: "apps/api/src/orders/order-events.event.ts",
          text: `export const shippingFailedEvent = defineEvent("shipping.failed", z.object({}));
export const orderDeliveredEvent = defineEvent("order.delivered", z.object({}));`,
        },
        {
          ...workflow,
          text: SHIP_ORDER.replace(
            "\n\n@Workflow(",
            '\nimport { orderDeliveredEvent, shippingFailedEvent } from "#src/orders/order-events.event";\n\n@Workflow(',
          )
            .replace('emits: ["shipping.failed"]', `emits: ${emits}`)
            .replace('waits: ["order.delivered"]', `waits: ${waits}`),
        },
      ]).problems.map((problem) => problem.message);

    expect(problemsOf("[shippingFailedEvent.name]", "[orderDeliveredEvent.name]")).toEqual([]);
    // Both forms beside each other; one the code does not do is still said, by its name.
    expect(
      problemsOf('["shipping.failed", orderCreatedEvent.name]', "[orderDeliveredEvent.name]"),
    ).toEqual([
      "The decorator of ship-order says that it emits order.created, but its code does not.",
    ]);
    expect(problemsOf("[shippingFailedEvent.name]", "[]")).toEqual([
      "The code of ship-order waits for order.delivered, which its decorator does not declare in waits.",
    ]);
    // Written in code, or an event the index does not know: what it declares is not all known,
    // so nothing says that an event is missing from it.
    expect(problemsOf("EMITTED", "[...WAITED]")).toEqual([]);
    expect(problemsOf("[shippingFailedEvent.name]", "[unknownEvent.name]")).toEqual([]);
  });

  it("keeps the text of an option written otherwise than the literal it reads", () => {
    const text = `import { sleep, Step, waitFor, WorkflowError } from "@repo/workflow";

import { paidEvent } from "#src/orders/paid.event";

@Workflow({ slug: "pay", trigger: { type: "manual" } })
export class PayWorkflow {
  async run(input: { id: string }) {
    await this.charge();
    await sleep(5000, { key: "pause" });
    await sleep("1h", { key: "rest" });
    const paid = await waitFor(paidEvent, { key: "paid", timeout: 60_000 });
    if (!paid) throw new WorkflowError(STATUS, \`Late \${input.id}\`);
  }

  @Step({ attempts: MAX, backoff: 2000 })
  async charge() {}
}
`;
    const read = readFile("apps/api/src/orders/pay.workflow.ts", text).elements[0];
    const nodes: OutlineNode[] = [];
    if (read?.kind === "workflow") {
      for (const node of read.outline) {
        nodes.push(node);
        if (node.kind === "if") nodes.push(...node.whenTrue);
      }
    }
    const [charge, pause, rest, paid, , fail] = nodes;
    expect(charge).toMatchObject({ kind: "step", asCode: { attempts: "MAX", backoff: "2000" } });
    expect(charge).not.toHaveProperty("attempts");
    expect(pause).toMatchObject({ kind: "sleep", asCode: { duration: "5000" } });
    expect(rest).toMatchObject({ kind: "sleep", duration: "1h" });
    expect(rest).not.toHaveProperty("asCode");
    expect(paid).toMatchObject({ kind: "wait", asCode: { timeout: "60_000" } });
    expect(fail).toMatchObject({
      kind: "fail",
      asCode: { status: "STATUS", message: "`Late ${input.id}`" },
    });
  });

  it("reads drafts over the files of the branch, without changing what was read", () => {
    const read = [readFile(event.path, event.text), readFile(workflow.path, workflow.text)];

    expect(combine(read).elements[1]).toMatchObject({ trigger: { event: "order.created" } });
    expect(read[1]?.elements[0]).not.toHaveProperty("trigger.event");
  });
});

describe("sourceOf", () => {
  const path = "apps/api/src/orders/ship-order.workflow.ts";

  /** What `read` gives, and how many texts the parser read for it. */
  function parsed<T>(read: () => T) {
    const parse = vi.spyOn(Parser.prototype, "parse");
    try {
      return { value: read(), parses: parse.mock.calls.length };
    } finally {
      parse.mockRestore();
    }
  }

  it("keeps the last text it read, and reads another one again", () => {
    const source = sourceOf(SHIP_ORDER);
    const other = SHIP_ORDER.replace("version: 2", "version: 3");

    expect(sourceOf(SHIP_ORDER)).toBe(source);
    expect(sourceOf(other)).not.toBe(source);
    expect(sourceOf(other).text).toBe(other);
    expect(sourceOf(SHIP_ORDER)).not.toBe(source);
  });

  it("gives namesAt the reader's tree of the same text, and the names it gives alone", () => {
    const offset = SHIP_ORDER.indexOf("console.log(invoice)");
    sourceOf("");
    const alone = parsed(() => namesAt(SHIP_ORDER, offset));
    sourceOf("");
    readFile(path, SHIP_ORDER);

    expect(alone.parses).toBe(1);
    expect(parsed(() => namesAt(SHIP_ORDER, offset))).toEqual({ ...alone, parses: 0 });
  });

  it("gives an edit the reader's tree of the same text, and the reader the edited text's", () => {
    let at = -1;
    walkOutline(workflowOf(path, SHIP_ORDER).outline, (node) => {
      if (node.kind === "sleep") at = node.at.from;
    });
    const edit = { kind: "duration", at, duration: "2h" } as const;
    sourceOf("");
    const alone = parsed(() => editWorkflow(path, SHIP_ORDER, edit));
    readFile(path, SHIP_ORDER);
    const shared = parsed(() => editWorkflow(path, SHIP_ORDER, edit));

    expect(alone.parses).toBe(2);
    expect(shared).toEqual({ ...alone, parses: 1 });
    if (!("changes" in shared.value)) throw new Error("Refused");
    const edited = applyChanges(SHIP_ORDER, shared.value.changes);
    expect(edited).toContain('await sleep("2h", { key: "cool_down" });');
    expect(parsed(() => readFile(path, edited)).parses).toBe(0);
  });
});
