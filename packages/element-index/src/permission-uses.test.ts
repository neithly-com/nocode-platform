import { describe, expect, it } from "vitest";

import { combine, indexProject, readFile, usesWithDrafts } from "./index";

const controller = `
import { Controller, Post } from "@nestjs/common";
import { Requires } from "@neithly/permissions";

@Controller("orders")
export class OrdersController {
  @Post(":id/cancel")
  @Requires("orders.cancel", { idParam: "id" })
  cancel() {}

  @Post("refund")
  @Requires({ any: ["payments.refund", "orders.cancel"] })
  refund() {}
}
`;

const workflow = (trigger: string) => `
import { Workflow } from "@repo/workflow";

@Workflow({ slug: "cancel-order", name: "Cancel order", version: 1, trigger: ${trigger} })
export class CancelOrderWorkflow {
  async run(input: unknown) {
    await NamedPermissions.checkPermission({ permission: "orders.cancel", user: input.user });
  }
}
`;

describe("permission uses", () => {
  it("reads the names a route asks for, one use for each name and call", () => {
    const { permissionUses } = readFile("apps/api/src/orders/orders.controller.ts", controller);
    expect(permissionUses?.map(({ name, kind, line }) => ({ name, kind, line }))).toEqual([
      { name: "orders.cancel", kind: "route", line: 8 },
      { name: "payments.refund", kind: "route", line: 12 },
      { name: "orders.cancel", kind: "route", line: 12 },
    ]);
  });

  it("reads the check node of a workflow, by what starts the workflow", () => {
    const kinds = Object.fromEntries(
      [
        ["http", `{ type: "http", method: "POST", path: "/cancel" }`],
        ["event", `{ type: "event", event: "order.cancelled" }`],
        ["cron", `{ type: "cron", schedule: "0 6 * * *" }`],
      ].map(([key, trigger]) => [
        key,
        readFile("apps/api/src/orders/cancel-order.workflow.ts", workflow(trigger!))
          .permissionUses?.[0]?.kind,
      ]),
    );
    expect(kinds).toEqual({ http: "workflow", event: "event", cron: "schedule" });
  });

  it("reads can() and its kin in any call, with a member call too", () => {
    const text = `
      export const ok = can(user, "invoices.export");
      export const later = this.permissions.assertCan(user, "orders.cancel", id);
      export const menu = permissions.canSome(user, "payments.refund");
    `;
    const { permissionUses } = readFile("apps/api/src/orders/orders.function.ts", text);
    expect(permissionUses?.map((use) => [use.name, use.kind])).toEqual([
      ["invoices.export", "code"],
      ["orders.cancel", "code"],
      ["payments.refund", "code"],
    ]);
  });

  it("reads only the name of a call, not a row it also gets as a string", () => {
    const text = `export const ok = can(user, "orders.cancel", "ord_42");`;
    const { permissionUses } = readFile("apps/api/src/orders/orders.function.ts", text);
    expect(permissionUses?.map((use) => use.name)).toEqual(["orders.cancel"]);
  });

  it("does not read a name it cannot know: a constant, or a template with ${}", () => {
    const text = `
      const NAME = "orders.cancel";
      export const a = can(user, NAME);
      export const b = can(user, \`orders.\${verb}\`);
      export const c = other({ permission: NAME });
    `;
    expect(readFile("apps/api/src/orders/orders.function.ts", text).permissionUses).toBeUndefined();
  });

  it("is empty for a file that asks for nothing, and for a file that is not read", () => {
    expect(
      readFile("apps/api/src/orders/orders.controller.ts", "export class A {}").permissionUses,
    ).toBeUndefined();
    expect(
      readFile("apps/api/src/orders/orders.service.ts", controller).permissionUses,
    ).toBeUndefined();
  });

  it("gathers the uses of a branch, and gives way to a draft over a file", () => {
    const files = [
      { path: "apps/api/src/orders/orders.controller.ts", text: controller },
      {
        path: "apps/api/src/orders/cancel-order.workflow.ts",
        text: workflow(`{ type: "manual" }`),
      },
    ];
    const index = indexProject(files);
    expect(index.permissionUses.map((use) => use.path)).toEqual([
      "apps/api/src/orders/orders.controller.ts",
      "apps/api/src/orders/orders.controller.ts",
      "apps/api/src/orders/orders.controller.ts",
      "apps/api/src/orders/cancel-order.workflow.ts",
    ]);
    const draft = readFile(
      "apps/api/src/orders/cancel-order.workflow.ts",
      workflow(`{ type: "manual" }`).replace("orders.cancel", "orders.refund"),
    );
    expect(
      usesWithDrafts(index.permissionUses, [draft]).filter((use) =>
        use.path.endsWith("workflow.ts"),
      ),
    ).toMatchObject([{ name: "orders.refund" }]);
    expect(
      usesWithDrafts(index.permissionUses, [], ["apps/api/src/orders/cancel-order.workflow.ts"]),
    ).toHaveLength(3);
    expect(combine([]).permissionUses).toEqual([]);
  });

  it("takes the answer of an older tool, which has no uses, as having none", () => {
    expect(usesWithDrafts(undefined, [])).toEqual([]);
  });
});
