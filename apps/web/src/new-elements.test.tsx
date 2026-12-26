// « Nouvel événement », « Nouvelle fonction » and « Nouvelle table » (V3-nouvel-element): each file
// in the folder of its kind, its module or the schema told of it, saved as drafts together; then
// it opens.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, pick, renderApp } from "#src/testing";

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
const INVOICES = "apps/api/src/billing/functions/invoices.function.ts";
const SCHEMA = "packages/db/src/schema.ts";
const ORDERS_TABLE = "packages/db/src/tables/orders.table.ts";
const schemaText = `// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/orders.table";
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`;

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
  [SCHEMA]: schemaText,
  [ORDER_PAID]: `export const orderPaidEvent = defineEvent("order.paid", z.object({ order_id: z.uuid(), amount: z.int() }));\n`,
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
  "apps/api/src": [folder("apps/api/src/orders"), file("apps/api/src/app.module.ts")],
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
  permissionUses: [],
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
      kind: "event",
      path: ORDER_PAID,
      at,
      declaredAs: "orderPaidEvent",
      name: "order.paid",
      fields: ["order_id", "amount"],
    },
    {
      kind: "function",
      path: INVOICES,
      at,
      declaredAs: "Invoices",
      slug: "invoices",
      steps: [],
    },
    {
      kind: "table",
      path: ORDERS_TABLE,
      at,
      declaredAs: "ordersTable",
      name: "orders",
      // Its key: what a relation of a new table points at.
      columns: [{ name: "id", type: "uuid", at, filled: true }],
    },
    // An event of another application.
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
  ...draft,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

const api = mockApi(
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
  files[SCHEMA] = schemaText;
  drafts.clear();
  batches.length = 0;
  fileExists = false;
});

const editor = "/projects/boutique/editor";

/** A right click on an element, in its middle, as the pointer makes it. */
function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }),
  );
}

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** Opens the folders down to `orders`, then an item of its menu. */
async function fromMenu(screen: Screen, item: string, opened = false) {
  const tree = screen.getByRole("tree");
  // `apps` is open from the start; a second opening finds the folders already open.
  if (!opened) {
    for (const name of ["api", "src"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
  }
  const orders = tree.getByRole("treeitem", { name: "orders", exact: true });
  await expect.element(orders, SOON).toBeVisible();
  rightClick(orders.element());
  await screen
    .getByRole("menu", { name: "Actions sur orders" })
    .getByRole("menuitem", { name: item })
    .click();
}

describe("a new event", () => {
  it("writes its file in events/ with its payload, declared by its module, then opens it", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/orders/");
    await expect.element(dialog.getByRole("textbox", { name: "Nom", exact: true })).toHaveFocus();

    await dialog.getByRole("textbox", { name: "Slug" }).fill("order.shipped");
    const payload = dialog.getByRole("group", { name: "Charge utile" });
    // Each field added takes the focus, its name to type.
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 1 de la charge utile" }))
      .toHaveFocus();
    await userEvent.keyboard("order_id");
    await payload.getByRole("combobox", { name: "Type du champ order_id" }).selectOptions("uuid");
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 2 de la charge utile" }))
      .toHaveFocus();
    await userEvent.keyboard("parcels");
    await payload.getByRole("combobox", { name: "Type du champ parcels" }).selectOptions("int");

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "order-shipped.event.ts" }), SOON)
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(batches).toHaveLength(1);
    const [batch] = batches;
    expect(batch!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      ["apps/api/src/orders/events/order-shipped.event.ts", HEAD, null],
      [MODULE, HEAD, SHA],
    ]);
    const [event, module] = batch!.map((draft) => draft.content);
    expect(event).toContain(
      'export const orderShippedEvent = defineEvent("order.shipped", z.object({ order_id: z.uuid(), parcels: z.int() }));',
    );
    expect(module).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
    expect(module).toContain(
      "imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent, orderShippedEvent] })],",
    );
  });

  // A payload took six types, an input others: no day, no list of choices (test of 2026-12-13,
  // J15).
  it("writes a day and a list of choices in its payload, from the one list of types (J15)", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    await dialog.getByRole("textbox", { name: "Slug" }).fill("order.shipped");
    const payload = dialog.getByRole("group", { name: "Charge utile" });
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    await userEvent.keyboard("jour");
    await payload.getByRole("combobox", { name: "Type du champ jour" }).selectOptions("date");
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    // The focus on the name of the new field, not on a value of the list above.
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 2 de la charge utile" }))
      .toHaveFocus();
    await userEvent.keyboard("statut");
    await payload
      .getByRole("combobox", { name: "Type du champ statut" })
      .selectOptions("liste de choix");
    // No value yet: it says so, as for a column.
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("La liste de choix statut n'a aucune valeur.");
    // Its values typed one by one, as a column's: Entrée adds one, it creates nothing.
    const value = payload.getByRole("textbox", { name: "Ajouter une valeur à statut" });
    await value.fill("prévu");
    await userEvent.keyboard("{Enter}");
    await value.fill("fait");
    await userEvent.keyboard("{Enter}");
    expect(batches).toEqual([]);
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "order-shipped.event.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]![0]!.content).toContain(
      'z.object({ jour: z.iso.date(), statut: z.enum(["prévu", "fait"]) })',
    );
  });

  it("says what stops it, and creates nothing", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    const name = dialog.getByRole("textbox", { name: "Slug" });
    const create = dialog.getByRole("button", { name: "Créer" });

    // A name taken in the project, said once under its field: nothing to create.
    await name.fill("order.paid");
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Déjà le nom de order-paid.event.ts");
    await expect.element(create).toBeDisabled();

    await name.fill("Order shipped");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Minuscules, chiffres et _, séparés par des points");

    // A field left without a name, said on Créer, not as it is added (test of 2026-12-13);
    // taken out, the focus goes back to the button that adds one.
    await name.fill("order.shipped");
    const payload = dialog.getByRole("group", { name: "Charge utile" });
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await create.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Le champ 1 n'a pas de nom.");
    await payload.getByRole("button", { name: "Retirer le champ 1" }).click();
    await expect.element(payload.getByRole("button", { name: "Ajouter un champ" })).toHaveFocus();
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    expect(batches).toEqual([]);
  });

  // « Commande créée » was taken for a name, said free in the project and refused on Créer
  // only; a field's type read `string`, « texte » everywhere else; a message that came moved the
  // dialog, and the next click missed (test of 2026-12-13).
  it("draws its name from its label, says a name that is not one as it is typed, and stays where it is", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    const name = dialog.getByRole("textbox", { name: "Slug" });

    await dialog.getByRole("textbox", { name: "Nom", exact: true }).fill("Commande expédiée");
    await expect.element(name).toHaveValue("commande.expediee");

    await name.fill("Commande expédiée");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Minuscules, chiffres et _, séparés par des points");
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();
    await name.fill("commande.expediee");

    const payload = dialog.getByRole("group", { name: "Charge utile" });
    await payload.getByRole("button", { name: "Ajouter un champ" }).click();
    await userEvent.keyboard("order_id");
    expect(
      [
        ...payload
          .getByRole("combobox", { name: "Type du champ order_id" })
          .element()
          .querySelectorAll("option"),
      ].map((option) => option.text),
    ).toEqual([
      "texte",
      "entier",
      "nombre",
      "booléen",
      "uuid",
      "date",
      "date et heure",
      "liste de choix",
      "objet",
    ]);

    // A message that comes leaves the dialog where it was: it is anchored at the top.
    const top = () => dialog.element().getBoundingClientRect().top;
    const before = top();
    // The field with no name is said on « Créer ».
    await payload.getByRole("textbox", { name: "Nom du champ 1 de la charge utile" }).fill("");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect.element(dialog.getByRole("alert")).toBeVisible();
    expect(top()).toBe(before);

    await payload
      .getByRole("textbox", { name: "Nom du champ 1 de la charge utile" })
      .fill("order_id");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "commande-expediee.event.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]![0]!.content).toContain(
      'defineEvent("commande.expediee", z.object({ order_id: z.string() }), { description: "Commande expédiée" });',
    );
  });
});

describe("a new function", () => {
  it("writes its file in functions/ with a first step, in the providers of its module, then opens it", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    // From the home of the editor: in the folder last gone to in the tree.
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouvelle fonction" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle fonction" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/orders/");
    // Its example in French, and no file before it has a name (gardening test of 2026-12-14, J6).
    await expect
      .element(dialog.getByRole("textbox", { name: "Nom" }))
      .toHaveAttribute("placeholder", "calculer-livraison");

    // What is typed becomes the name as it goes.
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Send reminders");
    await expect
      .element(dialog.getByRole("textbox", { name: "Nom" }))
      .toHaveValue("send-reminders");

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "send-reminders.function.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]!.map((draft) => draft.path)).toEqual([
      "apps/api/src/orders/functions/send-reminders.function.ts",
      MODULE,
    ]);
    const [fn, module] = batches[0]!.map((draft) => draft.content);
    expect(fn).toContain('@WorkflowFunction({ slug: "send-reminders" })');
    expect(fn).toContain("export class SendReminders {");
    expect(module).toContain(
      'import { SendReminders } from "#src/orders/functions/send-reminders.function";',
    );
    expect(module).toContain("providers: [CheckoutWorkflow, SendReminders],");
  });

  it("says what stops it, and creates nothing", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle fonction…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle fonction" });
    const name = dialog.getByRole("textbox", { name: "Nom" });

    // A name another function has: the keys of their steps would be the same.
    await name.fill("invoices");
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Déjà le nom de invoices.function.ts");
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();

    // With no letter, there is no name to write.
    await name.fill("!!");
    await expect.element(name).toHaveValue("");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Le nom s'écrit en minuscules, chiffres et tirets, sans tiret au bout : calculer-livraison.",
      );
    expect(batches).toEqual([]);
  });
});

describe("a project that lacks a piece", () => {
  /** What the API writes as drafts when asked for a piece: the mark of each, and the schema. */
  const added: unknown[] = [];
  const addsPieces = () =>
    api.use(
      http.post("*/projects/:projectId/repository/pieces", async ({ request }) => {
        const body = (await request.json()) as { branch: string; piece: string };
        added.push(body);
        const written = {
          "packages/db/package.json": "{}",
          [SCHEMA]: schemaText,
          ...(body.piece === "engine" && { "packages/workflow/package.json": "{}" }),
        };
        for (const [path, content] of Object.entries(written)) {
          drafts.set(path, { content, base: HEAD, baseSha: null });
        }
        return HttpResponse.json({ files: Object.keys(written) }, { status: 201 });
      }),
    );

  beforeEach(() => {
    added.length = 0;
    delete files["packages/db/package.json"];
    delete files["packages/workflow/package.json"];
    onTestFinished(() => {
      files["packages/db/package.json"] = "{}";
      files["packages/workflow/package.json"] = "{}";
    });
  });

  it("says a new table brings the database, and adds it before writing the table", async () => {
    delete files[SCHEMA];
    addsPieces();
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await expect.element(dialog.getByText("Ajoute aussi la base de données."), SOON).toBeVisible();
    await dialog.getByRole("textbox", { name: "Nom" }).fill("shipments");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.poll(() => batches.length, SOON).toBe(1);
    expect(added).toEqual([{ branch: "main", piece: "database" }]);
    expect(batches[0]!.map((draft) => draft.path)).toContain(SCHEMA);
  });

  it("says, in a project with no API, that nothing reads a new table yet", async () => {
    api.use(getListProjectsMockHandler({ projects: [{ ...project, applications: [] }] }));
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await expect
      .element(dialog.getByText("Le projet n'a pas d'API : rien ne lira encore cette table."), SOON)
      .toBeVisible();
  });

  it.each([
    [
      { problem: "file_exists", said: "turbo.json" },
      "turbo.json a été modifié à la main : la base ou le moteur ne peut pas y être ajouté.",
    ],
    [{ problem: "invalid" }, "Le moteur de workflows a besoin d'une API : ajoutez-en une d'abord."],
  ])("says why a piece is refused, and writes nothing (%o)", async (refusal, said) => {
    api.use(
      http.post("*/projects/:projectId/repository/pieces", () =>
        HttpResponse.json({ statusCode: 409, message: "refused", ...refusal }, { status: 409 }),
      ),
    );
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    await expect.element(dialog.getByRole("note").getByText(/Ajoute aussi/), SOON).toBeVisible();
    await dialog.getByRole("textbox", { name: "Nom", exact: true }).fill("Colis parti");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog.getByText(said, { exact: false }), SOON).toBeVisible();
    expect(batches).toEqual([]);
  });

  it("says a new event brings the database and the engine, and adds them first", async () => {
    addsPieces();
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvel événement…");
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    await expect
      .element(dialog.getByText("Ajoute aussi la base de données et le moteur de workflows."), SOON)
      .toBeVisible();
    await dialog.getByRole("textbox", { name: "Nom", exact: true }).fill("Colis parti");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.poll(() => batches.length, SOON).toBe(1);
    expect(added).toEqual([{ branch: "main", piece: "engine" }]);
  });
});

describe("a new table", () => {
  it("keeps « Créer » in place as columns are added, the list scrolling to the new one", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    const add = columns.getByRole("button", { name: "Ajouter une colonne" });
    const top = () =>
      dialog.getByRole("button", { name: "Créer" }).element().getBoundingClientRect().top;
    await add.click();
    const first = top();

    for (let count = 1; count < 14; count += 1) await add.click();

    expect(top()).toBe(first);
    await expect.element(columns.getByRole("button", { name: /Colonne 14/ })).toBeInViewport();
    await expect.element(add).toBeInViewport();
  });

  it("keeps its columns apart after it is closed and opened again", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    let dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await dialog
      .getByRole("group", { name: "Colonnes" })
      .getByRole("button", { name: "Ajouter une colonne" })
      .click();
    await userEvent.keyboard("first");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();

    await fromMenu(screen, "Nouvelle table…", true);
    dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    await userEvent.keyboard("second");

    // The first column keeps its name, the second has its own.
    await expect.element(columns).toMatchTextContent(/first\s*texte\s*second\s*texte/);
    await columns.getByRole("button", { name: /first/ }).click();
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne 1" }))
      .toHaveValue("first");
  });

  it("keeps a value of a list of choices typed without Entrée when it is created", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("chantiers");
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    await userEvent.keyboard("statut");
    await columns
      .getByRole("combobox", { name: "Type de la colonne statut" })
      .selectOptions("liste de choix");
    const values = columns.getByRole("group", { name: "Valeurs de statut" });
    await values.getByRole("textbox", { name: "Ajouter une valeur à statut" }).fill("prévu");

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.poll(() => batches.length, SOON).toBe(1);
    expect(batches[0]!.map((draft) => draft.content).join("\n")).toContain('["prévu"]');
  });

  it("writes its file in the tables of the project with its columns, exported by the schema, then opens it", async () => {
    const screen = await renderApp(editor);
    // From any folder: a table goes in the tables of the project.
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });

    await dialog.getByRole("textbox", { name: "Nom" }).fill("shipments");
    // Its key and its date, there from the start; the columns typed go between them.
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await expect.element(columns).toMatchTextContent(/id\s*uuid · clé/);
    await expect.element(columns).toMatchTextContent(/created_at\s*date et heure/);
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne 1" }))
      .toHaveFocus();
    await userEvent.keyboard("order_id");
    await columns
      .getByRole("combobox", { name: "Type de la colonne order_id" })
      .selectOptions("uuid");

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "shipments.table.ts" }), SOON)
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      ["packages/db/src/tables/shipments.table.ts", HEAD, null],
      [SCHEMA, HEAD, SHA],
    ]);
    const [table, schema] = batches[0]!.map((draft) => draft.content);
    expect(table).toContain('export const shipmentsTable = snakeCase.table("shipments", {');
    expect(table).toContain("order_id: uuid().notNull(),");
    expect(schema).toContain(
      'export * from "./tables/orders.table";\nexport * from "./tables/shipments.table";',
    );
  });

  it("says what stops it, and creates nothing", async () => {
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouvelle table" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    const name = dialog.getByRole("textbox", { name: "Nom" });

    // A name another table has in the database, said once under its field.
    await name.fill("orders");
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Déjà le nom de orders.table.ts");
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();

    await name.fill("Shipments");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Minuscules, chiffres et _, sans chiffre au début");

    // A column of the name of its key.
    await name.fill("shipments");
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    // Just added, it has no name yet: said at the next « Créer », not at once (first pass of the
    // test of 2026-12-13).
    expect(dialog.getByRole("alert").query()).toBeNull();
    await userEvent.keyboard("id");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("La table a déjà sa colonne id.");
    expect(batches).toEqual([]);
  });

  // First pass of the staging test of 2026-12-13: « Commandes été » was taken without a word, its
  // and the name was refused only at « Créer ».
  it("says a name that is no SQL name as it is typed, and offers no creation of it", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    const name = dialog.getByRole("textbox", { name: "Nom" });

    await name.fill("Commandes été");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Minuscules, chiffres et _, sans chiffre au début");
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();

    await name.fill("commandes_ete");
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeEnabled();
  });

  // Gardening test of 2026-12-14: every column came out required with no word of it (J2), a
  // number a doublePrecision even for an amount (J4), and a relation, a list of choices or a day
  // had to be written in code (J1).
  it("makes a column optional, gives a yes or no and a list a default, writes a decimal, a day, a list and a relation", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("chantiers");
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    const add = async (name: string, type: string) => {
      await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
      await userEvent.keyboard(name);
      await columns
        .getByRole("combobox", { name: `Type de la colonne ${name}` })
        .selectOptions(type);
    };

    await add("commande_id", "relation");
    await pick(columns.getByRole("combobox", { name: "Vers la table pour commande_id" }), "orders");

    await add("statut", "liste de choix");
    const values = columns.getByRole("group", { name: "Valeurs de statut" });
    const value = values.getByRole("textbox", { name: "Ajouter une valeur à statut" });
    for (const typed of ["prévu", "en cours", "terminé"]) {
      await value.fill(typed);
      // In the form of the dialog: Entrée adds the value, it does not create the table.
      await userEvent.keyboard("{Enter}");
    }
    await value.fill("prévu");
    await userEvent.keyboard("{Enter}");
    await expect.element(values.getByText("La liste a déjà cette valeur.")).toBeVisible();
    await values.getByRole("button", { name: "Retirer terminé" }).click();
    await expect.element(values.getByRole("listitem")).toHaveLength(2);
    await columns.getByRole("combobox", { name: "Par défaut pour statut" }).selectOptions("prévu");

    await add("debut", "date");
    await expect.element(columns.getByText("Un jour, sans heure.")).toBeVisible();
    await add("montant", "décimal");
    await expect
      .element(columns.getByText("Exact, deux chiffres après la virgule : pour des montants."))
      .toBeVisible();
    await add("surface", "nombre");
    await expect
      .element(
        columns.getByText(
          "Approché : 0,1 + 0,2 n'y fait pas 0,3. Pour un montant, prenez « décimal ».",
        ),
      )
      .toBeVisible();
    const addOption = async (column: string, option: string) => {
      await columns.getByRole("button", { name: `Ajouter une option à ${column}` }).click();
      await page.getByRole("menuitem", { name: option }).click();
    };
    await addOption("surface", "Facultatif");
    // What cannot go with an option that is on is greyed, and says why.
    await addOption("surface", "Unique");
    await columns.getByRole("button", { name: "Ajouter une option à surface" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: /Liste de valeurs/ }))
      .toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByText("pas avec Unique")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await columns.getByRole("button", { name: "Retirer Unique de surface" }).click();
    await add("urgent", "booléen");
    // Every row says it is required until it is said optional.
    await expect
      .element(columns.getByRole("button", { name: "Ajouter une option à urgent" }))
      .toBeVisible();
    expect(
      columns.getByRole("button", { name: "Retirer Facultatif de urgent" }).query(),
    ).toBeNull();
    await columns.getByRole("combobox", { name: "Par défaut pour urgent" }).selectOptions("Non");
    // One column is edited at a time, chosen in the list, which says each in short.
    await columns.getByRole("button", { name: /^commande_id/ }).click();
    await addOption("commande_id", "Unique");
    await columns
      .getByRole("combobox", { name: "À la suppression pour commande_id" })
      .selectOptions("Supprimer aussi ces lignes");
    await expect
      .element(columns.getByRole("button", { name: /^commande_id/ }))
      .toHaveTextContent("commande_id→ orders · unique");
    expect(batches).toEqual([]);
    await dialog.getByRole("textbox", { name: "Nom" }).click();

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "chantiers.table.ts" }), SOON)
      .toBeVisible();
    const table = batches[0]![0]!.content;
    expect(table).toContain('import { ordersTable } from "./orders.table";');
    expect(table).toContain(
      'export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "en cours"]);',
    );
    for (const column of [
      'commande_id: uuid().notNull().unique().references(() => ordersTable.id, { onDelete: "cascade" }),',
      'statut: chantiersStatutEnum().notNull().default("prévu"),',
      "debut: date().notNull(),",
      "montant: numeric({ precision: 12, scale: 2 }).notNull(),",
      "surface: doublePrecision(),",
      "urgent: boolean().notNull().default(false),",
    ]) {
      expect(table).toContain(column);
    }
  });

  it("says a relation that points nowhere and a list with no value, and creates nothing", async () => {
    const screen = await renderApp(editor);
    await fromMenu(screen, "Nouvelle table…");
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("chantiers");
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    await userEvent.keyboard("commande_id");
    await columns
      .getByRole("combobox", { name: "Type de la colonne commande_id" })
      .selectOptions("relation");

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("La relation commande_id ne dit pas vers quelle table.");

    await columns
      .getByRole("combobox", { name: "Type de la colonne commande_id" })
      .selectOptions("liste de choix");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("La liste de choix commande_id n'a aucune valeur.");
    expect(batches).toEqual([]);
  });

  // Gardening test of 2026-12-14 (J5): Échap on the list of types closed the whole dialog, and
  // what was typed went with it.
  it("stays open on Échap from a list, and keeps what is typed until « Annuler »", async () => {
    const screen = await renderApp(editor);
    const create = screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouvelle table" });
    await create.click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    const name = dialog.getByRole("textbox", { name: "Nom" });
    await name.fill("clients");
    const columns = dialog.getByRole("group", { name: "Colonnes" });
    await columns.getByRole("button", { name: "Ajouter une colonne" }).click();
    await userEvent.keyboard("nom");
    await columns.getByRole("combobox", { name: "Type de la colonne nom" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).toBeVisible();

    // Closed by Échap from a field, it opens again as it was left.
    await name.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await create.click();
    await expect.element(name).toHaveValue("clients");
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne 1" }))
      .toHaveValue("nom");

    // « Annuler » leaves nothing of it.
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await create.click();
    await expect.element(name).toHaveValue("");
    expect(columns.getByRole("textbox", { name: "Nom de la colonne 1" }).query()).toBeNull();
    expect(batches).toEqual([]);
  });

  it("is refused in a project with no schema for drizzle-kit", async () => {
    delete files[SCHEMA];
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouvelle table" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(
        "Le projet n'a pas de packages/db/src/schema.ts : drizzle-kit n'y verrait pas la table.",
      );
    await expect.element(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();
  });
});

describe("the module of a new element", () => {
  it("is the one a draft adds, in a folder only drafts make", async () => {
    // As « En faire un module » leaves it until the commit.
    const SHIPPING = "apps/api/src/orders/shipping/shipping.module.ts";
    drafts.set(SHIPPING, {
      content: `import { Module } from "@nestjs/common";\n\n@Module({})\nexport class OrdersShippingModule {}\n`,
      base: HEAD,
      baseSha: null,
    });
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    const shipping = tree.getByRole("treeitem", { name: "shipping", exact: true });
    await expect.element(shipping, SOON).toBeVisible();
    rightClick(shipping.element());
    await screen
      .getByRole("menu", { name: "Actions sur shipping" })
      .getByRole("menuitem", { name: "Nouvel événement…" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouvel événement" });
    await dialog.getByRole("textbox", { name: "Slug" }).fill("parcel.sent");
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      ["apps/api/src/orders/shipping/events/parcel-sent.event.ts", HEAD, null],
      [SHIPPING, HEAD, null],
    ]);
    expect(batches[0]![1]!.content).toContain(
      "imports: [WorkflowsModule.forFeature({ events: [parcelSentEvent] })]",
    );
  });
});
