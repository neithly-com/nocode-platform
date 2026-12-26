// « Nouveau workflow » from the explorer (V3-nouvel-element): its file in the folder last gone to,
// its class in the providers of the nearest module, its route in that module's controller, all
// saved as drafts together; then it opens, marked added in the tree.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, optionsOf, pick, renderApp } from "#src/testing";

/** « Nouveau workflow », from the menu of the + of the explorer (#496). */
async function newWorkflow(screen: Awaited<ReturnType<typeof renderApp>>) {
  await screen.getByRole("button", { name: "Créer un élément" }).click();
  await screen.getByRole("menuitem", { name: "Nouveau workflow" }).click();
}

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = { from: 0, to: 10, line: 1, endLine: 1 };
const SOON = { timeout: 5000 };

const MODULE = "apps/api/src/orders/orders.module.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
const ORDER_PAID = "apps/api/src/orders/events/order-paid.event.ts";
const APP_MODULE = "apps/api/src/app.module.ts";
const ENGINE_MODULE = "apps/api/src/workflows/workflows.module.ts";

const files: Record<string, string> = {
  // A project with its database and its engine (ADR 0025): no dialog adds them.
  "packages/db/package.json": "{}",
  "packages/workflow/package.json": "{}",
  [MODULE]: `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { OrdersController } from "#src/orders/orders.controller";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  controllers: [OrdersController],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`,
  [CONTROLLER]: `import { Body, Controller, Inject, Post } from "@nestjs/common";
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
`,
  [CHECKOUT]: `@Workflow({ slug: "checkout", trigger: { type: "http" }, route: { method: "POST", path: "/checkout" } })
export class CheckoutWorkflow {
  async run() {}
}
`,
  [ORDER_PAID]: `export const orderPaidEvent = defineEvent("order.paid", z.object({ order_id: z.uuid(), amount: z.int() }));\n`,
  // As the generator writes it: its global pipe is an object among its providers.
  [APP_MODULE]: `import { Module, StandardSchemaValidationPipe } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";

import { OrdersModule } from "#src/orders/orders.module";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule, OrdersModule],
  providers: [{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() }],
})
export class AppModule {}
`,
  [ENGINE_MODULE]: `import { Global, Module } from "@nestjs/common";

@Module({})
class WorkflowEventsModule {}

@Global()
@Module({ providers: [] })
export class WorkflowsModule {}
`,
};

const folder = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "folder" as const,
  size: null,
});
const file = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size: files[path]?.length ?? 0,
});
const trees: Record<string, ReturnType<typeof folder | typeof file>[]> = {
  "": [folder("apps")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [
    folder("apps/api/src/admin"),
    folder("apps/api/src/health"),
    folder("apps/api/src/orders"),
    folder("apps/api/src/workflows"),
    file(APP_MODULE),
  ],
  "apps/api/src/workflows": [file(ENGINE_MODULE)],
  "apps/api/src/orders": [
    folder("apps/api/src/orders/events"),
    folder("apps/api/src/orders/workflows"),
    file(CONTROLLER),
    file(MODULE),
  ],
  "apps/api/src/orders/events": [file(ORDER_PAID)],
  "apps/api/src/orders/workflows": [file(CHECKOUT)],
};

const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  truncated: false,
  problems: [],
  elements: [
    {
      kind: "workflow",
      path: CHECKOUT,
      at,
      slug: "checkout",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/checkout" },
      emits: [],
      waits: [],
    },
    {
      kind: "workflow",
      path: "apps/api/src/orders/workflows/add-line.workflow.ts",
      at,
      slug: "add-line",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/orders/:id/lines" },
      emits: [],
      waits: [],
    },
    {
      kind: "event",
      path: ORDER_PAID,
      at,
      declaredAs: "orderPaidEvent",
      name: "order.paid",
      fields: ["order_id", "amount"],
    },
    // An event of another application: a workflow of this one cannot start on it.
    {
      kind: "event",
      path: "apps/shipping/src/shipment-sent.event.ts",
      at,
      declaredAs: "shipmentSentEvent",
      name: "shipment.sent",
      fields: [],
    },
  ],
};

interface Saved {
  content: string | null;
  base: string;
  baseSha: string | null;
}
/** The drafts of the branch, as the API keeps them. */
const drafts = new Map<string, Saved>();
/** The bodies of the drafts saved together. */
const batches: { path: string; content: string; base: string; baseSha: string | null }[][] = [];
/** The batch is refused as the API refuses a file that is there already. */
let fileExists = false;

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  encoding: "utf-8",
  ...draft,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts].map(([path, draft]) => ({
        path,
        kind: draft.content === null ? "deleted" : draft.baseSha === null ? "added" : "modified",
        base: draft.base,
        baseSha: draft.baseSha,
        encoding: "utf-8",
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const draft = drafts.get(path);
    return draft === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, draft));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as Saved & { path: string };
    drafts.set(body.path, body);
    return HttpResponse.json(draftBody(body.path, body));
  }),
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: (typeof batches)[number] };
    batches.push(body.drafts);
    if (fileExists) {
      return HttpResponse.json(
        { statusCode: 409, problem: "file_exists", message: "It is on main already" },
        { status: 409 },
      );
    }
    for (const draft of body.drafts) drafts.set(draft.path, draft);
    return HttpResponse.json({
      drafts: body.drafts.map((draft) => draftBody(draft.path, draft)),
    });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { content: string };
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(index)),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: trees[path] ?? [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json({
          branch: "main",
          path,
          sha: SHA,
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

beforeEach(() => {
  drafts.clear();
  batches.length = 0;
  fileExists = false;
});

const editor = "/projects/boutique/editor";

describe("a new workflow", () => {
  /** The window opened from the root of the repository, with these folders in it. */
  async function fromRoot(
    answer: (path: string) => ReturnType<typeof folder | typeof file>[] | number,
  ) {
    worker.use(
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        const entries = answer(path);
        return typeof entries === "number"
          ? HttpResponse.json({ statusCode: entries, problem: "not_found" }, { status: entries })
          : HttpResponse.json({ branch: "main", path, entries });
      }),
    );
    const screen = await renderApp(editor);
    await newWorkflow(screen);
    return screen.getByRole("dialog", { name: "Nouveau workflow" });
  }

  it("offers, from the root, the applications with a module, and takes none of several", async () => {
    const more: typeof trees = {
      apps: [folder("apps/api"), folder("apps/billing"), folder("apps/web")],
      "apps/billing/src": [file("apps/billing/src/app.module.ts")],
      "apps/web/src": [file("apps/web/src/main.tsx")],
    };
    const dialog = await fromRoot((path) => more[path] ?? trees[path] ?? []);
    const field = dialog.getByRole("combobox", { name: "Dossier" });
    await expect.element(field, SOON).toBeEnabled();
    await expect.element(field).toHaveValue("");
    await expect.element(field).toBeRequired();
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();

    await field.click();
    const options = () =>
      [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
    await expect.poll(options).toEqual(["apps/api/src/", "apps/billing/src/"]);
    await userEvent.click(document.querySelector('[role="option"]')!);

    await expect.element(field).toHaveValue("apps/api/src/");
  });

  it("says, from the root, that an application is to be added when there is none", async () => {
    const dialog = await fromRoot((path) => (path.startsWith("apps") ? 404 : (trees[path] ?? [])));

    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Le moteur de workflows a besoin d'une API : ajoutez-en une d'abord.");
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();
  });

  it("offers the application a first commit has not written yet, whose files are drafts, and reads its folders once", async () => {
    // As a new application leaves the branch: nothing of it on it, its files drafts (L3, test 01).
    drafts.set("apps/api/src/app.module.ts", {
      content: files[APP_MODULE]!,
      base: HEAD,
      baseSha: null,
    });
    const asked: string[] = [];
    const dialog = await fromRoot((path) => {
      asked.push(path);
      return path.startsWith("apps") ? 404 : (trees[path] ?? []);
    });
    const field = dialog.getByRole("combobox", { name: "Dossier" });

    // Taken, being the only one: not left grey while the same folders are read again and again.
    await expect.element(field, SOON).toBeEnabled();
    await expect.element(field).toHaveValue("apps/api/src/");
    await new Promise((done) => setTimeout(done, 1500));
    expect(asked.filter((path) => path === "apps/api/src").length).toBeLessThanOrEqual(3);
  });

  it("makes the API of a project with no application in the same gesture, its route behind the key", async () => {
    // A minimal project (ADR 0025): neither database nor engine yet.
    for (const path of ["packages/db/package.json", "packages/workflow/package.json"]) {
      delete files[path];
      onTestFinished(() => {
        files[path] = "{}";
      });
    }
    const asked: unknown[] = [];
    const save = (path: string, content: string) =>
      drafts.set(path, { content, base: HEAD, baseSha: null });
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...project, applications: [] }] }),
      http.post("*/projects/:projectId/applications", async ({ request }) => {
        asked.push(await request.json());
        save(
          APP_MODULE,
          files[APP_MODULE]!.replaceAll(/.*Orders.*\n/g, "").replace(", OrdersModule", ""),
        );
        save("apps/api/src/apps/api-key.guard.ts", "export const ForKey = () => null;\n");
        return HttpResponse.json(
          { application: project.applications[0], files: [APP_MODULE] },
          { status: 201 },
        );
      }),
      http.post("*/projects/:projectId/repository/pieces", async ({ request }) => {
        asked.push(await request.json());
        return HttpResponse.json({ files: [] });
      }),
    );
    const dialog = await fromRoot((path) => (path === "" ? [] : 404));

    await expect
      .element(dialog.getByRole("textbox", { name: "Nom de l'API" }), SOON)
      .toHaveValue("API");
    await expect
      .element(dialog.getByRole("note"))
      .toMatchTextContent(/une API, la base de données et le moteur/);
    await dialog.getByRole("textbox", { name: "Nom", exact: true }).fill("Ping");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.poll(() => batches.length, SOON).toBe(1);
    expect(asked).toEqual([
      { name: "API", slug: "api", type: "api", kind: "nestjs", port: 3000, branch: "main" },
      { branch: "main", piece: "engine" },
    ]);
    const written = new Map(batches[0]!.map((draft) => [draft.path, draft.content]));
    expect([...written.keys()].toSorted()).toContain("apps/api/src/ping.workflow.ts");
    expect([...written.values()].join()).toContain("ForKey");
  });

  it("keeps the route behind the key when tried again after the pieces could not be added", async () => {
    // A minimal project (ADR 0025): neither database nor engine yet.
    for (const path of ["packages/db/package.json", "packages/workflow/package.json"]) {
      delete files[path];
      onTestFinished(() => {
        files[path] = "{}";
      });
    }
    const asked: unknown[] = [];
    const save = (path: string, content: string) =>
      drafts.set(path, { content, base: HEAD, baseSha: null });
    worker.use(
      // The API is in the project once made, as the list read again says.
      getListProjectsMockHandler(() => ({
        projects: [asked.length === 0 ? { ...project, applications: [] } : project],
      })),
      http.post("*/projects/:projectId/applications", async ({ request }) => {
        asked.push(await request.json());
        save(
          APP_MODULE,
          files[APP_MODULE]!.replaceAll(/.*Orders.*\n/g, "").replace(", OrdersModule", ""),
        );
        save("apps/api/src/apps/api-key.guard.ts", "export const ForKey = () => null;\n");
        return HttpResponse.json(
          { application: project.applications[0], files: [APP_MODULE] },
          { status: 201 },
        );
      }),
      http.post("*/projects/:projectId/repository/pieces", async ({ request }) => {
        asked.push(await request.json());
        if (asked.length === 2) return HttpResponse.json({ message: "busy" }, { status: 500 });
        return HttpResponse.json({ files: [] });
      }),
    );
    // Once the API is made, the branch has it.
    const dialog = await fromRoot((path) =>
      asked.length === 0 ? (path === "" ? [] : 404) : (trees[path] ?? []),
    );

    await expect
      .element(dialog.getByRole("textbox", { name: "Nom de l'API" }), SOON)
      .toHaveValue("API");
    await expect
      .element(dialog.getByRole("note"))
      .toMatchTextContent(/une API, la base de données et le moteur/);
    await dialog.getByRole("textbox", { name: "Nom", exact: true }).fill("Ping");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect.element(dialog.getByRole("alert"), SOON).toBeVisible();
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.poll(() => batches.length, SOON).toBe(1);
    expect(batches[0]!.map((draft) => draft.content).join()).toContain("@ForKey()");
  });

  it("says, from the root, that the applications could not be read", async () => {
    const dialog = await fromRoot((path) => (path.startsWith("apps") ? 503 : (trees[path] ?? [])));

    await expect.element(dialog.getByRole("alert"), SOON).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();
  });

  it("writes its file, its provider and its route as drafts, then opens it, added in the tree", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    // The folder of the file open; the module, two folders up, named after its folder.
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/orders/workflows/");

    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect
      .element(dialog.getByRole("textbox", { name: "Slug" }))
      .toHaveValue("prevenir-le-transporteur");
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    await expect
      .element(dialog.getByRole("textbox", { name: "Chemin" }))
      .toHaveValue("/prevenir-le-transporteur");
    await expect.element(dialog.getByRole("combobox", { name: "Méthode" })).toHaveValue("POST");

    await dialog.getByRole("button", { name: "Créer" }).click();

    // Its file opens, marked added among the files of its folder.
    const created = "apps/api/src/orders/workflows/prevenir-le-transporteur.workflow.ts";
    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "prevenir-le-transporteur.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("treeitem", { name: "prevenir-le-transporteur.workflow.ts, ajouté" }),
      )
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();

    // The three files in one request: the new one from the head, the others from their file.
    expect(batches).toHaveLength(1);
    const [batch] = batches;
    expect(batch!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      [created, HEAD, null],
      [MODULE, HEAD, SHA],
      [CONTROLLER, HEAD, SHA],
    ]);
    const [workflow, module, controller] = batch!.map((draft) => draft.content);
    expect(workflow).toContain('slug: "prevenir-le-transporteur",');
    expect(workflow).toContain('route: { method: "POST", path: "/prevenir-le-transporteur" },');
    expect(module).toContain(
      'import { PrevenirLeTransporteurWorkflow } from "#src/orders/workflows/prevenir-le-transporteur.workflow";',
    );
    expect(module).toContain("providers: [CheckoutWorkflow, PrevenirLeTransporteurWorkflow],");
    expect(controller).toContain('@Post("/prevenir-le-transporteur")');
    expect(controller).toContain(
      "return this.workflows.run(PrevenirLeTransporteurWorkflow, body);",
    );
  });

  it("has its route read its name and documentation in its decorator, where the project serves operationOf, and not elsewhere", async () => {
    const DECORATOR = "apps/api/src/workflows/workflow.decorator.ts";
    const create = async () => {
      const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
      await newWorkflow(screen);
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
      await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect.element(dialog, SOON).not.toBeInTheDocument();
      await screen.unmount();
      return batches.at(-1)!.find((draft) => draft.path === CONTROLLER)!.content;
    };

    files[DECORATOR] = "export function operationOf(workflow: Type<WorkflowRun>) {}\n";
    try {
      const controller = await create();
      expect(controller).toContain(
        '@ApiOperation(operationOf(PrevenirLeTransporteurWorkflow))\n  @Post("/prevenir-le-transporteur")',
      );
      expect(controller).toContain(
        'import { operationOf } from "#src/workflows/workflow.decorator";',
      );
    } finally {
      delete files[DECORATOR];
    }

    // A project made before operationOf: no import of what it does not serve.
    drafts.clear();
    expect(await create()).not.toContain("ApiOperation");
  });

  it("asks who may call the route where the project serves ForKey, protected by the key unless public is chosen", async () => {
    const GUARD = "apps/api/src/apps/api-key.guard.ts";
    const create = async (access?: string) => {
      const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
      await newWorkflow(screen);
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
      await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
      if (files[GUARD] === undefined) {
        await expect
          .element(dialog.getByRole("combobox", { name: "Accès" }))
          .not.toBeInTheDocument();
      } else {
        const select = dialog.getByRole("combobox", { name: "Accès" });
        await expect.element(select, SOON).toHaveValue("key");
        if (access !== undefined) await select.selectOptions(access);
      }
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect.element(dialog, SOON).not.toBeInTheDocument();
      await screen.unmount();
      return batches.at(-1)!.find((draft) => draft.path === CONTROLLER)!.content;
    };

    files[GUARD] = "export const ForKey = () => applyDecorators();\n";
    try {
      const protectedRoute = await create();
      expect(protectedRoute).toContain('@Post("/prevenir-le-transporteur")\n  @ForKey()');
      expect(protectedRoute).toContain('import { ForKey } from "#src/apps/api-key.guard";');
      drafts.clear();
      expect(await create("public")).not.toContain("ForKey");
    } finally {
      delete files[GUARD];
    }

    // A project made before the key: nothing to ask, nothing written.
    drafts.clear();
    expect(await create()).not.toContain("ForKey");
  });

  // A route of a resource (`/chantiers/:id/terminer`) was refused on Créer: its parameter had to be
  // written by hand in the workflow and its controller (test of 2026-12-13, J34).
  it("takes a parameter of its path as a field of its input, which its route reads in the path (J34)", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Expédier");
    const path = dialog.getByRole("textbox", { name: "Chemin" });
    await path.fill("/orders/:orderId/lines/:line");
    await path.fill("/orders/:id/ship");
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "expedier.workflow.ts" }), SOON)
      .toBeVisible();
    const [workflow, , controller] = batches[0]!.map((draft) => draft.content);
    expect(workflow).toContain("export const expedierInput = z.object({ id: z.uuid() });");
    expect(workflow).toContain('route: { method: "POST", path: "/orders/:id/ship" },');
    expect(controller).toContain(
      "@Param({ schema: z.object(expedierInput.shape).pick({ id: true }) })",
    );
    expect(controller).toContain(
      "@Body({ schema: z.object(expedierInput.shape).omit({ id: true }) })",
    );
    expect(controller).toContain(
      "return this.workflows.run(ExpedierWorkflow, { ...body, ...params });",
    );
  });

  // An action (« terminer ») answered 201 Created, Nest's own for a POST, with no way to change it
  // in the form (test of 2026-12-13, J41).
  it("chooses the code its route answers, Nest's own until another is chosen (J41)", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Terminer");
    const answer = dialog.getByRole("combobox", { name: "Réponse" });
    await expect.element(answer).toHaveValue("201");
    const method = dialog.getByRole("combobox", { name: "Méthode" });
    await method.selectOptions("GET");
    await expect.element(answer).toHaveValue("200");
    await method.selectOptions("POST");
    await answer.selectOptions("204");
    await answer.selectOptions("200");
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/chantiers/:id/terminer");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "terminer.workflow.ts" }), SOON)
      .toBeVisible();
    const [, , controller] = batches[0]!.map((draft) => draft.content);
    expect(controller).toContain('@Post("/chantiers/:id/terminer")\n  @HttpCode(200)\n');
  });

  // From the home of the editor, it went in apps/api/src/ with no way to change it: the workflow
  // and its route out of the module of the folder meant (test of 2026-12-13, J27).
  it("goes in a folder of its application chosen in its window, provided by its module (J27)", async () => {
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    const place = dialog.getByRole("combobox", { name: "Dossier" });
    await expect.element(place).toHaveValue("apps/api/src/");
    // The source of the application and the folders right under it, those of the application:
    // not admin nor health, the code the tool provides (test of 2026-12-15, K34).
    expect(await optionsOf(place)).toEqual([
      "apps/api/src/",
      "apps/api/src/orders/",
      "apps/api/src/workflows/",
    ]);

    await pick(place, "apps/api/src/orders/");
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/orders/");
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "prevenir-le-transporteur.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map(({ path }) => path)).toEqual([
      "apps/api/src/orders/prevenir-le-transporteur.workflow.ts",
      MODULE,
      CONTROLLER,
    ]);
    expect(batches[0]![1]!.content).toContain(
      "providers: [CheckoutWorkflow, PrevenirLeTransporteurWorkflow],",
    );
  });

  it("in the folder of the engine, is provided by the module of the application, never the engine's", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "workflows"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/workflows/");
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Créer une commande");

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    const [batch] = batches;
    expect(batch!.map(({ path }) => path)).toEqual([
      "apps/api/src/workflows/creer-une-commande.workflow.ts",
      APP_MODULE,
      "apps/api/src/app.controller.ts",
    ]);
    // The pipe kept, the workflow after it; the engine's module untouched.
    expect(batch![1]!.content).toContain(
      "providers: [{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() }, CreerUneCommandeWorkflow],",
    );
  });

  it("starts on an event of its application, in the folder chosen in the tree", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    // `apps` is open from the start.
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    // The button of the explorer: the home of the editor has its own.
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/orders/");

    await dialog.getByRole("textbox", { name: "Nom" }).fill("Envoyer le reçu");
    await dialog.getByRole("button", { name: "Événement" }).click();
    const event = dialog.getByRole("combobox", { name: "Événement" });
    // Only those of its application.
    await expect.poll(() => optionsOf(event), SOON).toEqual(["order.paid"]);

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "envoyer-le-recu.workflow.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]!.map((draft) => draft.path)).toEqual([
      "apps/api/src/orders/envoyer-le-recu.workflow.ts",
      MODULE,
    ]);
    const workflow = batches[0]![0]!.content;
    expect(workflow).toContain(
      'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
    );
    expect(workflow).toContain('trigger: { type: "event", event: orderPaidEvent.name },');
  });

  describe("started on a schedule (ADR 0077)", () => {
    const REGISTRY = "packages/workflow/src/registry.ts";

    /** The window on « Planifié », its name typed; the engine of the project as `registry` says. */
    async function scheduled(registry: string) {
      files[REGISTRY] = registry;
      onTestFinished(() => {
        delete files[REGISTRY];
      });
      const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
      await newWorkflow(screen);
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Statistiques du jour");
      await dialog.getByRole("button", { name: "Planifié" }).click();
      await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
      return { screen, dialog };
    }
    const RECENT = '| { type: "cron"; schedule?: string; timezone?: string }';

    it("says what the schedule does, and writes it with no route", async () => {
      const { screen, dialog } = await scheduled(RECENT);
      await pick(dialog.getByRole("combobox", { name: "Fuseau horaire" }), "Europe/Paris");
      const note = dialog.getByRole("note");
      await expect.element(note).toMatchTextContent(/Chaque jour à 06:00, heure de Paris\./);
      await expect.element(note).toMatchTextContent(/0 6 \* \* \*/);
      await expect.element(note).toMatchTextContent(/Prochains départs : .*06:00 · .*06:00/);
      await expect.element(dialog.getByRole("textbox", { name: "Chemin" })).not.toBeInTheDocument();

      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect
        .element(
          screen.getByRole("heading", { level: 1, name: "statistiques-du-jour.workflow.ts" }),
          SOON,
        )
        .toBeVisible();
      expect(batches[0]!.map((draft) => draft.path)).toEqual([
        "apps/api/src/orders/workflows/statistiques-du-jour.workflow.ts",
        MODULE,
      ]);
      expect(batches[0]![0]!.content).toContain(
        'trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },',
      );
    });

    it("keeps the chosen schedule to write by hand, and creates nothing while it cannot be read", async () => {
      const { dialog } = await scheduled(RECENT);
      await pick(dialog.getByRole("combobox", { name: "Fréquence" }), "Chaque semaine");
      await pick(dialog.getByRole("combobox", { name: "Jour" }), "vendredi");
      await pick(dialog.getByRole("combobox", { name: "Fréquence" }), "Personnalisée (cron)");
      const expression = dialog.getByRole("textbox", { name: "Expression" });
      await expect.element(expression).toHaveValue("0 6 * * 5");

      await expression.fill("every friday");
      await expect.element(dialog.getByRole("note")).not.toBeInTheDocument();
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect
        .element(dialog.getByRole("alert"))
        .toMatchTextContent(/Illisible, ou ne tombe jamais/);
      expect(batches).toHaveLength(0);
    });

    it("creates nothing where the engine does not start workflows on a schedule", async () => {
      const { dialog } = await scheduled('| { type: "http" | "cron" };');
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect
        .element(dialog.getByRole("alert"), SOON)
        .toMatchTextContent(/Mettez à jour le code de l'outil/);
      expect(batches).toHaveLength(0);
    });
  });

  // « Nouvel événement », then « Nouveau workflow », nothing committed: its application had no
  // event, while the add menu of the steps knew it (test of 2026-12-13).
  it("starts on an event still in draft", async () => {
    drafts.set("apps/api/src/orders/events/order-created.event.ts", {
      content: [
        'import { defineEvent } from "@repo/workflow";',
        'import { z } from "zod";',
        "",
        'export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));',
        "",
      ].join("\n"),
      base: HEAD,
      baseSha: null,
    });
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Préparer la commande");
    await dialog.getByRole("button", { name: "Événement" }).click();
    const event = dialog.getByRole("combobox", { name: "Événement" });
    await expect.poll(() => optionsOf(event), SOON).toContain("order.created");
    await pick(event, "order.created");

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "preparer-la-commande.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    expect(batches[0]![0]!.content).toContain(
      'import { orderCreatedEvent } from "#src/orders/events/order-created.event";',
    );
  });

  // The extension was just added: its files are drafts, and so is the list of the application.
  it("starts on an event of an extension, by the constant the application has for it (ADR 0097)", async () => {
    const added = (path: string, content: string) =>
      drafts.set(path, { content, base: HEAD, baseSha: null });
    added(
      "packages/acme--stripe/src/payment-received.event.ts",
      [
        'import { event } from "@repo/extension-sdk";',
        'import { z } from "zod";',
        "",
        'export default event("Payment received", { orderId: z.string() });',
        "",
      ].join("\n"),
    );
    added(
      "apps/api/src/extensions.ts",
      [
        'import { engineEvent } from "@repo/extension-sdk/workflow";',
        'import acmeStripe0 from "@repo/acme--stripe/src/payment-received.event";',
        "",
        'export const stripePaymentReceivedEvent = engineEvent("acme--stripe.payment-received", acmeStripe0);',
        "",
      ].join("\n"),
    );
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Remercier le client");
    await dialog.getByRole("button", { name: "Événement" }).click();
    const event = dialog.getByRole("combobox", { name: "Événement" });
    await expect.poll(() => optionsOf(event), SOON).toContain("acme--stripe.payment-received");
    await pick(event, "acme--stripe.payment-received");

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "remercier-le-client.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    const workflow = batches[0]![0]!.content;
    expect(workflow).toContain('import { stripePaymentReceivedEvent } from "#src/extensions";');
    expect(workflow).toContain(
      'trigger: { type: "event", event: stripePaymentReceivedEvent.name },',
    );
  });

  it("creates nothing while a save of its module waits to be tried again: it would write over the new list once it lands", async () => {
    let down = true;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () =>
        down
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Down" },
              { status: 503 },
            )
          : undefined,
      ),
    );
    const screen = await renderApp(`${editor}?path=${MODULE}`);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent)
      .toContain("OrdersModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// gardé");
    await expect.element(screen.getByText("Non enregistré", { exact: true }), SOON).toBeVisible();

    const create = async () => {
      await newWorkflow(screen);
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Payer");
      await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
      await dialog.getByRole("button", { name: "Créer" }).click();
      return dialog;
    };
    const dialog = await create();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(`Le brouillon de ${MODULE} n'est pas enregistré : rien n'est créé avant.`);
    expect(batches).toEqual([]);
    await dialog.getByRole("button", { name: "Annuler" }).click();

    // The tool answers again: the module's save lands, then the workflow goes in its list.
    down = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(screen.getByText("Brouillon enregistré"), SOON).toBeVisible();
    await create();
    await expect.poll(() => batches.length, SOON).toBe(1);
    const module = batches[0]!.find((draft) => draft.path === MODULE)!.content;
    expect(module).toContain("// gardé");
    expect(module).toContain("providers: [CheckoutWorkflow, PayerWorkflow],");
  });

  it("says what stops it, and creates nothing", async () => {
    // At the root, in no application: the only one there is is offered, and nothing is wrong yet.
    const root = await renderApp(editor);
    await newWorkflow(root);
    const outside = root.getByRole("dialog", { name: "Nouveau workflow" });
    await expect
      .element(outside.getByRole("combobox", { name: "Dossier" }), SOON)
      .toHaveValue("apps/api/src/");
    await expect.element(outside.getByRole("alert")).not.toBeInTheDocument();
    await outside.getByRole("button", { name: "Annuler" }).click();
    await root.unmount();

    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    const name = dialog.getByRole("textbox", { name: "Nom" });
    const create = dialog.getByRole("button", { name: "Créer" });

    // A slug taken, said once under its field: nothing to create.
    await name.fill("Checkout");
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Déjà le slug de checkout.workflow.ts");
    await expect.element(create).toBeDisabled();

    // A route taken in its application.
    await name.fill("Payer");
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/checkout");
    await create.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("POST /checkout est déjà la route de checkout.");
    // The same for the server, which does not read the names of the parameters (K12).
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/orders/:orderId/lines");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "POST /orders/:orderId/lines est déjà la route de add-line, /orders/:id/lines : pour le serveur, c'est le même chemin, quel que soit le nom de ses paramètres.",
      );
    expect(batches).toEqual([]);

    // A file the branch got meanwhile: the API refuses them all, the window stays.
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/payer");
    fileExists = true;
    await create.click();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(
        "Rien n'est créé : Ce fichier existe déjà sur la branche, ou en brouillon.",
      );
    expect(batches).toHaveLength(1);
    expect(drafts.size).toBe(0);
    await expect.element(dialog).toBeVisible();
  });
});

// Who may call the route of a workflow, from its settings (ADR 0041): `@ForKey()` on the method of
// the controller that runs it, which a creation writes and this changes.
describe("the access of the route of a workflow", () => {
  const GUARD = "apps/api/src/apps/api-key.guard.ts";
  const known = {
    ...index,
    elements: index.elements.map((element) =>
      element.kind === "workflow" && element.slug === "checkout"
        ? { ...element, declaredAs: "CheckoutWorkflow" }
        : element,
    ),
  };

  const open = async (guard: boolean) => {
    if (guard) files[GUARD] = "export const ForKey = () => applyDecorators();\n";
    worker.use(http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(known)));
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    return screen;
  };

  it("protects a public route with the key, and makes it public again, in its controller", async () => {
    const screen = await open(true);
    try {
      const access = screen.getByRole("combobox", { name: "Accès" });
      await expect.element(access, SOON).toHaveValue("public");
      // A public route has no key to look for.
      expect(screen.getByRole("button", { name: "Où est la clé" }).query()).toBeNull();

      await access.selectOptions("key");

      await expect
        .poll(() => batches.at(-1)?.find((d) => d.path === CONTROLLER), SOON)
        .toBeTruthy();
      const protectedText = batches.at(-1)!.find((d) => d.path === CONTROLLER)!.content;
      expect(protectedText).toContain('@Post("/checkout")\n  @ForKey()');
      expect(protectedText).toContain('import { ForKey } from "#src/apps/api-key.guard";');
      await expect.element(access, SOON).toHaveValue("key");
      await expect
        .element(screen.getByRole("button", { name: "Où est la clé" }))
        .toHaveAccessibleDescription(/variable API_KEY/);

      await access.selectOptions("public");

      await expect
        .poll(() => batches.at(-1)!.find((d) => d.path === CONTROLLER)?.content, SOON)
        .not.toContain("ForKey");
    } finally {
      delete files[GUARD];
    }
  });

  it("changes the path of the route, in its controller and in the workflow", async () => {
    const before = [files[CHECKOUT]!, files[CONTROLLER]!] as const;
    onTestFinished(() => {
      [files[CHECKOUT], files[CONTROLLER]] = before;
    });
    files[CHECKOUT] = `export const checkoutInput = z.object({});

@Workflow({
  slug: "checkout",
  trigger: { type: "http" },
  route: { method: "POST", path: "/checkout" },
  input: checkoutInput,
})
export class CheckoutWorkflow {
  async run() {}
}
`;
    files[CONTROLLER] = `@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/checkout")
  async checkout(@Body({ schema: checkoutInput }) body: z.output<typeof checkoutInput>) {
    return this.workflows.run(CheckoutWorkflow, body);
  }
}
`;
    const saved: { path: string; content: string }[] = [];
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
        saved.push((await request.clone().json()) as (typeof saved)[number]);
      }),
    );
    const screen = await open(false);
    const path = screen.getByRole("textbox", { name: "Chemin" });
    await expect.element(path, SOON).toHaveValue("/checkout");
    await expect.element(screen.getByRole("combobox", { name: "Méthode" })).toHaveValue("POST");

    await path.fill("/basket/checkout");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => batches.flat().find((d) => d.path === CONTROLLER)?.content, SOON)
      .toContain('@Post("/basket/checkout")');
    await expect
      .poll(() => saved.findLast((d) => d.path === CHECKOUT)?.content, SOON)
      .toContain('route: { method: "POST", path: "/basket/checkout" }');
  });

  it("offers nothing in a project that has no key", async () => {
    const screen = await open(false);

    await expect.element(screen.getByRole("group", { name: "Route", exact: true })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Accès" }).elements()).toHaveLength(0);
  });
});

// A route that asks for a signed-in user (ADR 0069): the workflow says it takes its caller, the
// controller gives it, and the first one brings the table of the users, as drafts.
describe("a route for a signed-in user", () => {
  const GUARD = "apps/api/src/apps/api-key.guard.ts";
  const USER_GUARD = "apps/api/src/apps/user.guard.ts";
  const ROLES = "packages/db/src/roles.ts";
  const rolesFile = (list: string) =>
    `export const ROLES = ${list} as const satisfies readonly string[];\n`;
  const known = {
    ...index,
    elements: index.elements.map((element) =>
      element.kind === "workflow" && element.slug === "checkout"
        ? { ...element, declaredAs: "CheckoutWorkflow" }
        : element,
    ),
  };
  const withContract = `import { Injectable } from "@nestjs/common";
import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

export const checkoutInput = z.object({ total: z.int() });
export type CheckoutInput = z.output<typeof checkoutInput>;

@Injectable()
@Workflow({ slug: "checkout", trigger: { type: "http" }, route: { method: "POST", path: "/checkout" } })
export class CheckoutWorkflow implements WorkflowRun<CheckoutInput> {
  async run() {}
}
`;
  /** The pieces asked of the API, which writes the guard of the users as it answers. */
  const pieces: unknown[] = [];
  let providers: { kind: string; name: string }[] = [];
  let changedByHand = false;

  beforeEach(() => {
    pieces.length = 0;
    providers = [];
    changedByHand = false;
    const before = { ...files };
    files[GUARD] = "export const ForKey = () => applyDecorators();\n";
    files[CHECKOUT] = withContract;
    files[ENGINE_MODULE] += "type CallerOf<W> = [caller?: unknown];\n";
    onTestFinished(() => {
      for (const path of Object.keys(files)) delete files[path];
      Object.assign(files, before);
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(known)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "basic-auth",
              id: "neithly-com/basic-auth",
              version: "1.0.0",
              apps: ["api"],
              settings: {},
              tables: [],
              routes: [],
              providers,
              overrides: {},
            },
          ],
        }),
      ),
      // A file back to what the branch has is no longer a draft.
      http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
        drafts.delete(new URL(request.url).searchParams.get("path")!);
        return new HttpResponse(null, { status: 204 });
      }),
      http.post("*/projects/:projectId/repository/pieces", async ({ request }) => {
        const asked = (await request.json()) as { piece: string };
        pieces.push(asked);
        if (asked.piece === "engine") return HttpResponse.json({ files: [] }, { status: 201 });
        if (changedByHand) {
          return HttpResponse.json(
            { statusCode: 409, problem: "file_exists", said: "packages/db/src/schema.ts" },
            { status: 409 },
          );
        }
        drafts.set(USER_GUARD, {
          content: "export const ForUser = 1;\n",
          base: HEAD,
          baseSha: null,
        });
        drafts.set(ROLES, { content: rolesFile("[]"), base: HEAD, baseSha: null });
        return HttpResponse.json({ files: [USER_GUARD] }, { status: 201 });
      }),
    );
  });

  const settings = async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const access = screen.getByRole("combobox", { name: "Accès" });
    await expect.element(access, SOON).toHaveValue("public");
    await expect
      .element(access.getByRole("option", { name: "Utilisateur connecté" }))
      .toBeInTheDocument();
    return { screen, access };
  };
  const controllerDraft = () => drafts.get(CONTROLLER)?.content ?? "";

  it("brings the users once, gives the workflow its caller, and takes it back when left", async () => {
    const { access } = await settings();

    await access.selectOptions("user");

    await expect.element(access, SOON).toHaveValue("user");
    await expect.poll(controllerDraft, SOON).toContain("@ForUser()");
    expect(controllerDraft()).toContain("@Caller() currentUser: CurrentUser");
    expect(controllerDraft()).toContain("run(CheckoutWorkflow, body, currentUser)");
    await expect
      .poll(() => drafts.get(CHECKOUT)?.content, SOON)
      .toContain("implements WorkflowRun<CheckoutInput, unknown, CurrentUser>");
    expect(pieces).toEqual([{ branch: "main", piece: "users" }]);

    await access.selectOptions("key");
    await expect.poll(controllerDraft, SOON).toContain("@ForKey()");
    expect(controllerDraft()).not.toContain("urrentUser");
    await expect.poll(() => drafts.has(CHECKOUT), SOON).toBe(false);

    // Its files are there now: nothing more is asked.
    await access.selectOptions("user");
    await expect.poll(controllerDraft, SOON).toContain("@ForUser()");
    expect(pieces).toHaveLength(1);
  });

  it("says no extension signs people in, until one of the application does", async () => {
    const { screen, access } = await settings();
    const notice = screen.getByRole("note").filter({ hasText: "Aucune méthode de connexion" });
    expect(notice.elements()).toHaveLength(0);

    await access.selectOptions("user");
    await expect.element(notice, SOON).toBeVisible();
    await expect
      .element(notice.getByRole("link", { name: "Ajouter" }))
      .toHaveAttribute("href", expect.stringMatching(/^\/extensions\?.*q=auth/));
    await screen.unmount();

    providers = [{ kind: "auth", name: "basic" }];
    const again = await renderApp(`${editor}?path=${CHECKOUT}`);
    await again.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(again.getByRole("combobox", { name: "Accès" }), SOON).toHaveValue("user");
    expect(again.getByText("Aucune méthode de connexion").elements()).toHaveLength(0);
  });

  it("changes nothing when the users cannot be added", async () => {
    changedByHand = true;
    const { screen, access } = await settings();

    await access.selectOptions("user");

    await expect
      .element(screen.getByRole("alert").filter({ hasText: "les utilisateurs connectés" }), SOON)
      .toBeVisible();
    await expect.element(access).toHaveValue("public");
    expect(drafts.size).toBe(0);
  });

  it("keeps the user a workflow reads", async () => {
    files[CHECKOUT] = withContract
      .replace("WorkflowRun<CheckoutInput>", "WorkflowRun<CheckoutInput, unknown, CurrentUser>")
      .replace(
        "run() {}",
        "run(input: CheckoutInput, currentUser: CurrentUser) {\n    return currentUser.id;\n  }",
      );
    files[CONTROLLER] = files[CONTROLLER]!.replace(
      "  async checkout(",
      "  @ForUser()\n  async checkout(",
    )
      .replace(
        "typeof checkoutInput>)",
        "typeof checkoutInput>, @Caller() currentUser: CurrentUser)",
      )
      .replace("Workflow, body)", "Workflow, body, currentUser)");
    files[USER_GUARD] = "export const ForUser = 1;\n";
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const access = screen.getByRole("combobox", { name: "Accès" });
    await expect.element(access, SOON).toHaveValue("user");

    await access.selectOptions("public");

    await expect.element(screen.getByRole("alert").first(), SOON).toBeVisible();
    await expect.element(access).toHaveValue("user");
    expect(drafts.size).toBe(0);
  });

  it("creates a workflow that takes its caller", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    const access = dialog.getByRole("combobox", { name: "Accès" });
    await expect.element(access, SOON).toHaveValue("key");
    await expect
      .element(access.getByRole("option", { name: "Utilisateur connecté" }), SOON)
      .toBeInTheDocument();
    await access.selectOptions("user");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    expect(pieces).toEqual([{ branch: "main", piece: "users" }]);
    const batch = batches.at(-1)!;
    expect(batch.find((draft) => draft.path === CONTROLLER)!.content).toContain("@ForUser()");
    expect(
      batch.find((draft) => draft.path.endsWith("prevenir-le-transporteur.workflow.ts"))!.content,
    ).toMatch(/WorkflowRun<\w+, unknown, CurrentUser>/);
  });

  it("is offered to the first workflow of a project, which brings its engine", async () => {
    delete files["packages/workflow/package.json"];
    delete files[ENGINE_MODULE];
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    await dialog.getByRole("combobox", { name: "Accès" }).selectOptions("user");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    // The engine first: the guard of the users comes over it.
    expect(pieces).toEqual([
      { branch: "main", piece: "engine" },
      { branch: "main", piece: "users" },
    ]);
  });

  it("is not offered while the code of the tool gives a workflow no caller", async () => {
    files[ENGINE_MODULE] = files[ENGINE_MODULE]!.replace("CallerOf", "Other");
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const access = screen.getByRole("combobox", { name: "Accès" });
    await expect.element(access, SOON).toHaveValue("public");
    expect(access.getByRole("option").elements()).toHaveLength(2);
  });

  it("names the roles of a route, and makes one by typing it", async () => {
    const { screen, access } = await settings();
    expect(screen.getByRole("combobox", { name: "Rôles" }).elements()).toHaveLength(0);
    await access.selectOptions("user");
    const roles = screen.getByRole("combobox", { name: "Rôles" });
    await expect.element(roles, SOON).toHaveAttribute("placeholder", "Tous");

    await roles.fill(" Gérante ");
    await screen.getByRole("option", { name: "Créer le rôle « Gérante »" }).click();

    await expect.poll(controllerDraft, SOON).toContain('@ForUser({ roles: ["Gérante"] })');
    // In one save, so that the route never names a role the project does not have.
    expect(batches.at(-1)!.map((draft) => draft.path)).toEqual([CONTROLLER, ROLES]);
    expect(drafts.get(ROLES)!.content).toBe(rolesFile('["Gérante"]'));

    // The same one in other capitals is that one: nothing to make, and it is there already.
    await expect
      .element(screen.getByRole("button", { name: "Retirer Gérante" }), SOON)
      .toBeVisible();
    await expect.element(roles).toBeEnabled();
    await roles.fill("gérante");
    await expect.element(screen.getByRole("option", { name: "Gérante" })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: /^Créer/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await screen.getByRole("button", { name: "Retirer Gérante" }).click();
    await expect.poll(controllerDraft, SOON).toContain("@ForUser()");
    // Taken off the route, not off the project.
    expect(drafts.get(ROLES)!.content).toBe(rolesFile('["Gérante"]'));
  });

  it("offers the roles of the rules file of Permissions, and adds a typed one there under Admin", async () => {
    const RULES = "packages/neithly-com--permissions/data/permissions.json";
    files[USER_GUARD] = "export const ForUser = 1;\n";
    files[ROLES] = rolesFile('["Ancien"]');
    files[RULES] = JSON.stringify({
      version: 1,
      adminBypass: true,
      defaultRole: "r_user",
      tables: [],
      roles: [
        { id: "r_admin", name: "Admin", system: true },
        { id: "r_user", name: "User" },
        { id: "r_gerante", name: "Gérante", parent: "r_admin" },
      ],
      rules: {},
    });
    const { screen, access } = await settings();
    await access.selectOptions("user");
    const roles = screen.getByRole("combobox", { name: "Rôles" });
    await roles.click();
    // The roles of the file, not those of `ROLES`.
    await expect.element(screen.getByRole("option", { name: "Gérante" }), SOON).toBeVisible();
    expect(screen.getByRole("option", { name: "Ancien" }).elements()).toHaveLength(0);
    await roles.fill("Livreur");
    await screen.getByRole("option", { name: "Créer le rôle « Livreur »" }).click();

    await expect.poll(controllerDraft, SOON).toContain('@ForUser({ roles: ["Livreur"] })');
    const written = JSON.parse(drafts.get(RULES)?.content ?? "") as {
      roles: { id: string; name: string; parent?: string }[];
    };
    expect(written.roles.at(-1)).toEqual({ id: "r_livreur", name: "Livreur", parent: "r_admin" });
    // The old list is left alone.
    expect(drafts.get(ROLES)).toBeUndefined();
  });

  it("says when the roles of the project could not be read, and does not take them for none", async () => {
    files[USER_GUARD] = "export const ForUser = 1;\n";
    files[ROLES] = rolesFile('["Gérante"]');
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) =>
        new URL(request.url).searchParams.get("path") === ROLES
          ? new HttpResponse(null, { status: 500 })
          : undefined,
      ),
    );
    const { screen, access } = await settings();
    await access.selectOptions("user");
    await expect
      .element(screen.getByText("Les rôles du projet n'ont pas pu être lus."), SOON)
      .toBeVisible();
  });

  it("leaves the roles written in code to the Code view", async () => {
    files[CONTROLLER] = files[CONTROLLER]!.replace(
      "  async checkout(",
      "  @ForUser({ roles: MANAGERS })\n  async checkout(",
    );
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(screen.getByRole("combobox", { name: "Accès" }), SOON).toHaveValue("user");
    expect(screen.getByRole("combobox", { name: "Rôles" }).elements()).toHaveLength(0);
  });

  it("creates a workflow with its roles, those of the project offered", async () => {
    files[USER_GUARD] = "export const ForUser = 1;\n";
    files[ROLES] = rolesFile('["Gérante"]');
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await newWorkflow(screen);
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    const access = dialog.getByRole("combobox", { name: "Accès" });
    await expect
      .element(access.getByRole("option", { name: "Utilisateur connecté" }), SOON)
      .toBeInTheDocument();
    await access.selectOptions("user");
    const roles = dialog.getByRole("combobox", { name: "Rôles" });
    await roles.click();
    await screen.getByRole("option", { name: "Gérante" }).click();
    await roles.fill("Livreur");
    await screen.getByRole("option", { name: "Créer le rôle « Livreur »" }).click();
    await dialog.getByRole("button", { name: "Créer", exact: true }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    expect(drafts.get(CONTROLLER)!.content).toContain(
      '@ForUser({ roles: ["Gérante", "Livreur"] })',
    );
    expect(drafts.get(ROLES)!.content).toBe(rolesFile('["Gérante", "Livreur"]'));
    expect(pieces).toEqual([]);
  });
});

describe("the start of a workflow, changed in its settings (ADR 0077)", () => {
  const REGISTRY = "packages/workflow/src/registry.ts";
  const GUARD = "apps/api/src/apps/api-key.guard.ts";
  const WRITTEN = `import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

export const checkoutInput = z.object({ order_id: z.uuid() });
type Input = z.output<typeof checkoutInput>;

@Workflow({
  slug: "checkout",
  trigger: { type: "http" },
  input: checkoutInput,
  route: { method: "POST", path: "/checkout" },
})
export class CheckoutWorkflow implements WorkflowRun<Input> {
  async run() {}
}
`;

  async function settings() {
    const before = files[CHECKOUT]!;
    files[CHECKOUT] = WRITTEN;
    files[REGISTRY] = '| { type: "cron"; schedule?: string; timezone?: string }';
    onTestFinished(() => {
      files[CHECKOUT] = before;
      delete files[REGISTRY];
    });
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    return screen;
  }

  it("asks before a route is lost, then takes it off, empties the input and writes the schedule", async () => {
    const screen = await settings();
    const scheduled = screen.getByRole("button", { name: "Planifié" });
    await scheduled.click();
    const dialog = screen.getByRole("dialog", { name: /départ planifié/ });
    await expect.element(dialog).toMatchTextContent(/La route POST \/checkout sera retirée/);
    // Given up: nothing is written.
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(batches).toHaveLength(0);
    expect(drafts.size).toBe(0);

    await scheduled.click();
    await dialog.getByRole("button", { name: "Changer le départ" }).click();

    await expect
      .poll(() => drafts.get(CHECKOUT)?.content, SOON)
      .toContain('trigger: { type: "cron", schedule: "0 6 * * *", timezone:');
    expect(drafts.get(CHECKOUT)!.content).toContain("checkoutInput = z.object({});");
    expect(drafts.get(CHECKOUT)!.content).not.toContain("route:");
    expect(drafts.get(CONTROLLER)!.content).not.toContain("checkout");
    await expect.element(screen.getByText(/Sans entrée/), SOON).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Entrée" })).not.toBeInTheDocument();

    // Its time, written once its field is left.
    await screen.getByRole("textbox", { name: "Heure" }).fill("07:30");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => drafts.get(CHECKOUT)?.content, SOON)
      .toContain('schedule: "30 7 * * *"');

    // Back to a request: nothing is lost, so nothing is asked. Its route keeps the key of the API.
    files[GUARD] = "export const ForKey = () => SetMetadata(KEY, true);\n";
    onTestFinished(() => {
      delete files[GUARD];
    });
    await screen.getByRole("button", { name: "Requête HTTP" }).click();
    await expect
      .poll(() => drafts.get(CHECKOUT)?.content, SOON)
      .toContain('route: { method: "POST", path: "/checkout" }');
    expect(drafts.get(CONTROLLER)!.content).toContain('@Post("/checkout")');
    expect(drafts.get(CONTROLLER)!.content).toContain("@ForKey()");
  });

  it("says why the engine of the project cannot schedule, and writes nothing", async () => {
    const screen = await settings();
    files[REGISTRY] = '| { type: "cron" }';
    await screen.getByRole("button", { name: "Planifié" }).click();
    await screen.getByRole("button", { name: "Changer le départ" }).click();
    await expect.element(screen.getByText(/ne sait pas encore lancer/), SOON).toBeVisible();
    expect(drafts.size).toBe(0);
    expect(batches).toHaveLength(0);
  });
});

// « Nouvelle route » from the same menus (#2039): the window of a route in a controller, which it
// asks first; the route is written in the one chosen, as a draft.
describe("a new route from a folder", () => {
  it("writes the route in the controller of the folder, asked first", async () => {
    // A file of the orders folder open: the folder the window goes to.
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    // The module of the folder lists one controller: chosen at once.
    await expect
      .element(dialog.getByRole("combobox", { name: "Contrôleur" }), SOON)
      .toHaveValue("orders.controller.ts · apps/api/src/orders");
    await dialog.getByRole("button", { name: "Vide" }).click();
    await dialog.getByLabelText("Chemin").fill("ping");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .poll(() => batches.flat().find((draft) => draft.path === CONTROLLER), SOON)
      .toBeDefined();
    const written = batches.flat().find((draft) => draft.path === CONTROLLER)!;
    expect(written.content).toContain('@Get("ping")');
    // What was there stays.
    expect(written.content).toContain('@Post("/checkout")');
    expect(written.baseSha).toBe(SHA);
  });

  it("writes the route in the controller picked when the module lists two", async () => {
    const SECOND = "apps/api/src/orders/refunds.controller.ts";
    const before = files[MODULE]!;
    files[MODULE] = before
      .replace(
        "import { OrdersController }",
        'import { RefundsController } from "#src/orders/refunds.controller";\nimport { OrdersController }',
      )
      .replace(
        "controllers: [OrdersController]",
        "controllers: [OrdersController, RefundsController]",
      );
    files[SECOND] = `import { Controller, Get } from "@nestjs/common";

@Controller("refunds")
export class RefundsController {
  @Get()
  list() {
    return [];
  }
}
`;
    trees["apps/api/src/orders"]!.push(file(SECOND));
    onTestFinished(() => {
      files[MODULE] = before;
      delete files[SECOND];
      trees["apps/api/src/orders"] = trees["apps/api/src/orders"]!.filter(
        (entry) => entry.path !== SECOND,
      );
    });
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    const field = dialog.getByRole("combobox", { name: "Contrôleur" });
    await expect.element(field, SOON).toHaveValue("orders.controller.ts · apps/api/src/orders");
    await field.click();
    await screen.getByRole("option", { name: /refunds\.controller\.ts/ }).click();
    await dialog.getByRole("button", { name: "Vide" }).click();
    await dialog.getByLabelText("Chemin").fill("ping");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .poll(() => batches.flat().find((draft) => draft.path === SECOND), SOON)
      .toBeDefined();
    expect(batches.flat().find((draft) => draft.path === SECOND)!.content).toContain(
      '@Get("ping")',
    );
    expect(batches.flat().some((draft) => draft.path === CONTROLLER)).toBe(false);
  });

  it("makes a new controller, listed in its module, with the route in it", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    const field = dialog.getByRole("combobox", { name: "Contrôleur" });
    await expect.element(field, SOON).toHaveValue("orders.controller.ts · apps/api/src/orders");
    await field.click();
    await screen.getByRole("option", { name: "Nouveau contrôleur…" }).click();
    await dialog.getByLabelText("Nom du fichier").fill("refunds");
    await dialog.getByLabelText("Préfixe du chemin").fill("/refunds");
    await expect.element(dialog.getByLabelText("Dossier")).toHaveValue("apps/api/src/orders");
    await dialog.getByRole("button", { name: "Vide" }).click();
    await dialog.getByLabelText("Chemin").fill("ping");
    await dialog.getByRole("button", { name: "Créer" }).click();
    const NEW = "apps/api/src/orders/refunds.controller.ts";
    await expect.poll(() => batches.flat().find((draft) => draft.path === NEW), SOON).toBeDefined();
    const written = batches.flat().find((draft) => draft.path === NEW)!;
    expect(written.content).toContain('@Controller("refunds")');
    expect(written.content).toContain('@Get("ping")');
    const module = batches.flat().find((draft) => draft.path === MODULE)!;
    expect(module.content).toContain("controllers: [OrdersController, RefundsController]");
    // The other controller is left as it was.
    expect(batches.flat().some((draft) => draft.path === CONTROLLER)).toBe(false);
  });

  it("offers a new controller at once when the module lists none", async () => {
    const before = files[MODULE]!;
    files[MODULE] = before.replace("controllers: [OrdersController],\n", "");
    onTestFinished(() => {
      files[MODULE] = before;
    });
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    await expect.element(dialog.getByLabelText("Nom du fichier"), SOON).toBeVisible();
    await expect
      .element(dialog.getByRole("combobox", { name: "Contrôleur" }))
      .toHaveValue("Nouveau contrôleur…");
  });

  it("links a workflow that exists, in the same window, and keeps its other route", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Contrôleur" }), SOON)
      .toHaveValue("orders.controller.ts · apps/api/src/orders");
    await dialog.getByRole("button", { name: /Route avec workflow/ }).click();
    // Still the same window.
    await expect.element(screen.getByRole("dialog", { name: "Nouvelle route" })).toBeVisible();
    await dialog.getByRole("combobox", { name: "Workflow" }).click();
    await screen.getByRole("option", { name: /checkout/ }).click();
    await expect.element(dialog.getByText(/a déjà une route : POST \/checkout/)).toBeVisible();
    await dialog.getByLabelText("Chemin").fill("pay");
    await dialog.getByLabelText("Résumé").fill("Payer");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .poll(() => batches.flat().find((draft) => draft.path === CONTROLLER), SOON)
      .toBeDefined();
    const written = batches.flat().find((draft) => draft.path === CONTROLLER)!;
    expect(written.content).toContain('@Post("/checkout")');
    expect(written.content).toContain('@Post("/pay")');
    expect(written.content).toContain('@ApiOperation({ summary: "Payer" })');
    expect(written.content).toContain("this.workflows.run(CheckoutWorkflow, body)");
  });

  it("makes a new workflow from the same window, in the controller chosen", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    await screen.getByRole("button", { name: /Route avec workflow/ }).click();
    await screen.getByRole("button", { name: "Nouveau workflow" }).click();
    // The head is the same: its title, its controller, its choice.
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Contrôleur" }), SOON)
      .toHaveValue("orders.controller.ts · apps/api/src/orders");
    await dialog.getByLabelText("Nom").fill("Notify carrier");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .poll(() => batches.flat().find((draft) => draft.path === CONTROLLER), SOON)
      .toBeDefined();
    const controller = batches.flat().find((draft) => draft.path === CONTROLLER)!;
    expect(controller.content).toContain('@Post("/notify-carrier")');
    expect(controller.content).toContain('@Post("/checkout")');
    expect(batches.flat().some((draft) => draft.path.endsWith("notify-carrier.workflow.ts"))).toBe(
      true,
    );
  });

  it("puts the prefix asked on a controller made with a new workflow", async () => {
    const before = files[MODULE]!;
    files[MODULE] = before.replace("controllers: [OrdersController],\n", "");
    onTestFinished(() => {
      files[MODULE] = before;
    });
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Créer un élément" }).click();
    await screen.getByRole("menuitem", { name: "Nouvelle route" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle route" });
    await dialog.getByLabelText("Nom du fichier").fill("refunds");
    await dialog.getByLabelText("Préfixe du chemin").fill("/refunds");
    await dialog.getByRole("button", { name: /Route avec workflow/ }).click();
    await dialog.getByRole("button", { name: "Nouveau workflow" }).click();
    await dialog.getByLabelText("Nom", { exact: true }).fill("Refund order");
    await dialog.getByRole("button", { name: "Créer" }).click();
    const NEW = "apps/api/src/orders/refunds.controller.ts";
    await expect.poll(() => batches.flat().find((draft) => draft.path === NEW), SOON).toBeDefined();
    expect(batches.flat().find((draft) => draft.path === NEW)!.content).toContain(
      '@Controller("refunds")',
    );
  });
});
