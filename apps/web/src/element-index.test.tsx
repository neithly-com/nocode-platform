// The element index in the editor (ADR 0020): the home lists the elements of the branch and what is
// wrong with them, and an element file says in its header what it declares, read again as it is
// typed.
import { said } from "@repo/element-index/say";

import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { health, linkedRepository, project, workflows } from "#src/test-fixtures";
import { mockApi, openProblems, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = (line: number) => ({ from: line * 10, to: line * 10 + 5, line, endLine: line + 3 });

const SHIP_ORDER = "apps/api/src/orders/ship-order.workflow.ts";
const ODD = "apps/api/src/orders/odd.workflow.ts";
const ORDERS = "packages/db/src/tables/orders.table.ts";
const files: Record<string, string> = {
  [SHIP_ORDER]: `import { sleep } from "@repo/workflow";

import { orderCreatedEvent } from "#src/orders/order-created.event";

@Workflow({ slug: "ship-order", name: "Expédier une commande", trigger: { type: "event", event: "order.created" } })
export class ShipOrderWorkflow {
  async run() {
    await sleep("1h", { key: "cool_down" });
  }
}
`,
  [ODD]: `const SLUG = "odd";
@Workflow({ slug: SLUG, trigger: { type: "http" }, route: { method: "POST", path: "/odd" } })
export class OddWorkflow {}
`,
  [ORDERS]: `import { snakeCase, uuid } from "drizzle-orm/pg-core";
// The orders of the shop.

export const orders = snakeCase.table("orders", {
  id: uuid().primaryKey(),
  productId: uuid().notNull(),
});
`,
};

let index: ElementIndex | "failed" = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
  elements: [
    {
      kind: "workflow",
      path: SHIP_ORDER,
      at: at(3),
      declaredAs: "ShipOrderWorkflow",
      slug: "ship-order",
      name: "Expédier une commande",
      version: 2,
      trigger: { type: "event", event: "order.created" },
      emits: [],
      waits: [],
    },
    {
      kind: "workflow",
      path: "apps/api/src/orders/create-order.workflow.ts",
      at: at(5),
      slug: "create-order",
      name: "Créer une commande",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/orders" },
      emits: ["order.created"],
      waits: [],
    },
    {
      kind: "event",
      path: "apps/api/src/orders/order-created.event.ts",
      at: at(1),
      name: "order.created",
      fields: ["order_id"],
    },
    {
      kind: "table",
      path: "packages/db/src/tables/orders.table.ts",
      at: at(4),
      name: "orders",
      columns: [{ name: "id", type: "uuid", at: at(5) }],
    },
  ],
  problems: [
    {
      severity: "warning",
      code: "workflow-in-no-module",
      ...said("problem.inNoModule", { class: "ShipOrderWorkflow" }),
      path: SHIP_ORDER,
      at: at(3),
    },
  ],
};

/** The index as the branch has it, whatever a test made of it. */
const indexed = index;

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    index === "failed"
      ? HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Down" },
          { status: 503 },
        )
      : HttpResponse.json(index),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({
          branch: "main",
          path,
          sha: "a".repeat(40),
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

const editor = "/projects/boutique/editor";

/** Long enough for CodeMirror to open a file and place its caret. */
const SOON = { timeout: 5000 };

describe("the element index", () => {
  // « v2 » beside one line of two that have the same name (test of 2026-12-15).
  it("gives its number to the first version too, once another is kept beside it", async () => {
    const [first] = indexed.elements;
    index = {
      ...indexed,
      elements: [
        ...indexed.elements,
        {
          ...(first as Extract<typeof first, { kind: "workflow" }>),
          path: "apps/api/src/orders/ship-order.v1.workflow.ts",
          declaredAs: "ShipOrderV1Workflow",
          version: 1,
        },
      ],
    };
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });
    await expect.element(elements.getByText("v2", { exact: true })).toBeVisible();
    // The other workflow, alone with its name, has none.
    await expect.poll(() => elements.getByText("v1", { exact: true }).elements()).toHaveLength(1);
    index = indexed;
  });

  it("lists the elements of the branch by kind, and what is wrong with them", async () => {
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect.element(elements.getByRole("heading", { name: "Workflows · 2" })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Événements · 1" })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Tables · 1" })).toBeVisible();
    await expect.element(elements.getByText("POST /orders")).toBeVisible();
    await expect.element(elements.getByText("v2", { exact: true })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Problèmes · 1" })).toBeVisible();
    await expect
      .element(elements.getByText(/ShipOrderWorkflow n'est dans les providers d'aucun module/))
      .toBeVisible();
    await expect
      .element(elements.getByRole("link", { name: "ship-order.workflow.ts:3" }))
      .toBeVisible();

    await elements.getByRole("link", { name: "ship-order", exact: true }).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ branch: "main", path: SHIP_ORDER });
  });

  it("says there is no element on a branch that has only nodes, not an empty panel", async () => {
    index = {
      ...indexed,
      elements: [
        {
          kind: "node",
          path: "packages/neithly-com--basic-auth/src/hash-password.node.ts",
          at: at(1),
          extension: "neithly-com--basic-auth",
          slug: "hash-password",
        },
      ],
      problems: [],
    };
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect.element(elements.getByText(/Aucun élément/)).toBeVisible();
    index = indexed;
  });

  it("says why the index could not be read, and reads it again", async () => {
    index = "failed";
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(elements.getByText(/Les éléments de la branche n'ont pas pu se lire/))
      .toBeVisible();
    await expect.element(elements.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });

  it("says in the header of a workflow's file how it starts, and nothing its file name says", async () => {
    const screen = await renderApp(`${editor}?path=${SHIP_ORDER}`);
    const title = screen.getByRole("heading", { name: "ship-order.workflow.ts", level: 1 });
    await expect.element(title).toBeVisible();
    const header = title.element().parentElement!;

    await expect
      .poll(() => header.querySelector("[data-element]")?.textContent)
      .toBe("order.created");
  });

  it("tells what it cannot read in an element file", async () => {
    const screen = await renderApp(`${editor}?path=${ODD}`);

    const list = await openProblems(screen);
    await expect
      .element(
        list.getByText(
          "Le slug d'un workflow s'écrit tel quel, entre guillemets : l'outil ne le lit pas autrement.",
        ),
      )
      .toBeVisible();
    await list.getByRole("button", { name: "Fermer" }).click();
    // In the header, and at the top of the organigramme.
    await expect.element(screen.getByText("POST /odd").first()).toBeVisible();
  });
});

describe("the problems of the file shown", () => {
  // The home of the editor alone said them, with no file open (test of 2026-12-15, K21).
  it("says above a file what only its project knows, as long as no draft may have mended it (K21)", async () => {
    index = indexed;
    const said = /^ShipOrderWorkflow n'est dans les providers d'aucun module/;
    const screen = await renderApp(`${editor}?path=${SHIP_ORDER}`);
    const list = await openProblems(screen);
    await expect.element(list.getByText(said), SOON).toBeVisible();
    await screen.unmount();

    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          drafts: [
            {
              path: "apps/api/src/orders/orders.module.ts",
              kind: "added",
              encoding: "utf-8",
              base: HEAD,
              baseSha: null,
              updatedAt: "2026-12-14T10:00:00.000Z",
              savedBy: null,
              stale: false,
              conflicted: false,
            },
          ],
        }),
      ),
    );
    const again = await renderApp(`${editor}?path=${SHIP_ORDER}`);
    await expect
      .element(again.getByRole("button", { name: "Changements · 1" }), SOON)
      .toBeVisible();
    await expect
      .element(again.getByRole("heading", { name: "ship-order.workflow.ts", level: 1 }))
      .toBeVisible();
    // Nothing left to count: the top bar says none.
    await expect
      .poll(() => again.getByRole("button", { name: /^Alertes et erreurs : / }).query())
      .toBeNull();
    expect(again.getByText(said).query()).toBeNull();
  });

  it("says that a version kept beside its workflow is an older one (K25)", async () => {
    const kept = "apps/api/src/orders/ship-order.v1.workflow.ts";
    files[kept] = `@Workflow({ slug: "ship-order", version: 1, trigger: { type: "manual" } })
export class ShipOrderWorkflowV1 {
  async run() {}
}
`;
    const screen = await renderApp(`${editor}?path=${kept}`);
    await expect
      .element(screen.getByText(/^Version 1, gardée pour les runs qui ont démarré avec elle/), SOON)
      .toBeVisible();
    delete files[kept];
  });
});

describe("a workflow opened by its slug", () => {
  it("opens the file of the workflow in the editor, in place of the address that asked", async () => {
    index = indexed;
    const screen = await renderApp(`${editor}?workflow=ship-order`);

    await expect
      .element(screen.getByRole("heading", { name: "ship-order.workflow.ts", level: 1 }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({ path: SHIP_ORDER });
  });

  it("says a workflow the branch does not have, and opens the editor from there", async () => {
    index = indexed;
    const screen = await renderApp(`${editor}?workflow=nowhere`);

    await expect
      .element(screen.getByRole("heading", { name: "Workflow introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/n'est pas dans la branche/))
      .toHaveTextContent("Le workflow nowhere n'est pas dans la branche main.");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=main");
  });
});

describe("a table opened by its name", () => {
  /** The index with the table of ORDERS, its columns where the file has them. */
  const withOrders: ElementIndex = {
    ...indexed,
    elements: [
      ...indexed.elements.filter((element) => element.kind !== "table"),
      {
        kind: "table",
        path: ORDERS,
        at: at(4),
        declaredAs: "orders",
        name: "orders",
        columns: [
          { name: "id", type: "uuid", at: at(5) },
          { name: "productId", type: "uuid", at: at(6) },
        ],
      },
    ],
  };

  it("opens its file at the column asked, which the code names in camelCase", async () => {
    index = withOrders;
    const screen = await renderApp(`${editor}?table=orders&tableColumn=product_id`);

    await expect
      .element(screen.getByRole("heading", { name: "orders.table.ts", level: 1 }))
      .toBeVisible();
    await expect
      .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
      .toContain("productId: uuid().notNull(),");
    // The place is reached: the address keeps the file only.
    await expect.poll(() => screen.router.state.location.search).toEqual({ path: ORDERS });
  });

  it("opens it at the table when the code has no such column", async () => {
    index = withOrders;
    await renderApp(`${editor}?table=orders&tableColumn=gone`);

    await expect
      .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
      .toContain('export const orders = snakeCase.table("orders", {');
  });

  it("says a table the branch does not have, and opens the editor from there", async () => {
    index = withOrders;
    const screen = await renderApp(`${editor}?table=nowhere`);

    await expect
      .element(screen.getByRole("heading", { name: "Table introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/n'est pas dans la branche/))
      .toHaveTextContent("La table nowhere n'est pas dans la branche main.");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=main");
  });
});

describe("a breaking change committed without a new version", () => {
  it("keeps the code of the commit the problem names, as drafts, from « Créer la version 2 » (ADR 0022)", async () => {
    const path = "apps/api/src/orders/pack-order.workflow.ts";
    const modulePath = "apps/api/src/orders/orders.module.ts";
    const since = "5".repeat(40);
    const workflow = (steps: string[]) => `import { step, Workflow } from "@repo/workflow";

@Workflow({
  slug: "pack-order",
  version: 1,
  trigger: { type: "event", event: "order.paid" },
})
export class PackOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;
    const atCommit: Record<string, string> = { [path]: workflow(["reserve", "label"]) };
    const head: Record<string, string> = {
      [path]: workflow(["reserve"]),
      [modulePath]: `import { Module } from "@nestjs/common";

import { PackOrderWorkflow } from "#src/orders/pack-order.workflow";

@Module({ providers: [PackOrderWorkflow] })
export class OrdersModule {}
`,
    };
    const reason = said("change.step.removed", { name: "label" });
    const breaking = said("problem.breaking", {
      name: "pack-order",
      reasons: reason.message,
      commit: "5555555",
      kept: 1,
      file: "ship-order.v1.workflow.ts",
      version: 2,
    });
    index = {
      ...indexed,
      elements: [
        ...indexed.elements,
        {
          kind: "workflow",
          path,
          at: at(3),
          declaredAs: "PackOrderWorkflow",
          slug: "pack-order",
          version: 1,
          trigger: { type: "event", event: "order.paid" },
          emits: [],
          waits: [],
          modules: [modulePath],
        },
      ],
      problems: [
        {
          severity: "error",
          code: "breaking-without-version",
          ...breaking,
          reasons: [reason],
          path,
          at: at(3),
          since,
        },
      ],
    };
    const saved: { path: string; content: string }[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
      ),
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        const query = new URL(request.url).searchParams;
        const asked = query.get("path")!;
        const content = (query.get("commit") === since ? atCommit : head)[asked];
        return content === undefined
          ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
          : HttpResponse.json({
              branch: "main",
              path: asked,
              sha: "a".repeat(40),
              commit: query.get("commit") ?? HEAD,
              size: content.length,
              encoding: "utf-8",
              content,
            });
      }),
      http.post("*/projects/:projectId/repository/format", async ({ request }) =>
        HttpResponse.json({ content: ((await request.json()) as { content: string }).content }),
      ),
      http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
        const body = (await request.json()) as { drafts: { path: string; content: string }[] };
        saved.push(...body.drafts);
        return HttpResponse.json({
          drafts: body.drafts.map((draft) => ({
            branch: "main",
            path: draft.path,
            content: draft.content,
            encoding: "utf-8",
            base: HEAD,
            baseSha: null,
            updatedAt: "2026-12-14T10:00:00.000Z",
          })),
        });
      }),
    );
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });
    await expect
      .element(
        elements.getByText(
          "Les exécutions de pack-order commencées avant ne pourraient plus reprendre.",
        ),
      )
      .toBeVisible();

    await elements.getByRole("button", { name: "Créer la version 2" }).click();

    await expect
      .element(elements.getByRole("status"))
      .toHaveTextContent(
        "Version 2 créée en brouillon : l'ancien code est gardé dans pack-order.v1.workflow.ts. Commitez-la depuis Changements.",
      );
    const written = new Map(saved.map((draft) => [draft.path, draft.content]));
    expect([...written.keys()].toSorted()).toEqual([
      modulePath,
      "apps/api/src/orders/pack-order.v1.workflow.ts",
      path,
    ]);
    // The code of that commit, not the head's.
    expect(written.get("apps/api/src/orders/pack-order.v1.workflow.ts")).toBe(
      workflow(["reserve", "label"]).replaceAll("PackOrderWorkflow", "PackOrderWorkflowV1"),
    );
    expect(written.get(path)).toContain("  version: 2,");
    expect(written.get(modulePath)).toContain(
      "providers: [PackOrderWorkflow, PackOrderWorkflowV1]",
    );
    index = indexed;
  });
});

describe("a version kept beside its workflow", () => {
  const KEPT = "apps/api/src/orders/ship-order.v1.workflow.ts";
  const withKept: ElementIndex = {
    ...indexed,
    elements: [
      ...indexed.elements,
      {
        kind: "workflow",
        path: KEPT,
        at: at(3),
        declaredAs: "ShipOrderWorkflowV1",
        slug: "ship-order",
        version: 1,
        trigger: { type: "event", event: "order.created" },
        emits: [],
        waits: [],
      },
    ],
    problems: [],
  };
  /** The workflows of each environment: ship-order with `unfinished` runs on its version 1. */
  const answering = (unfinished: Record<string, number | "down">) => [
    http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) => {
      const state = unfinished[params.environmentId as string];
      return state === "down"
        ? HttpResponse.json({ statusCode: 503, message: "Down" }, { status: 503 })
        : HttpResponse.json({
            ...health,
            environment: { ...health.environment, revision: 14 },
          });
    }),
    http.get("*/projects/:projectId/environments/:environmentId/workflows", ({ params }) =>
      HttpResponse.json({
        workflows: [
          {
            ...workflows.workflows[0]!,
            slug: "ship-order",
            currentVersion: 2,
            versions: [
              {
                version: 1,
                status: "draining",
                trigger: "event",
                createdAt: null,
                unfinished: unfinished[params.environmentId as string],
              },
              { version: 2, status: "active", trigger: "event", createdAt: null, unfinished: 0 },
            ],
          },
        ],
      }),
    ),
  ];
  const [local, production] = project.environments;
  /** What « Supprimer » reads first: no draft of it, and no file that names it. */
  const deletable = [
    http.get("*/projects/:projectId/repository/drafts/file", () =>
      HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
    ),
    http.post("*/projects/:projectId/repository/search", () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        files: [],
        total: 0,
        oldVersionColumns: [],
        permissionUses: [],
        truncated: false,
        partial: false,
        timedOut: false,
      }),
    ),
  ];

  it("is proposed for retirement once no unfinished run uses it, and « Retirer » asks its deletion (ADR 0022)", async () => {
    index = withKept;
    worker.use(...answering({ [local!.id]: 0, [production!.id]: 0 }), ...deletable);
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(elements.getByText(/peut être retiré : aucun run pas fini ne l'utilise/))
      .toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Problèmes · 1" })).toBeVisible();
    await elements.getByRole("button", { name: "Retirer" }).click();
    await expect
      .element(screen.getByRole("alertdialog", { name: "Supprimer ship-order.v1.workflow.ts ?" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Supprimer", exact: true }))
      .toBeEnabled();
    index = indexed;
  });

  // Its 4 runs were never told of, neither here nor at the commit (test of 2026-12-15, K22).
  it("says in « Supprimer » the runs its code is needed by, or the environments that do not answer (K22)", async () => {
    index = withKept;
    worker.use(
      ...answering({ [local!.id]: 1, [production!.id]: 4 }),
      ...deletable,
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        const next = KEPT.slice(path === "" ? 0 : path.length + 1).split("/");
        return HttpResponse.json({
          branch: "main",
          path,
          entries: KEPT.startsWith(path)
            ? [
                {
                  name: next[0],
                  path: path === "" ? next[0] : `${path}/${next[0]}`,
                  type: next.length > 1 ? "folder" : "file",
                  size: next.length > 1 ? null : 10,
                },
              ]
            : [],
        });
      }),
    );
    /** « Supprimer » in the menu of its row, `apps` being open from the start. */
    const askDeletion = async (page: Awaited<ReturnType<typeof renderApp>>) => {
      for (const folder of ["api", "src", "orders"]) {
        await page.getByRole("treeitem", { name: folder, exact: true }).click();
      }
      const row = page.getByRole("treeitem", { name: "ship-order.v1.workflow.ts" });
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Supprimer/ }).click();
    };
    const screen = await renderApp(editor);
    await askDeletion(screen);
    const dialog = screen.getByRole("alertdialog", {
      name: "Supprimer ship-order.v1.workflow.ts ?",
    });
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "1 run de Local et 4 runs de Production utilisent encore la v1 de ship-order : sans ce fichier, ils seront bloqués.",
      );
    await expect
      .element(dialog.getByRole("button", { name: "Supprimer quand même" }))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Garder le fichier" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await screen.unmount();

    worker.use(...answering({ [local!.id]: "down", [production!.id]: 0 }));
    const again = await renderApp(editor);
    await askDeletion(again);
    await expect
      .element(
        again.getByText(
          "L'outil ne sait pas si des runs l'utilisent encore : Local ne répond pas.",
        ),
      )
      .toBeVisible();
    await expect.element(again.getByRole("button", { name: "Annuler" })).toBeVisible();
    index = indexed;
  });

  it("says at the commit the runs left without their code, and nothing when the file only moves (K22)", async () => {
    index = withKept;
    const modulePath = "apps/api/src/orders/orders.module.ts";
    const moved = "apps/api/src/billing/ship-order.v1.workflow.ts";
    const code = `@Workflow({ slug: "ship-order", version: 1, trigger: { type: "event", event: "order.created" } })
export class ShipOrderWorkflowV1 {
  async run() {}
}
`;
    const drafts = new Map<string, { kind: string; content: string | null }>([
      [KEPT, { kind: "deleted", content: null }],
      [modulePath, { kind: "modified", content: "export class OrdersModule {}\n" }],
    ]);
    index = {
      ...withKept,
      elements: withKept.elements.map((element) =>
        element.path === KEPT && element.kind === "workflow"
          ? { ...element, modules: [modulePath] }
          : element,
      ),
    };
    const draftOf = (path: string) => ({
      branch: "main",
      path,
      content: drafts.get(path)!.content,
      encoding: "utf-8",
      base: HEAD,
      baseSha: null,
      updatedAt: "2026-12-14T10:00:00.000Z",
      savedBy: null,
    });
    worker.use(
      ...answering({ [local!.id]: 0, [production!.id]: 4 }),
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          drafts: [...drafts].map(([path, { kind }]) => ({
            path,
            kind,
            encoding: "utf-8",
            base: HEAD,
            baseSha: null,
            updatedAt: "2026-12-14T10:00:00.000Z",
            savedBy: null,
            stale: false,
            conflicted: false,
          })),
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return drafts.has(path)
          ? HttpResponse.json(draftOf(path))
          : HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 });
      }),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(dialog.getByRole("list", { name: "Runs sans leur code" }))
      .toHaveTextContent(
        "ship-order.v1.workflow.ts est supprimé, et 4 runs de Production utilisent encore la v1 de ship-order : sans ce fichier, ils seront bloqués. Pour le garder, abandonnez son changement et celui de orders.module.ts.",
      );
    await expect
      .element(dialog.getByRole("button", { name: "Valider 2 fichiers quand même" }))
      .toBeVisible();
    await screen.unmount();

    // Moved, its code is still there.
    drafts.set(moved, { kind: "added", content: code });
    const again = await renderApp(editor);
    await again.getByRole("button", { name: "Changements · 3", exact: true }).click();
    const after = again.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(after.getByRole("button", { name: "Valider 3 fichiers", exact: true }))
      .toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(after.getByRole("list", { name: "Runs sans leur code" }).query()).toBeNull();
    index = indexed;
  });

  describe("whose number is changed by hand (M6)", () => {
    const modulePath = "apps/api/src/orders/orders.module.ts";
    const coded = (head: string) => `@Workflow({
  ${head},
  trigger: { type: "event", event: "order.created" },
})
export class ShipOrderWorkflow {
  async run() {
    return 1;
  }
}
`;
    const moduleText = `import { Module } from "@nestjs/common";

import { ShipOrderWorkflow } from "#src/orders/ship-order.workflow";

@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}
`;
    const branchFiles: Record<string, string> = {
      [SHIP_ORDER]: coded(`slug: "ship-order",\n  version: 1`),
      [modulePath]: moduleText,
    };

    /** The branch has ship-order in version 1, and a draft of it says `head`. */
    const changedTo = (head: string, unfinished: Record<string, number | "down">) => {
      index = {
        ...indexed,
        elements: indexed.elements.map((element) =>
          element.path === SHIP_ORDER && element.kind === "workflow"
            ? { ...element, version: 1, modules: [modulePath] }
            : element,
        ),
        problems: [],
      };
      const drafts = new Map([[SHIP_ORDER, coded(head)]]);
      const draftOf = (path: string) => ({
        branch: "main",
        path,
        content: drafts.get(path)!,
        encoding: "utf-8",
        base: HEAD,
        baseSha: null,
        updatedAt: "2026-12-15T22:00:00.000Z",
        savedBy: null,
      });
      worker.use(
        ...answering(unfinished),
        http.get("*/projects/:projectId/repository/file", ({ request }) => {
          const path = new URL(request.url).searchParams.get("path")!;
          const content = branchFiles[path];
          return content === undefined
            ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
            : HttpResponse.json({
                branch: "main",
                path,
                sha: "a".repeat(40),
                commit: HEAD,
                size: content.length,
                encoding: "utf-8",
                content,
              });
        }),
        http.get("*/projects/:projectId/repository/drafts", () =>
          HttpResponse.json({
            branch: "main",
            head: HEAD,
            drafts: [...drafts.keys()].map((path) => ({
              path,
              kind: path in branchFiles ? "modified" : "added",
              encoding: "utf-8",
              base: HEAD,
              baseSha: null,
              updatedAt: "2026-12-15T22:00:00.000Z",
              savedBy: null,
              stale: false,
              conflicted: false,
            })),
          }),
        ),
        http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
          const path = new URL(request.url).searchParams.get("path")!;
          return drafts.has(path)
            ? HttpResponse.json(draftOf(path))
            : HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 });
        }),
        http.post("*/projects/:projectId/repository/format", async ({ request }) =>
          HttpResponse.json({ content: ((await request.json()) as { content: string }).content }),
        ),
        http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
          const body = (await request.json()) as { drafts: { path: string; content: string }[] };
          for (const draft of body.drafts) drafts.set(draft.path, draft.content);
          return HttpResponse.json({ drafts: body.drafts.map(({ path }) => draftOf(path)) });
        }),
      );
      return drafts;
    };
    /** « Changements », opened on its one draft. */
    const askCommit = async () => {
      const screen = await renderApp(editor);
      await screen.getByRole("button", { name: "Changements · 1", exact: true }).click();
      return { screen, dialog: screen.getByRole("dialog", { name: "Changements sur main" }) };
    };
    const raisedTo2 = `slug: "ship-order",\n  version: 2`;

    it("says at the commit the runs it blocks, and « Garder l'ancien code » writes it in the same commit", async () => {
      const drafts = changedTo(raisedTo2, { [local!.id]: 0, [production!.id]: 2 });
      const { dialog } = await askCommit();
      const said = dialog.getByRole("list", { name: "Runs sans leur code" });
      await expect
        .element(said)
        .toMatchTextContent(
          "ship-order.workflow.ts n'a plus la version 1, et 2 runs de Production utilisent encore la v1 de ship-order : sans son code, ils seront bloqués.",
        );
      await expect
        .element(dialog.getByRole("button", { name: "Valider 1 fichier quand même" }))
        .toBeVisible();

      await dialog
        .getByRole("button", { name: "Garder l'ancien code : version 1 de ship-order" })
        .click();

      await expect
        .element(dialog.getByRole("button", { name: "Valider 3 fichiers", exact: true }))
        .toBeEnabled();
      await expect.element(said).not.toBeInTheDocument();
      await expect
        .element(dialog.getByRole("textbox", { name: "Ce que vous avez changé" }))
        .toHaveFocus();
      const kept = "apps/api/src/orders/ship-order.v1.workflow.ts";
      // The code of the branch, its class renamed, listed beside the new one, which is not touched.
      expect(drafts.get(kept)).toBe(
        branchFiles[SHIP_ORDER]!.replace("ShipOrderWorkflow", "ShipOrderWorkflowV1"),
      );
      expect(drafts.get(modulePath)).toContain(
        "providers: [ShipOrderWorkflow, ShipOrderWorkflowV1]",
      );
      expect(drafts.get(SHIP_ORDER)).toBe(coded(raisedTo2));

      // Left out of the commit, the old code is lost again.
      await dialog.getByRole("checkbox", { name: `Valider ${kept}` }).click();
      await dialog.getByRole("checkbox", { name: `Valider ${modulePath}` }).click();
      await expect.element(said).toBeVisible();
      index = indexed;
    });

    it("says the environments that do not answer, and nothing once no run uses it", async () => {
      changedTo(raisedTo2, { [local!.id]: "down", [production!.id]: 0 });
      const { screen, dialog } = await askCommit();
      await expect
        .element(dialog.getByRole("list", { name: "Runs que l'outil ne peut pas lire" }))
        .toMatchTextContent(
          "ship-order.workflow.ts n'a plus la version 1 de ship-order. L'outil ne sait pas si des runs l'utilisent encore : Local ne répond pas.",
        );
      await expect
        .element(dialog.getByRole("button", { name: /^Garder l'ancien code/ }))
        .toBeVisible();
      await expect
        .element(dialog.getByRole("button", { name: "Valider 1 fichier", exact: true }))
        .toBeVisible();
      await screen.unmount();

      changedTo(raisedTo2, { [local!.id]: 0, [production!.id]: 0 });
      const again = await askCommit();
      await expect
        .element(again.dialog.getByRole("button", { name: "Valider 1 fichier", exact: true }))
        .toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(
        again.dialog.getByRole("button", { name: /^Garder l'ancien code/ }).query(),
      ).toBeNull();
      index = indexed;
    });

    it("says the runs of a slug that changes, which only giving the change up keeps", async () => {
      changedTo(`slug: "send-order",\n  version: 1`, { [local!.id]: 1, [production!.id]: 0 });
      const { dialog } = await askCommit();
      await expect
        .element(dialog.getByRole("list", { name: "Runs sans leur code" }))
        .toHaveTextContent(
          "ship-order.workflow.ts n'a plus la version 1, et 1 run de Local utilise encore la v1 de ship-order : sans son code, il sera bloqué. Pour la garder, abandonnez son changement.",
        );
      expect(dialog.getByRole("button", { name: /^Garder l'ancien code/ }).query()).toBeNull();
      index = indexed;
    });
  });

  it("drains while runs use it, and waits for an environment that does not answer", async () => {
    index = withKept;
    worker.use(...answering({ [local!.id]: 0, [production!.id]: 2 }));
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });
    await expect.element(elements.getByRole("heading", { name: "Workflows · 3" })).toBeVisible();
    await expect
      .element(elements.getByRole("heading", { name: /^Problèmes/ }))
      .not.toBeInTheDocument();
    await screen.unmount();

    worker.use(...answering({ [local!.id]: "down", [production!.id]: 0 }));
    const again = await renderApp(editor);
    await expect
      .element(
        again
          .getByRole("region", { name: "Éléments" })
          .getByText(/pourra peut-être être retiré : Local ne répond pas/),
      )
      .toBeVisible();
    await expect.element(again.getByRole("button", { name: "Retirer" })).not.toBeInTheDocument();
    index = indexed;
  });
});

describe("the version broken without a new one, said in plain words (ADR 0022)", () => {
  const path = "apps/api/src/orders/pack-order.workflow.ts";
  const reason = said("change.step.removed", { name: "label" });
  const withProblem: ElementIndex = {
    ...indexed,
    elements: [
      ...indexed.elements,
      {
        kind: "workflow",
        path,
        at: at(3),
        declaredAs: "PackOrderWorkflow",
        slug: "pack-order",
        version: 1,
        trigger: { type: "event", event: "order.paid" },
        emits: [],
        waits: [],
        modules: ["apps/api/src/orders/orders.module.ts"],
      },
    ],
    problems: [
      {
        severity: "error",
        code: "breaking-without-version",
        ...said("problem.breaking", {
          name: "pack-order",
          reasons: reason.message,
          commit: "5555555",
          kept: 1,
          file: "pack-order.v1.workflow.ts",
          version: 2,
        }),
        reasons: [reason],
        path,
        at: at(3),
        since: "5".repeat(40),
      },
    ],
  };
  /** Every environment up, with `unfinished` runs of pack-order on its version 1. */
  const answering = (unfinished: number) => [
    http.get("*/projects/:projectId/environments/:environmentId/health", () =>
      HttpResponse.json({ ...health, environment: { ...health.environment, revision: 14 } }),
    ),
    http.get("*/projects/:projectId/environments/:environmentId/workflows", () =>
      HttpResponse.json({
        workflows: [
          {
            ...workflows.workflows[0]!,
            slug: "pack-order",
            currentVersion: 1,
            versions: [
              { version: 1, status: "active", trigger: "event", createdAt: null, unfinished },
            ],
          },
        ],
      }),
    ),
  ];

  it("says the runs at risk, with their number by environment, and the button comes under the text", async () => {
    index = withProblem;
    worker.use(...answering(3));
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(elements.getByText("pack-order ne peut plus reprendre ses exécutions en cours."))
      .toBeVisible();
    await expect
      .element(elements.getByText(/3 exécutions commencées avant \(sur .+\) seraient bloquées\./))
      .toBeVisible();
    const button = elements.getByRole("button", { name: "Créer la version 2" });
    const text = elements.getByText("pack-order ne peut plus reprendre ses exécutions en cours.");
    // Under the text, never at its side.
    expect(button.element().getBoundingClientRect().top).toBeGreaterThan(
      text.element().getBoundingClientRect().bottom,
    );
    index = indexed;
  });

  it("says that none is under way, and still advises the version, once every environment answered", async () => {
    index = withProblem;
    worker.use(...answering(0));
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(
        elements.getByText(
          "Aucune exécution de pack-order n'est en cours, mais son code n'est plus compatible avec la version 1.",
        ),
      )
      .toBeVisible();
    await expect
      .element(elements.getByText(/Créez la version 2 avant le prochain déploiement/))
      .toBeVisible();
    index = indexed;
  });

  it("claims no run count while an environment does not answer", async () => {
    index = withProblem;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json({ statusCode: 503, message: "Down" }, { status: 503 }),
      ),
    );
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(
        elements.getByText(
          "Les exécutions de pack-order commencées avant ne pourraient plus reprendre.",
        ),
      )
      .toBeVisible();
    index = indexed;
  });

  it("offers « Créer la version 2 » in the list of the problems, under the text", async () => {
    index = withProblem;
    worker.use(...answering(3));
    const screen = await renderApp(editor);

    await screen.getByRole("button", { name: /^Alertes et erreurs :/ }).click();
    const dialog = screen.getByRole("dialog", { name: "Alertes et erreurs" });
    await expect
      .element(dialog.getByText("pack-order ne peut plus reprendre ses exécutions en cours."))
      .toBeVisible();
    const button = dialog.getByRole("button", { name: "Créer la version 2" });
    await expect.element(button).toBeVisible();
    const text = dialog.getByText("pack-order ne peut plus reprendre ses exécutions en cours.");
    expect(button.element().getBoundingClientRect().top).toBeGreaterThan(
      text.element().getBoundingClientRect().bottom,
    );
    index = indexed;
  });
});
