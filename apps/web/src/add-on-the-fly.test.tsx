// The menu that adds a part creates what the part needs and the project lacks (owner's ask,
// 2026-12-09): a table to read or write, an event to emit or wait for, a function to call. Its
// dialog opens, the menu closed; once what it saved as drafts is read, the part is added on it.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = { from: 0, to: 10, line: 1, endLine: 1 };
const SOON = { timeout: 5000 };

const MODULE = "apps/api/src/orders/orders.module.ts";
const PAY_ORDER = "apps/api/src/orders/workflows/pay-order.workflow.ts";
const SCHEMA = "packages/db/src/schema.ts";

const files: Record<string, string> = {
  // A project with its database and its engine (ADR 0025): no dialog adds them.
  "packages/db/package.json": "{}",
  "packages/workflow/package.json": "{}",
  [MODULE]: `import { Module } from "@nestjs/common";

import { PayOrderWorkflow } from "#src/orders/workflows/pay-order.workflow";

@Module({
  providers: [PayOrderWorkflow],
})
export class OrdersModule {}
`,
  [PAY_ORDER]: `import { Step } from "@repo/workflow";

@Workflow({ slug: "pay-order", name: "Payer une commande", version: 1, trigger: { type: "manual" } })
export class PayOrderWorkflow {
  async run(input: { order_id: string }) {
    await this.charge();
  }

  @Step()
  async charge() {}
}
`,
  [SCHEMA]: `// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "@repo/workflow/tables";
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
  "apps/api/src": [folder("apps/api/src/orders")],
  "apps/api/src/orders": [folder("apps/api/src/orders/workflows"), file(MODULE)],
  "apps/api/src/orders/workflows": [file(PAY_ORDER)],
};

/** A project with a workflow, and no table, no event, no function. */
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
      path: PAY_ORDER,
      at,
      declaredAs: "PayOrderWorkflow",
      slug: "pay-order",
      name: "Payer une commande",
      version: 1,
      trigger: { type: "manual" },
      emits: [],
      waits: [],
      modules: [MODULE],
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

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  encoding: "utf-8",
  ...draft,
  updatedAt: "2026-12-09T10:00:00.000Z",
});

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts].map(([path, draft]) => ({
        path,
        kind: draft.content === null ? "deleted" : draft.baseSha === null ? "added" : "modified",
        encoding: "utf-8",
        base: draft.base,
        baseSha: draft.baseSha,
        updatedAt: "2026-12-09T10:00:00.000Z",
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
    const body = (await request.json()) as { drafts: (Saved & { path: string })[] };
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
});

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** The editor at the workflow, in the pile, its menu open at the end of it. */
async function openMenu() {
  setPreferences({ editorView: "pile" });
  const screen = await renderApp(`/projects/boutique/editor?path=${PAY_ORDER}`, {
    keepPreferences: true,
  });
  await screen
    .getByRole("button", { name: "Ajouter un bloc à la fin du workflow", includeHidden: true })
    .click();
  return { screen, menu: screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" }) };
}

/** The draft of the workflow, once the part is added in it. */
const workflowDraft = () => drafts.get(PAY_ORDER)?.content ?? "";

/** Fills the name of the dialog of a creation, and creates. */
async function create(screen: Screen, dialog: string, name: string) {
  const shown = screen.getByRole("dialog", { name: dialog });
  // An event is waited for by its slug; a table and a function go by their name.
  const field = dialog === "Nouvel événement" ? "Slug" : "Nom";
  await shown.getByRole("textbox", { name: field }).fill(name);
  await expect.element(shown.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
  await shown.getByRole("button", { name: "Créer" }).click();
  await expect.element(shown).not.toBeInTheDocument();
}

describe("the menu that adds a part, the project lacking what it needs", () => {
  it("keeps the kinds that need a table, an event or a function, and offers to create one", async () => {
    const { menu } = await openMenu();
    for (const name of [
      "Lire une ligne",
      "Insérer une ligne",
      "Insérer ou mettre à jour une ligne",
      "Mettre à jour",
      "Appeler une fonction",
      "Émettre",
      "Attendre un événement",
    ]) {
      await expect.element(menu.getByRole("option", { name, exact: true }), SOON).toBeVisible();
    }
    // No workflow to launch, and none to create here: the kind is left out, without a word.
    expect(
      menu.getByRole("option", { name: "Lancer un workflow", exact: true }).query(),
    ).toBeNull();
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();

    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Lire une");
    const preview = menu.getByRole("region", { name: "Aperçu : Lire une ligne" });
    await expect
      .element(
        preview.getByText("Le projet n'a pas encore de table : créez-en une, le nœud l'utilisera."),
      )
      .toBeVisible();
    await expect.element(preview.getByRole("button", { name: "Nouvelle table…" })).toBeVisible();

    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Émettre");
    await expect
      .element(
        menu
          .getByRole("region", { name: "Aperçu : Émettre" })
          .getByRole("button", { name: "Nouvel événement…" }),
      )
      .toBeVisible();
    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Appeler une");
    await expect
      .element(
        menu
          .getByRole("region", { name: "Aperçu : Appeler une fonction" })
          .getByRole("button", { name: "Nouvelle fonction…" }),
      )
      .toBeVisible();
  });

  it("creates a table, then adds the read on it", async () => {
    const { screen, menu } = await openMenu();
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).click();
    await expect.element(menu).not.toBeInTheDocument();
    await create(screen, "Nouvelle table", "shipments");

    await expect
      .poll(workflowDraft, SOON)
      .toContain("const [row] = await this.db.select().from(shipmentsTable).limit(1);");
    expect(workflowDraft()).toContain('import { type Db, shipmentsTable } from "@repo/db";');
    // Its drawer opens on it, as on any part added.
    await expect
      .element(screen.getByRole("complementary", { name: /^shipment · / }), SOON)
      .toBeVisible();
    expect(drafts.get("packages/db/src/tables/shipments.table.ts")?.content).toContain(
      'export const shipmentsTable = snakeCase.table("shipments", {',
    );
  });

  it("creates an event beside the workflow, then emits it", async () => {
    const { screen, menu } = await openMenu();
    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Émettre");
    await userEvent.keyboard("{Enter}");
    // In the events of its folder, not in its workflows/.
    await expect
      .element(
        screen
          .getByRole("dialog", { name: "Nouvel événement" })
          .getByRole("combobox", { name: "Dossier" }),
      )
      .toHaveValue("apps/api/src/orders/");
    await create(screen, "Nouvel événement", "order.shipped");

    await expect.poll(workflowDraft, SOON).toContain("emit(orderShippedEvent");
    expect(workflowDraft()).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
  });

  it("creates a function its module provides, then calls its first step", async () => {
    const { screen, menu } = await openMenu();
    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Appeler une");
    await menu
      .getByRole("region", { name: "Aperçu : Appeler une fonction" })
      .getByRole("button", { name: "Nouvelle fonction…" })
      .click();
    await create(screen, "Nouvelle fonction", "notify-carrier");

    await expect.poll(workflowDraft, SOON).toContain("this.notifyCarrier.run(");
    expect(workflowDraft()).toContain(
      'import { NotifyCarrier } from "#src/orders/functions/notify-carrier.function";',
    );
    expect(drafts.get(MODULE)?.content).toContain("providers: [PayOrderWorkflow, NotifyCarrier],");
  });

  it("goes back to the menu when the creation is given up", async () => {
    const { screen, menu } = await openMenu();
    await menu.getByRole("option", { name: "Insérer une ligne", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle table" });
    await dialog.getByRole("button", { name: "Annuler" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" }), SOON)
      .toBeVisible();
    expect(drafts.size).toBe(0);
  });
});
