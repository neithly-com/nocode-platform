// « En faire un module » (V3-explorateur): a folder of an application gets its NestJS module,
// empty, imported by the nearest module above it, both saved as drafts together; then it opens,
// and what is created in the folder goes in it.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const APP = "apps/api/src/app.module.ts";
const ORDERS = "apps/api/src/orders/orders.module.ts";
const SERVICE = "apps/api/src/billing/billing.service.ts";
const appText = `import { Module } from "@nestjs/common";

import { OrdersModule } from "#src/orders/orders.module";

@Module({
  imports: [OrdersModule],
})
export class AppModule {}
`;

const files: Record<string, string> = {
  // A project with its database and its engine (ADR 0025): no dialog adds them.
  "packages/db/package.json": "{}",
  "packages/workflow/package.json": "{}",
  [APP]: appText,
  [ORDERS]: `import { Module } from "@nestjs/common";

@Module({})
export class OrdersModule {}
`,
  [SERVICE]: "export class BillingService {}\n",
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
/** The folders of the branch; any other is not on it (404). */
const trees: Record<string, ReturnType<typeof folder | typeof file>[]> = {
  "": [folder("apps")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [folder("apps/api/src/billing"), folder("apps/api/src/orders"), file(APP)],
  "apps/api/src/billing": [file(SERVICE)],
  "apps/api/src/orders": [file(ORDERS)],
};

const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
  problems: [],
  elements: [],
};

interface Saved {
  content: string | null;
  base: string;
  baseSha: string | null;
}
/** The drafts of the branch, as the API keeps them. */
const drafts = new Map<string, Saved>();
/** The bodies of the drafts saved together. */
const batches: {
  path: string;
  content: string;
  base: string;
  baseSha: string | null;
  previous?: string | null;
}[][] = [];

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  ...draft,
  updatedAt: "2026-12-08T10:00:00.000Z",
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
        updatedAt: "2026-12-08T10:00:00.000Z",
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
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: (typeof batches)[number] };
    batches.push(body.drafts);
    // As the API: a file created that has a draft is refused, unless the draft it was written
    // over is said, and is still that one.
    for (const draft of body.drafts) {
      if (!drafts.has(draft.path)) continue;
      if (draft.previous === undefined && draft.baseSha === null) {
        return HttpResponse.json(
          { statusCode: 409, problem: "file_exists", message: "Has a draft" },
          { status: 409 },
        );
      }
      if (draft.previous !== undefined && draft.previous !== "2026-12-08T10:00:00.000Z") {
        return HttpResponse.json(
          { statusCode: 409, problem: "draft_changed", message: "Saved since" },
          { status: 409 },
        );
      }
    }
    for (const { previous: _, ...draft } of body.drafts) drafts.set(draft.path, draft);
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
    const entries = trees[path];
    return entries === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json({ branch: "main", path, entries });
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
  files[APP] = appText;
  drafts.clear();
  batches.length = 0;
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

/** Opens the folders of `path` (`apps` is open from the start), then the menu of a row. */
async function menuOf(screen: Screen, path: readonly string[], name: string) {
  const tree = screen.getByRole("tree");
  for (const step of path) {
    const row = tree.getByRole("treeitem", { name: step, exact: true });
    await expect.element(row, SOON).toBeVisible();
    if (row.element().getAttribute("aria-expanded") === "false") await row.click();
  }
  const row = tree.getByRole("treeitem", { name, exact: true });
  await expect.element(row, SOON).toBeVisible();
  rightClick(row.element());
  const menu = screen.getByRole("menu", { name: `Actions sur ${name}` });
  await expect.element(menu).toBeVisible();
  return menu;
}

const ITEM = "En faire un module…";
const NOTE = /^Crée /;

describe("« En faire un module »", () => {
  it("takes the workflow of the folder and its route from the module and the controller above", async () => {
    const CONTROLLER = "apps/api/src/app.controller.ts";
    files[APP] = `import { Module } from "@nestjs/common";

import { AppController } from "#src/app.controller";
import { BillingWorkflow } from "#src/billing/billing.workflow";
import { OrdersModule } from "#src/orders/orders.module";

@Module({
  imports: [OrdersModule],
  controllers: [AppController],
  providers: [BillingWorkflow],
})
export class AppModule {}
`;
    files[CONTROLLER] = `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { z } from "zod";

import { billingInput, BillingWorkflow } from "#src/billing/billing.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@Controller()
export class AppController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/billing")
  async billing(@Body({ schema: billingInput }) body: z.output<typeof billingInput>) {
    return this.workflows.run(BillingWorkflow, body);
  }
}
`;
    try {
      const screen = await renderApp(editor);
      const menu = await menuOf(screen, ["api", "src"], "billing");
      await menu.getByRole("menuitem", { name: ITEM }).click();

      const dialog = screen.getByRole("dialog", { name: "En faire un module" });
      const touched = dialog.getByRole("list", { name: "Fichiers touchés" }).getByRole("listitem");
      await expect.element(touched.nth(3), SOON).toBeVisible();
      await expect
        .element(touched.nth(3))
        .toMatchTextContent(/^A\s*Ajouté : apps\/api\/src\/billing\/billing\.controller\.ts$/);
      await dialog.getByRole("button", { name: "Créer le module" }).click();

      await expect
        .element(screen.getByRole("heading", { level: 1, name: "billing.module.ts" }), SOON)
        .toBeVisible();
      const saved = new Map(batches[0]!.map((draft) => [draft.path, draft.content]));
      expect(saved.get("apps/api/src/billing/billing.module.ts")).toContain(
        "providers: [BillingWorkflow]",
      );
      expect(saved.get(APP)).not.toContain("BillingWorkflow");
      expect(saved.get(CONTROLLER)).not.toContain("billing");
      expect(saved.get("apps/api/src/billing/billing.controller.ts")).toContain(
        "this.workflows.run(BillingWorkflow, body)",
      );
    } finally {
      delete files[CONTROLLER];
    }
  });

  it("writes the module of a folder, empty, imported by the module above it, then opens it", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, ["api", "src"], "billing");
    await menu.getByRole("menuitem", { name: ITEM }).click();

    const dialog = screen.getByRole("dialog", { name: "En faire un module" });
    await expect.element(dialog).toHaveAccessibleDescription("apps/api/src/billing/");
    await expect
      .element(dialog.getByText(NOTE), SOON)
      .toHaveTextContent(
        "Crée billing.module.ts et l'ajoute aux imports de app.module.ts. En brouillon, jusqu'au commit.",
      );
    const touched = dialog.getByRole("list", { name: "Fichiers touchés" }).getByRole("listitem");
    // The letter shown, as in the explorer, then the word a screen reader says.
    await expect
      .element(touched.nth(0))
      .toMatchTextContent(/^A\s*Ajouté : apps\/api\/src\/billing\/billing\.module\.ts$/);
    await expect
      .element(touched.nth(1))
      .toMatchTextContent(/^M\s*Modifié : apps\/api\/src\/app\.module\.ts$/);

    await dialog.getByRole("button", { name: "Créer le module" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "billing.module.ts" }), SOON)
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      ["apps/api/src/billing/billing.module.ts", HEAD, null],
      [APP, HEAD, SHA],
    ]);
    const [made, app] = batches[0]!.map((draft) => draft.content);
    expect(made).toBe(
      `import { Module } from "@nestjs/common";\n\n@Module({})\nexport class BillingModule {}\n`,
    );
    expect(app).toContain('import { BillingModule } from "#src/billing/billing.module";');
    expect(app).toContain("imports: [OrdersModule, BillingModule],");
  });

  it("makes one of a folder only drafts make, where a new element then goes", async () => {
    drafts.set("apps/api/src/billing/invoices/.gitkeep", {
      content: "",
      base: HEAD,
      baseSha: null,
    });
    const screen = await renderApp(editor);
    let menu = await menuOf(screen, ["api", "src", "billing"], "invoices");
    await menu.getByRole("menuitem", { name: ITEM }).click();
    const dialog = screen.getByRole("dialog", { name: "En faire un module" });
    await expect
      .element(dialog.getByText(NOTE), SOON)
      .toHaveTextContent(
        "Crée invoices.module.ts et l'ajoute aux imports de app.module.ts. En brouillon, jusqu'au commit.",
      );
    await dialog.getByRole("button", { name: "Créer le module" }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "invoices.module.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]!.map(({ path }) => path)).toEqual([
      "apps/api/src/billing/invoices/invoices.module.ts",
      APP,
    ]);
    expect(batches[0]![0]!.content).toContain("export class BillingInvoicesModule {}");

    // Its module only a draft until the commit, a new event in the folder goes in it.
    menu = await menuOf(screen, [], "invoices");
    await menu.getByRole("menuitem", { name: "Nouvel événement…" }).click();
    const event = screen.getByRole("dialog", { name: "Nouvel événement" });
    await event.getByRole("textbox", { name: "Slug" }).fill("invoice.sent");
    await expect.element(event.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    // Created before any commit: the draft of the module is written again, not made a second
    // time, which was refused as there already (test of 2026-12-13).
    await event.getByRole("button", { name: "Créer" }).click();
    await expect.element(event, SOON).not.toBeInTheDocument();
    const module = "apps/api/src/billing/invoices/invoices.module.ts";
    expect(batches[1]!.find((draft) => draft.path === module)).toMatchObject({
      baseSha: null,
      previous: "2026-12-08T10:00:00.000Z",
    });
    expect(drafts.get(module)?.content).toContain("invoice");
  });

  // A folder that is a module already was offered « En faire un module… » while it was closed,
  // its module out of sight (test of 2026-12-13, J27).
  it("does not offer a folder that has its module, open or closed, nor the source of an application (J27)", async () => {
    const screen = await renderApp(editor);
    // Closed: the menu reads it.
    let menu = await menuOf(screen, ["api", "src"], "orders");
    await expect.element(menu.getByRole("menuitem", { name: "Nouveau dossier…" })).toBeVisible();
    await expect.element(menu.getByRole("menuitem", { name: ITEM }), SOON).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();

    // Open, its module in sight.
    menu = await menuOf(screen, ["orders"], "orders");
    await expect.element(menu.getByRole("menuitem", { name: "Nouveau dossier…" })).toBeVisible();
    await expect.element(menu.getByRole("menuitem", { name: ITEM })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    // The source of an application has its module too: not offered either.
    menu = await menuOf(screen, [], "src");
    await expect.element(menu.getByRole("menuitem", { name: "Nouveau dossier…" })).toBeVisible();
    await expect.element(menu.getByRole("menuitem", { name: ITEM })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    // Above it, with no module, it cannot be one: offered, greyed.
    menu = await menuOf(screen, [], "api");
    await expect
      .element(menu.getByRole("menuitem", { name: ITEM }))
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    expect(batches).toEqual([]);
  });

  it("says what the module above refuses before anything is asked, and writes nothing", async () => {
    files[APP] = appText.replace("imports: [OrdersModule],", "imports: SHARED_MODULES,");
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, ["api", "src"], "billing");
    await menu.getByRole("menuitem", { name: ITEM }).click();
    const dialog = screen.getByRole("dialog", { name: "En faire un module" });
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(
        "Les imports de ce module ne sont pas une liste écrite : ajoutez le module dans la vue Code.",
      );
    await expect.element(dialog.getByRole("button", { name: "Créer le module" })).toBeDisabled();
    expect(batches).toEqual([]);
  });
});
