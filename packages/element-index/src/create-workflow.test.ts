// A new workflow written in the project (V3-nouvel-element): its file, its class in the providers
// of its module, and the route of an HTTP one in the controller of that module, made and listed
// when the module has none. What is written reads again as the workflow asked for.
import { describe, expect, it } from "vitest";

import {
  checkNewWorkflow,
  controllerOf,
  controllerPlaceOf,
  controllersOf,
  createController,
  createWorkflow,
  decoratorPathOf,
  routeToWorkflow,
  guardPathOf,
  type NewWorkflow,
  servesCaller,
  servesKey,
  namesMissingFromEngine,
  servesSchedules,
  servesOperations,
  slugOf,
  userGuardPathOf,
  workflowsModulePathOf,
  type WrittenFile,
} from "./create-workflow";
import { applyChanges, editWorkflow } from "./edit";
import { readFile } from "./read-file";

const ORDERS = "apps/api/src/orders/orders.module.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";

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

const notify = (trigger: NewWorkflow["trigger"]): NewWorkflow => ({
  folder: "apps/api/src/orders/workflows",
  slug: "notify-carrier",
  name: "Prévenir le transporteur",
  trigger,
});
const POST: NewWorkflow["trigger"] = { type: "http", method: "POST", path: "/notify-carrier" };

/** The files a creation writes, failing the test on a refusal. */
function written(...args: Parameters<typeof createWorkflow>): WrittenFile[] {
  const result = createWorkflow(...args);
  if ("refused" in result) throw new Error(result.refused);
  return result.files;
}

const refusal = (...args: Parameters<typeof createWorkflow>) => {
  const result = createWorkflow(...args);
  return "refused" in result ? result.refused : undefined;
};

const listed = {
  path: CONTROLLER,
  className: "OrdersController",
  listed: true,
  text: ordersController,
};

describe("the slug of a name", () => {
  it("drops the accents, the case and what is neither a letter nor a digit", () => {
    expect(slugOf("Prévenir le transporteur")).toBe("prevenir-le-transporteur");
    expect(slugOf("  Hé, ça va ? 2 fois ! ")).toBe("he-ca-va-2-fois");
    // A slug starts with a letter.
    expect(slugOf("42 réponses")).toBe("reponses");
    expect(slugOf("—")).toBe("");
  });
});

describe("a new HTTP workflow", () => {
  it("writes its file, its class in the providers of its module, and its route in the module's controller", () => {
    const [workflow, module, controller] = written(
      notify(POST),
      { path: ORDERS, text: ordersModule },
      listed,
    );

    expect(workflow).toEqual({
      path: "apps/api/src/orders/workflows/notify-carrier.workflow.ts",
      added: true,
      text: `import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

export const notifyCarrierInput = z.object({});
type Input = z.output<typeof notifyCarrierInput>;

@Workflow({
  slug: "notify-carrier",
  name: "Prévenir le transporteur",
  trigger: { type: "http" },
  route: { method: "POST", path: "/notify-carrier" },
  input: notifyCarrierInput,
})
export class NotifyCarrierWorkflow implements WorkflowRun<Input> {
  async run() {}
}
`,
    });
    expect(module).toEqual({
      path: ORDERS,
      added: false,
      text: ordersModule
        .replace(
          'import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";\n',
          '$&import { NotifyCarrierWorkflow } from "#src/orders/workflows/notify-carrier.workflow";\n',
        )
        .replace("    CheckoutWorkflow,\n", "$&    NotifyCarrierWorkflow,\n"),
    });
    expect(controller).toEqual({
      path: CONTROLLER,
      added: false,
      text: ordersController
        .replace(
          'import { checkoutInput, CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";\n',
          '$&import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/orders/workflows/notify-carrier.workflow";\n',
        )
        .replace(
          "    return this.workflows.run(CheckoutWorkflow, body);\n  }\n",
          `$&
  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
`,
        ),
    });
  });

  it("has its route read its name and documentation in its decorator, where the project serves operationOf", () => {
    const [, , controller] = written(notify(POST), { path: ORDERS, text: ordersModule }, listed, {
      documented: true,
    });

    expect(controller!.text).toBe(
      ordersController
        .replace(
          'import { ApiTags } from "@nestjs/swagger";',
          'import { ApiOperation, ApiTags } from "@nestjs/swagger";',
        )
        .replace(
          'import { checkoutInput, CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";\n',
          '$&import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/orders/workflows/notify-carrier.workflow";\nimport { operationOf } from "#src/workflows/workflow.decorator";\n',
        )
        .replace(
          "    return this.workflows.run(CheckoutWorkflow, body);\n  }\n",
          `$&
  @ApiOperation(operationOf(NotifyCarrierWorkflow))
  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
`,
        ),
    );
  });

  it("knows a project whose decorator serves operationOf, and where that decorator is", () => {
    expect(servesOperations("export function operationOf(workflow: Type<WorkflowRun>) {")).toBe(
      true,
    );
    // Made before it: its routes get no operation, rather than an import that does not exist.
    expect(servesOperations("export function Workflow(options: WorkflowOptions) {")).toBe(false);
    expect(servesOperations("// operationOf is not here")).toBe(false);
    expect(decoratorPathOf("apps/api/src/orders/shipping")).toBe(
      "apps/api/src/workflows/workflow.decorator.ts",
    );
    expect(decoratorPathOf("apps/backoffice/src")).toBe(
      "apps/backoffice/src/workflows/workflow.decorator.ts",
    );
  });

  it("reads again as the workflow asked for, with nothing wrong, and its module provides it", () => {
    const [workflow, module] = written(notify(POST), { path: ORDERS, text: ordersModule }, listed);
    const read = readFile(workflow!.path, workflow!.text);
    expect(read.problems).toEqual([]);
    expect(read.elements).toMatchObject([
      {
        kind: "workflow",
        slug: "notify-carrier",
        name: "Prévenir le transporteur",
        declaredAs: "NotifyCarrierWorkflow",
        trigger: { type: "http", method: "POST", path: "/notify-carrier" },
        outline: [],
      },
    ]);
    expect(readFile(module!.path, module!.text).modules[0]?.providers).toEqual([
      { local: "CheckoutWorkflow", from: "#src/orders/workflows/checkout.workflow" },
      { local: "NotifyCarrierWorkflow", from: "#src/orders/workflows/notify-carrier.workflow" },
    ]);
  });

  it("takes a first part in its empty run", () => {
    const [workflow] = written(notify(POST), { path: ORDERS, text: ordersModule }, listed);
    const result = editWorkflow(workflow!.path, workflow!.text, {
      kind: "insert",
      place: { last: "run" },
      part: { kind: "step", name: "call", does: "code" },
    });
    if ("refused" in result) throw new Error(result.refused);
    const read = readFile(workflow!.path, applyChanges(workflow!.text, result.changes));
    expect(read.elements[0]).toMatchObject({ outline: [{ kind: "step", key: "call" }] });
  });

  it("takes its input from the query for a GET or a DELETE", () => {
    const get = written(
      notify({ type: "http", method: "GET", path: "/carriers" }),
      { path: ORDERS, text: ordersModule },
      listed,
    )[2]!.text;
    expect(get).toContain(`  @Get("/carriers")
  async notifyCarrier(@Query({ schema: notifyCarrierInput }) query: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, query);
  }`);
    expect(get).toContain(
      'import { Body, Controller, Get, Inject, Post, Query } from "@nestjs/common";',
    );
  });

  it("takes a parameter of its path as a field of its input, which its route reads in the path (J34)", () => {
    const [workflow, , controller] = written(
      notify({ type: "http", method: "POST", path: "/orders/:id/ship" }),
      { path: ORDERS, text: ordersModule },
      listed,
    );
    expect(workflow!.text).toContain(
      "export const notifyCarrierInput = z.object({ id: z.uuid() });",
    );
    expect(workflow!.text).toContain('route: { method: "POST", path: "/orders/:id/ship" },');
    expect(controller!.text).toContain(`  @Post("/orders/:id/ship")
  async notifyCarrier(
    @Param({ schema: z.object(notifyCarrierInput.shape).pick({ id: true }) }) params: Pick<z.output<typeof notifyCarrierInput>, "id">,
    @Body({ schema: z.object(notifyCarrierInput.shape).omit({ id: true }) }) body: Omit<z.output<typeof notifyCarrierInput>, "id">,
  ) {
    return this.workflows.run(NotifyCarrierWorkflow, { ...body, ...params });
  }`);
    expect(controller!.text).toContain(
      'import { Body, Controller, Inject, Param, Post } from "@nestjs/common";',
    );
    const read = readFile(workflow!.path, workflow!.text);
    expect(read.problems).toEqual([]);
    expect(read.elements[0]).toMatchObject({
      trigger: { type: "http", method: "POST", path: "/orders/:id/ship" },
    });
  });

  // An action answered 201 Created, Nest's own for a POST, with no way to change it (J41).
  it("writes the code its route answers when it is not Nest's own, and nothing when it is (J41)", () => {
    const [, , controller] = written(
      notify({ type: "http", method: "POST", path: "/orders/:id/finish", status: 200 }),
      { path: ORDERS, text: ordersModule },
      listed,
    );
    expect(controller!.text).toContain(`  @Post("/orders/:id/finish")
  @HttpCode(200)
  async notifyCarrier(`);
    expect(controller!.text).toContain(
      'import { Body, Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";',
    );
    for (const trigger of [
      { ...POST, status: 201 },
      { type: "http", method: "GET", path: "/notify-carrier", status: 200 },
    ] as const) {
      const [, , own] = written(notify(trigger), { path: ORDERS, text: ordersModule }, listed);
      expect(own!.text).not.toContain("HttpCode");
    }
    expect(checkNewWorkflow(notify({ ...POST, status: 418 as unknown as 200 }))).toBe(
      "The code 418 is not one of 200, 201, 202, 204.",
    );
  });

  it("reads each parameter of the path of a GET, the rest of its input in the query (J34)", () => {
    const [workflow, , controller] = written(
      notify({ type: "http", method: "GET", path: "/orders/:orderId/lines/:line" }),
      { path: ORDERS, text: ordersModule },
      listed,
    );
    expect(workflow!.text).toContain(
      "export const notifyCarrierInput = z.object({ orderId: z.uuid(), line: z.string() });",
    );
    expect(controller!.text).toContain(`  @Get("/orders/:orderId/lines/:line")
  async notifyCarrier(
    @Param({ schema: z.object(notifyCarrierInput.shape).pick({ orderId: true, line: true }) }) params: Pick<z.output<typeof notifyCarrierInput>, "orderId" | "line">,
    @Query({ schema: z.object(notifyCarrierInput.shape).omit({ orderId: true, line: true }) }) query: Omit<z.output<typeof notifyCarrierInput>, "orderId" | "line">,
  ) {
    return this.workflows.run(NotifyCarrierWorkflow, { ...query, ...params });
  }`);
  });

  it("needs z itself, not its type only, for the schemas of a route with parameters (K10)", () => {
    const typed = (imports: string) => ({
      ...listed,
      text: ordersController.replace('import { z } from "zod";', imports),
    });
    const zodOf = (imports: string) =>
      written(
        notify({ type: "http", method: "POST", path: "/orders/:id/ship" }),
        { path: ORDERS, text: ordersModule },
        typed(imports),
      )[2]!
        .text.split("\n")
        .filter((line) => line.endsWith('from "zod";'));

    expect(zodOf('import type { z } from "zod";')).toEqual(['import { z } from "zod";']);
    expect(zodOf('import type { z, ZodType } from "zod";')).toEqual([
      'import { z, type ZodType } from "zod";',
    ]);
    expect(zodOf('import { type z } from "zod";')).toEqual(['import { z } from "zod";']);
  });

  it("makes the controller of a module that has none, and lists it before the providers", () => {
    const shipping = `import { Module } from "@nestjs/common";

import { LabelOrderWorkflow } from "#src/orders/shipping/label-order.workflow";

@Module({
  providers: [LabelOrderWorkflow],
})
export class ShippingModule {}
`;
    const path = "apps/api/src/orders/shipping/shipping.module.ts";
    const place = controllerOf({ path, text: shipping });
    expect(place).toEqual({
      path: "apps/api/src/orders/shipping/shipping.controller.ts",
      className: "ShippingController",
      listed: false,
    });
    if ("refused" in place) return;
    const [, module, controller] = written(
      { ...notify(POST), folder: "apps/api/src/orders/shipping" },
      { path, text: shipping },
      { ...place, text: undefined },
    );
    expect(module!.text).toBe(`import { Module } from "@nestjs/common";

import { LabelOrderWorkflow } from "#src/orders/shipping/label-order.workflow";
import { NotifyCarrierWorkflow } from "#src/orders/shipping/notify-carrier.workflow";
import { ShippingController } from "#src/orders/shipping/shipping.controller";

@Module({
  controllers: [ShippingController],
  providers: [LabelOrderWorkflow, NotifyCarrierWorkflow],
})
export class ShippingModule {}
`);
    // Filed under the folder of its module in the OpenAPI, which the console groups routes by.
    expect(controller).toEqual({
      path: "apps/api/src/orders/shipping/shipping.controller.ts",
      added: true,
      text: `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/orders/shipping/notify-carrier.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@ApiTags("orders/shipping")
@Controller()
export class ShippingController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
}
`,
    });
  });

  it("makes a controller whose route reads its name and documentation in its decorator", () => {
    const shipping = `import { Module } from "@nestjs/common";

@Module({
  providers: [],
})
export class ShippingModule {}
`;
    const path = "apps/api/src/orders/shipping/shipping.module.ts";
    const place = controllerOf({ path, text: shipping });
    if ("refused" in place) throw new Error(place.refused);
    const [, , controller] = written(
      { ...notify(POST), folder: "apps/api/src/orders/shipping" },
      { path, text: shipping },
      { ...place, text: undefined },
      { documented: true },
    );

    expect(controller!.text).toBe(`import { Body, Controller, Inject, Post } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/orders/shipping/notify-carrier.workflow";
import { operationOf } from "#src/workflows/workflow.decorator";
import { Workflows } from "#src/workflows/workflows.module";

@ApiTags("orders/shipping")
@Controller()
export class ShippingController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @ApiOperation(operationOf(NotifyCarrierWorkflow))
  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
}
`);
  });

  it("goes in the root module of its application, whose providers also hold objects", () => {
    // app.module.ts as the generator writes it: its global pipe and interceptor are objects.
    const app = `import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";

import { HealthModule } from "#src/health/health.module";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule, HealthModule],
  providers: [
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
  ],
})
export class AppModule {}
`;
    const path = "apps/api/src/app.module.ts";
    const place = controllerOf({ path, text: app });
    expect(place).toEqual({
      path: "apps/api/src/app.controller.ts",
      className: "AppController",
      listed: false,
    });
    if ("refused" in place) return;
    const [workflow, module, controller] = written(
      { ...notify(POST), folder: "apps/api/src" },
      { path, text: app },
      { ...place, text: undefined },
    );
    expect(workflow!.path).toBe("apps/api/src/notify-carrier.workflow.ts");
    expect(module!.text).toBe(`import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from "@nestjs/common";
import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";

import { AppController } from "#src/app.controller";
import { HealthModule } from "#src/health/health.module";
import { NotifyCarrierWorkflow } from "#src/notify-carrier.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule, HealthModule],
  controllers: [AppController],
  providers: [
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },
    NotifyCarrierWorkflow,
  ],
})
export class AppModule {}
`);
    expect(readFile(module!.path, module!.text).modules[0]?.providers).toEqual([
      { local: "NotifyCarrierWorkflow", from: "#src/notify-carrier.workflow" },
    ]);
    // At the root of the application: no folder to file it under in the OpenAPI.
    expect(controller).toEqual({
      path: "apps/api/src/app.controller.ts",
      added: true,
      text: `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { z } from "zod";

import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/notify-carrier.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@Controller()
export class AppController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
}
`,
    });
  });

  it("gives Workflows to a controller that has no constructor, first in its class", () => {
    const bare = `import { Controller, Get } from "@nestjs/common";

@Controller()
export class OrdersController {
  @Get("/ping")
  ping() {
    return "pong";
  }
}
`;
    const [, , controller] = written(
      notify(POST),
      { path: ORDERS, text: ordersModule },
      { ...listed, text: bare },
    );
    expect(controller!.text)
      .toBe(`import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { z } from "zod";

import { notifyCarrierInput, NotifyCarrierWorkflow } from "#src/orders/workflows/notify-carrier.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Get("/ping")
  ping() {
    return "pong";
  }

  @Post("/notify-carrier")
  async notifyCarrier(@Body({ schema: notifyCarrierInput }) body: z.output<typeof notifyCarrierInput>) {
    return this.workflows.run(NotifyCarrierWorkflow, body);
  }
}
`);
  });

  it("calls Workflows by the name its controller gives it, and keeps a type import of z", () => {
    const named = ordersController
      .replace('import { z } from "zod";', 'import type { z } from "zod";')
      .replaceAll("workflows: Workflows", "engine: Workflows")
      .replace("this.workflows.run", "this.engine.run");
    const [, , controller] = written(
      notify(POST),
      { path: ORDERS, text: ordersModule },
      { ...listed, text: named },
    );
    expect(controller!.text).toContain("return this.engine.run(NotifyCarrierWorkflow, body);");
    expect(controller!.text).toContain('import type { z } from "zod";');
    expect(controller!.text).not.toContain('import { z } from "zod";');
  });
});

describe("a new workflow started by an event", () => {
  it("imports the event, takes its payload as input, and is only provided by its module", () => {
    const files = written(
      notify({
        type: "event",
        event: {
          name: "order.paid",
          variable: "orderPaidEvent",
          path: "apps/api/src/orders/events/order-paid.event.ts",
        },
      }),
      { path: ORDERS, text: ordersModule },
    );
    expect(files.map((file) => file.path)).toEqual([
      "apps/api/src/orders/workflows/notify-carrier.workflow.ts",
      ORDERS,
    ]);
    expect(files[0]!.text).toBe(`import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "notify-carrier",
  name: "Prévenir le transporteur",
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class NotifyCarrierWorkflow implements WorkflowRun<Input> {
  async run() {}
}
`);
    const read = readFile(files[0]!.path, files[0]!.text);
    expect(read.problems).toEqual([]);
    // Alone, the file knows the event by its import; the index of the branch names it.
    expect(read.elements[0]).toMatchObject({
      trigger: {
        type: "event",
        reference: { local: "orderPaidEvent", from: "#src/orders/events/order-paid.event" },
      },
      inputOf: "event",
    });
  });
});

describe("a new scheduled workflow (ADR 0077)", () => {
  const cron = (schedule: string, timezone = "Europe/Paris"): NewWorkflow["trigger"] => ({
    type: "cron",
    schedule,
    timezone,
  });

  it("writes its schedule and its zone, an empty input, and is only provided by its module", () => {
    const files = written(
      notify(cron(" 0 6 * * * ")),
      { path: ORDERS, text: ordersModule },
      undefined,
      { scheduled: true },
    );
    expect(files.map((file) => file.path)).toEqual([
      "apps/api/src/orders/workflows/notify-carrier.workflow.ts",
      ORDERS,
    ]);
    expect(files[0]!.text).toBe(`import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

const notifyCarrierInput = z.object({});
type Input = z.output<typeof notifyCarrierInput>;

@Workflow({
  slug: "notify-carrier",
  name: "Prévenir le transporteur",
  trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },
  input: notifyCarrierInput,
})
export class NotifyCarrierWorkflow implements WorkflowRun<Input> {
  async run() {}
}
`);
    expect(readFile(files[0]!.path, files[0]!.text).problems).toEqual([]);
  });

  it.each(["", "0 6 * *", "0 0 6 * * *"])("refuses %j, which is not five fields", (schedule) => {
    expect(
      refusal(notify(cron(schedule)), { path: ORDERS, text: ordersModule }, undefined, {
        scheduled: true,
      }),
    ).toContain("five fields");
  });

  it("refuses a time zone that does not exist", () => {
    expect(
      refusal(notify(cron("0 6 * * *", "Europe/Nowhere")), { path: ORDERS, text: ordersModule }),
    ).toContain("Europe/Nowhere");
  });

  it("is refused where the engine does not start workflows on a schedule", () => {
    expect(refusal(notify(cron("0 6 * * *")), { path: ORDERS, text: ordersModule })).toContain(
      "Update the code of the tool",
    );
  });

  it("knows an engine that starts workflows on a schedule", () => {
    expect(servesSchedules('| { type: "cron"; schedule?: string; timezone?: string }')).toBe(true);
    expect(servesSchedules('| { type: "http" | "cron" | "table" | "discord" };')).toBe(false);
  });
});

describe("the controller that serves a new route", () => {
  const module = (controllers: string, imports = "") => ({
    path: ORDERS,
    text: `import { Module } from "@nestjs/common";
${imports}
@Module({ controllers: [${controllers}] })
export class OrdersModule {}
`,
  });

  it("is the one named as the module among those it lists, else its first", () => {
    const imports = `import { AdminController } from "#src/orders/admin.controller";
import { OrdersController } from "#src/orders/orders.controller";
`;
    expect(controllerOf(module("AdminController, OrdersController", imports))).toEqual({
      path: CONTROLLER,
      className: "OrdersController",
      listed: true,
    });
    expect(controllerOf(module("AdminController", imports))).toEqual({
      path: "apps/api/src/orders/admin.controller.ts",
      className: "AdminController",
      listed: true,
    });
  });

  it("lists every controller of the module, its own first, the own one to create when none", () => {
    const imports = `import { AdminController } from "#src/orders/admin.controller";
import { OrdersController } from "#src/orders/orders.controller";
`;
    expect(controllersOf(module("AdminController, OrdersController", imports))).toEqual([
      { path: CONTROLLER, className: "OrdersController", listed: true },
      {
        path: "apps/api/src/orders/admin.controller.ts",
        className: "AdminController",
        listed: true,
      },
    ]);
    expect(controllersOf(module(""))).toEqual([
      { path: CONTROLLER, className: "OrdersController", listed: false },
    ]);
    // One that is not imported has no file to write in: it is left out, not offered.
    expect(controllersOf(module("AdminController, Local", imports))).toEqual([
      {
        path: "apps/api/src/orders/admin.controller.ts",
        className: "AdminController",
        listed: true,
      },
    ]);
  });

  it("makes a new controller, listed in its module, that a route can then be added to", () => {
    const folder = "apps/api/src/orders";
    expect(controllerPlaceOf(folder, "Remboursements")).toEqual({
      path: `${folder}/remboursements.controller.ts`,
      className: "RemboursementsController",
      listed: false,
    });
    expect(controllerPlaceOf(folder, "  ")).toBeUndefined();
    const place = controllerPlaceOf(folder, "Refunds")!;
    const made = createController(module("OrdersController"), place, "/refunds/");
    if ("refused" in made) throw new Error(made.refused);
    expect(made.moduleText).toContain("controllers: [OrdersController, RefundsController]");
    expect(made.moduleText).toContain('from "#src/orders/refunds.controller"');
    expect(made.controller).toMatchObject({ path: place.path, added: true });
    expect(made.controller.text).toContain('@Controller("refunds")');
    expect(made.controller.text).toContain('@ApiTags("orders")');
    expect(made.controller.text).toContain("export class RefundsController {}");
    // Its routes are written as in any controller, under its prefix.
    const route = editWorkflow(
      place.path,
      made.controller.text,
      {
        kind: "route-new",
        method: "GET",
        path: "ping",
      },
      [],
    );
    if ("refused" in route) throw new Error(route.refused);
    expect(applyChanges(made.controller.text, route.changes)).toContain('@Get("ping")');
    // Outside an application there is no alias to import it by.
    expect(
      createController(module(""), { ...place, path: "libs/x/refunds.controller.ts" }, ""),
    ).toHaveProperty("refused");
  });

  it("adds a route that runs a workflow that exists, and keeps its other route", () => {
    const made = routeToWorkflow(
      {
        path: "apps/api/src/orders/workflows/checkout.workflow.ts",
        method: "POST",
        route: "/pay",
        access: "key",
      },
      { path: ORDERS, text: ordersModule },
      listed,
      { documented: false, keyed: true },
    );
    if ("refused" in made) throw new Error(made.refused);
    expect(made.controller.added).toBe(false);
    expect(made.controller.text).toContain('@Post("/checkout")');
    expect(made.controller.text).toContain('@Post("/pay")');
    expect(made.controller.text).toContain("this.workflows.run(CheckoutWorkflow, body)");
    expect(
      routeToWorkflow(
        { path: "apps/api/src/orders/checkout.ts", method: "POST", route: "/pay" },
        { path: ORDERS, text: ordersModule },
        listed,
        { documented: false, keyed: true },
      ),
    ).toHaveProperty("refused");
  });

  it("writes the summary of a route to a workflow that exists, on that route alone", () => {
    const link = (documented: boolean) =>
      routeToWorkflow(
        {
          path: "apps/api/src/orders/workflows/checkout.workflow.ts",
          method: "POST",
          route: "/pay",
          summary: "Pay an order",
        },
        { path: ORDERS, text: ordersModule },
        listed,
        { documented, keyed: false },
      );
    const plain = link(false);
    if ("refused" in plain) throw new Error(plain.refused);
    expect(plain.controller.text).toContain('@ApiOperation({ summary: "Pay an order" })');
    expect(plain.controller.text).toContain("import { ApiOperation");
    const documented = link(true);
    if ("refused" in documented) throw new Error(documented.refused);
    expect(documented.controller.text).toContain(
      '@ApiOperation({ ...operationOf(CheckoutWorkflow), summary: "Pay an order" })',
    );
  });

  it("is refused when the module declares it itself, or does not write its list", () => {
    expect(controllerOf(module("OrdersController"))).toEqual({
      refused:
        "The controller OrdersController is not imported from a file of the project: add the route in the Code view.",
    });
    expect(
      controllerOf({
        path: ORDERS,
        text: ordersModule.replace("[OrdersController]", "CONTROLLERS"),
      }),
    ).toEqual({
      refused: "The controllers of this module are not a list of classes: add it in the Code view.",
    });
    expect(controllerOf({ path: ORDERS, text: "export class OrdersModule {}\n" })).toEqual({
      refused: "This file has no @Module class.",
    });
  });
});

describe("what a new workflow refuses", () => {
  it("says what is wrong with what is typed", () => {
    const check = (change: Partial<NewWorkflow>) =>
      checkNewWorkflow({ ...notify(POST), ...change });
    expect(check({ folder: "packages/billing/src" })).toBe(
      "A workflow is created in the src folder of an application (apps/<application>/src).",
    );
    expect(check({ folder: "apps/api" })).toBe(
      "A workflow is created in the src folder of an application (apps/<application>/src).",
    );
    expect(check({ name: "   " })).toBe("The name is empty.");
    expect(check({ name: "Deux\nlignes" })).toBe("The name fits on one line.");
    expect(check({ slug: "Notify" })).toBe(
      "The slug is written in lowercase letters, digits and hyphens, without a hyphen at either end: notify-carrier.",
    );
    expect(check({ slug: "notify-" })).toBe(
      "The slug is written in lowercase letters, digits and hyphens, without a hyphen at either end: notify-carrier.",
    );
    expect(check({ trigger: { type: "http", method: "POST", path: "notify" } })).toBe(
      "The path starts with /: /notify-carrier.",
    );
    expect(check({ trigger: { type: "http", method: "POST", path: "/orders/:id" } })).toBe(
      undefined,
    );
    for (const path of ["/orders/:", "/orders/a:id", "/orders/:id-x", "/orders/:1d"]) {
      expect(check({ trigger: { type: "http", method: "POST", path } })).toBe(
        "A path parameter is written :name, alone between two /: /sites/:id/finish.",
      );
    }
    expect(
      check({ trigger: { type: "http", method: "POST", path: "/orders/:id/lines/:id" } }),
    ).toBe("The parameter :id is in the path twice.");
    expect(check({ trigger: { type: "http", method: "POST", path: "/commandes payées" } })).toBe(
      "The path only takes letters without accents, digits, hyphens, dots, ~ and /.",
    );
    expect(
      check({
        trigger: {
          type: "event",
          event: {
            name: "order.shipped",
            variable: "orderShippedEvent",
            path: "apps/shipping/src/order-shipped.event.ts",
          },
        },
      }),
    ).toBe("The event order.shipped belongs to another application.");
    expect(check({})).toBeUndefined();
  });

  it("is refused by the module of the engine, which would import its own controller back", () => {
    // The engine's module: what a new project has in apps/api/src/workflows, the folder an element
    // would be filed in by a click there. Its first @Module is only loaded by forFeature.
    const engine = {
      path: "apps/api/src/workflows/workflows.module.ts",
      text: `import { Global, Module } from "@nestjs/common";

export const WORKFLOW_DB = Symbol("WORKFLOW_DB");

@Module({})
class WorkflowEventsModule {}

@Global()
@Module({ providers: [] })
export class WorkflowsModule {}
`,
    };
    const said =
      "The module of the engine takes no element: choose another folder of the application.";
    expect(controllerOf(engine)).toEqual({ refused: said });
    expect(
      refusal({ ...notify(POST), folder: "apps/api/src/workflows" }, engine, {
        path: "apps/api/src/workflows/workflows.controller.ts",
        className: "WorkflowsController",
        listed: false,
        text: undefined,
      }),
    ).toBe(said);
  });

  it("refuses what it would write wrong in the module or the controller", () => {
    const module = { path: ORDERS, text: ordersModule };
    expect(
      refusal(
        notify(POST),
        { path: ORDERS, text: ordersModule.replace("@Module({", "@Module({\n  ...base,") },
        listed,
      ),
    ).toBe("This module is written with “...”: add it in the Code view.");
    expect(refusal({ ...notify(POST), slug: "checkout" }, module, listed)).toBe(
      "This module already has CheckoutWorkflow in its providers.",
    );
    expect(
      refusal(notify(POST), module, {
        ...listed,
        text: ordersController.replaceAll("checkout(", "notifyCarrier("),
      }),
    ).toBe("The controller OrdersController already has a method notifyCarrier.");
    expect(
      refusal(notify(POST), module, {
        ...listed,
        text: ordersController.replace(
          "@Inject(Workflows) private readonly workflows: Workflows",
          "private readonly db: Db",
        ),
      }),
    ).toBe(
      "The constructor of OrdersController does not receive Workflows: add the route in the Code view.",
    );
    expect(refusal(notify(POST), module, { ...listed, text: undefined })).toBe(
      `The controller OrdersController of the module cannot be found: ${CONTROLLER}.`,
    );
    expect(refusal(notify(POST), module, { ...listed, listed: false })).toBe(
      `${CONTROLLER} exists without being in the controllers of the module: add the route in the Code view.`,
    );
  });
});

describe("the access of a new HTTP route (ADR 0041)", () => {
  const keyed = (access?: "key" | "public"): NewWorkflow["trigger"] => ({
    ...(POST as Extract<NewWorkflow["trigger"], { type: "http" }>),
    ...(access === undefined ? {} : { access }),
  });
  const controllerOfCreation = (trigger: NewWorkflow["trigger"], keyedProject: boolean) =>
    written(notify(trigger), { path: ORDERS, text: ordersModule }, listed, {
      keyed: keyedProject,
    })[2]!.text;

  it("writes @ForKey() on a route of access key, and imports it from the guard", () => {
    const text = controllerOfCreation(keyed("key"), true);

    expect(text).toContain('import { ForKey } from "#src/apps/api-key.guard";');
    expect(text).toMatch(/@Post\("\/notify-carrier"\)\n\s+@ForKey\(\)\n\s+async notifyCarrier/);
  });

  it("writes nothing for a public route, a route that says nothing, or a project without ForKey", () => {
    for (const text of [
      controllerOfCreation(keyed("public"), true),
      controllerOfCreation(keyed(), true),
      controllerOfCreation(keyed("key"), false),
    ]) {
      expect(text).not.toContain("ForKey");
    }
  });

  it("knows a guard that serves ForKey, and where it is", () => {
    expect(servesKey("export const ForKey = () => applyDecorators();")).toBe(true);
    expect(servesKey("export class ApiKeyGuard {}")).toBe(false);
    expect(guardPathOf("apps/api/src/orders/workflows")).toBe("apps/api/src/apps/api-key.guard.ts");
  });
});

describe("a new HTTP route that asks for a signed-in user (ADR 0069)", () => {
  const forUser: NewWorkflow["trigger"] = {
    ...(POST as Extract<NewWorkflow["trigger"], { type: "http" }>),
    access: "user",
  };
  const module = { path: ORDERS, text: ordersModule };

  it("gives the caller of the route to its workflow, which says it can take it", () => {
    const [workflow, , controller] = written(notify(forUser), module, listed, { users: true });

    expect(workflow!.text).toContain(
      "class NotifyCarrierWorkflow implements WorkflowRun<Input, unknown, CurrentUser> {",
    );
    expect(controller!.text).toMatch(/@Post\("\/notify-carrier"\)\n\s+@ForUser\(\)/);
    expect(controller!.text).toContain("@Caller() currentUser: CurrentUser)");
    expect(controller!.text).toContain("run(NotifyCarrierWorkflow, body, currentUser)");
  });

  it("is refused where nothing guards such a route", () => {
    expect(refusal(notify(forUser), module, listed)).toContain("no signed-in users yet");
  });

  it("knows the code that gives a workflow its caller, and where the guard is", () => {
    expect(servesCaller("...[caller]: CallerOf<Run>")).toBe(true);
    expect(servesCaller("async run(workflow, input) {}")).toBe(false);
    expect(userGuardPathOf("apps/api/src/orders/workflows")).toBe(
      "apps/api/src/apps/user.guard.ts",
    );
    expect(workflowsModulePathOf("apps/api/src/orders")).toBe(
      "apps/api/src/workflows/workflows.module.ts",
    );
  });
});

describe("namesMissingFromEngine", () => {
  const before = 'import { Step } from "@repo/workflow";\n';
  const after = 'import { lock, Step, type Foo as Bar, transaction } from "@repo/workflow";\n';
  const old = 'export { emit, sleep, Step, waitFor } from "./steps";';

  it("names what an edit starts importing that an older engine does not export", () => {
    expect(namesMissingFromEngine(before, after, old)).toEqual(["lock", "Foo", "transaction"]);
  });

  it("names nothing when the engine exports them, or the edit imports nothing new", () => {
    expect(namesMissingFromEngine(before, after, "export { lock, transaction, Foo };")).toEqual([]);
    expect(namesMissingFromEngine(after, after, old)).toEqual([]);
  });
});
