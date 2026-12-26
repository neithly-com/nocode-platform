import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { health, linkedRepository, project, workflows } from "#src/test-fixtures";
import { mockApi, openProblems, renderApp } from "#src/testing";

// The messages of the list of problems said in parts, and the two fixes it offers beside them: a
// step put in a Transaction, a route declared before the one that takes its requests (#1637).

const HEAD = "4e1f0c2d3b5a69788796a5b4c3d2e1f001234567";
const AT = { from: 0, to: 10, line: 1, endLine: 1 };
const FLOW = "apps/api/src/rentals/workflows/book.workflow.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
const ENGINE = "packages/workflow/src/index.ts";

const BOOK = `import { Inject } from "@nestjs/common";
import { bookingsTable, type Db } from "@repo/db";
import { Step } from "@repo/workflow";
import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

const bookInput = z.object({ equipment_id: z.uuid() });

@Workflow({
  slug: "book",
  name: "Réserver",
  trigger: { type: "event", event: "rental.requested" },
  input: bookInput,
})
export class BookWorkflow implements WorkflowRun {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: z.output<typeof bookInput>) {
    await this.save(input.equipment_id);
  }

  @Step()
  async save(id: string) {
    await this.db.insert(bookingsTable).values({ equipment_id: id });
  }
}
`;

const ORDERS = `import { Controller, Get } from "@nestjs/common";

@Controller("orders")
export class OrdersController {
  @Get(":id")
  async one() {
    return null;
  }

  @Get("new")
  async form() {
    return null;
  }
}
`;

const ELEMENTS = [
  {
    kind: "table",
    path: "packages/db/src/tables/bookings.table.ts",
    at: AT,
    declaredAs: "bookingsTable",
    name: "bookings",
    columns: [{ name: "equipment_id", type: "uuid", at: AT }],
  },
  {
    kind: "event",
    path: "apps/api/src/rentals/events/requested.event.ts",
    at: AT,
    declaredAs: "requestedEvent",
    name: "rental.requested",
    fields: ["equipment_id"],
    schema: { fields: [{ name: "equipment_id", type: "text", code: "z.uuid()", at: AT }] },
  },
];

const repository: Repository = linkedRepository;
const files: Record<string, string> = {
  [FLOW]: BOOK,
  [CONTROLLER]: ORDERS,
  [ENGINE]: 'export { lock, Step, transaction } from "./steps";',
};
/** What the editor saved as drafts, by path. */
let saved: Map<string, string>;
let text: string;
/** The unfinished runs of book on its version 1, by environment; an environment that is down says nothing. */
let unfinished: Record<string, number | "down">;
/** The environments that answered the check of their health. */
let checked: number;

beforeEach(() => {
  checked = 0;
  unfinished = Object.fromEntries(project.environments.map(({ id }) => [id, "down"]));
  saved = new Map();
  text = "";
  setPreferences({ editorView: "code" });
});

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    saved.set(body.path, body.content);
    return HttpResponse.json({
      branch: "main",
      path: body.path,
      content: body.content,
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-12-24T10:00:00.000Z",
    });
  }),
  http.get("*/projects/:projectId/repository/drafts/file", () =>
    HttpResponse.json({ problem: "not_found" }, { status: 404 }),
  ),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const { content } = (await request.json()) as { content: string };
    text = content;
    return HttpResponse.json({ content });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [
        {
          severity: "error",
          code: "column-gone-for-old-version",
          key: "problem.columnGone",
          values: { name: "book", column: "note", table: "bookings", version: 1 },
          message: "The column note of bookings no longer exists.",
          path: "apps/api/src/rentals/workflows/other.workflow.ts",
        },
        {
          severity: "warning",
          code: "route-may-be-captured",
          key: "problem.routeMaybeCaptured",
          values: { route: "GET /orders/new", other: "GET /:id", file: "root.controller.ts" },
          message: "The route GET /orders/new may never receive a request.",
          path: "apps/api/src/orders/other.controller.ts",
        },
        {
          severity: "error",
          code: "route-captured",
          key: "problem.routeCaptured",
          values: { route: "GET /orders/new", other: "GET /orders/:id" },
          message: "The route GET /orders/new never receives a request.",
          path: CONTROLLER,
          at: { from: 150, to: 200, line: 10, endLine: 13 },
        },
      ],
      elements: ELEMENTS,
    }),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) => {
    checked += 1;
    return unfinished[params.environmentId as string] === "down"
      ? HttpResponse.json({ statusCode: 503, message: "Down" }, { status: 503 })
      : HttpResponse.json({ ...health, environment: { ...health.environment, revision: 14 } });
  }),
  http.get("*/projects/:projectId/environments/:environmentId/workflows", ({ params }) =>
    HttpResponse.json({
      workflows: [
        {
          ...workflows.workflows[0]!,
          slug: "book",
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
  // The last checks of the branch, which the checks of an extension failed (ADR 0092).
  http.get("*/projects/:projectId/repository/jobs", () =>
    HttpResponse.json({
      jobs: [
        {
          id: "0198f0b2-0000-7000-8000-0000000000c2",
          kind: "checks",
          branch: "main",
          commit: HEAD,
          status: "failed",
          createdAt: "2026-12-24T10:00:00.000Z",
          startedAt: "2026-12-24T10:00:00.000Z",
          endedAt: "2026-12-24T10:01:00.000Z",
          steps: [],
          problems: [
            {
              file: "packages/neithly-com--permissions/data/permissions.json",
              path: "rules.orders.r_ghost",
              message: "A rule names the role r_ghost, which the file does not have.",
            },
          ],
        },
      ],
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", () =>
    HttpResponse.json({ branch: "main", path: "", entries: [] }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path] ?? "";
    return HttpResponse.json({
      branch: "main",
      path,
      commit: HEAD,
      sha: "a".repeat(40),
      size: content.length,
      encoding: "utf-8",
      content,
    });
  }),
);

const SOON = { timeout: 5000 };
const open = (path: string) =>
  renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });

describe("a step that a restart would do twice", () => {
  it("says it in parts, and puts the step in a Transaction from the button under them", async () => {
    const screen = await open(FLOW);
    const list = await openProblems(screen);
    await expect
      .element(list.getByText("Une coupure juste après « save » ajouterait la ligne deux fois."))
      .toBeVisible();
    await expect.element(list.getByText("Au redémarrage, l'étape est refaite.")).toBeVisible();
    await list.getByRole("button", { name: "Mettre l'étape dans une Transaction" }).click();

    await expect
      .poll(() => text, SOON)
      .toMatch(
        /await transaction\("save-transaction", async \(\) => \{\n\s+await this\.save\(input\.equipment_id\);/,
      );
  });
});

describe("a route that another takes the requests of", () => {
  it("is declared before it from the button, in the list as in the file", async () => {
    const screen = await open(CONTROLLER);
    const list = await openProblems(screen);
    await expect
      .element(list.getByText("La route GET /orders/new ne recevra jamais de requête."))
      .toBeVisible();
    await list.getByRole("button", { name: "Mettre GET /orders/new avant" }).click();

    await expect
      .poll(() => saved.get(CONTROLLER) ?? text, SOON)
      .toMatch(/@Get\("new"\)\n\s+async form\(\) \{[^}]*\}\n\n\s+@Get\(":id"\)/);
  });
});

describe("the problems the checks of an extension found", () => {
  it("are in the list with the others, under their file", async () => {
    const screen = await open(FLOW);
    const list = await openProblems(screen);
    await expect
      .element(list.getByText("A rule names the role r_ghost, which the file does not have."))
      .toBeVisible();
    await expect.element(list.getByText("rules.orders.r_ghost")).toBeVisible();
  });
});

describe("the other messages said in parts", () => {
  it("name what is at risk first, then why, what to do, and no button where there is none", async () => {
    const screen = await open(FLOW);
    const list = await openProblems(screen);

    await expect
      .element(
        list.getByText(
          "Des exécutions de book vont échouer : la colonne note de bookings n'existe plus.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        list.getByText(
          "Remettez la colonne, ou retirez la version 1 quand plus aucune exécution ne l'utilise.",
        ),
      )
      .toBeVisible();
    await expect
      .element(list.getByText("La route GET /orders/new peut ne jamais recevoir de requête."))
      .toBeVisible();
    // Only the two mendable ones have a button.
    // Waited for, not read at once: the buttons are drawn a moment after the text under which they
    // stand, and under the load of the CI one of them was not there yet (merge queue of #1875).
    await expect
      .poll(() => list.getByRole("button", { name: /^Mettre / }).elements().length, SOON)
      .toBe(2);
  });
});

describe("the runs a missing column puts at risk", () => {
  const COLUMN =
    "La version 1 l'utilise encore, et ses exécutions pas finies seraient bloquées à cette étape.";

  it("counts them once the environments said it", async () => {
    const [local, production] = project.environments;
    unfinished = { [local!.id]: 3, [production!.id]: 0 };
    const screen = await open(FLOW);
    const list = await openProblems(screen);
    await expect.element(list.getByText(COLUMN)).toBeVisible();
    await expect
      .element(list.getByText(/^En cours sur cette version : 3 exécutions commencées avant/))
      .toBeVisible();
  });

  it("says none only when every environment said it", async () => {
    const [local, production] = project.environments;
    unfinished = { [local!.id]: 0, [production!.id]: 0 };
    const screen = await open(FLOW);
    const list = await openProblems(screen);
    await expect
      .element(
        list.getByText(
          "Aucune exécution n'est en cours sur la version 1 : vous pouvez la retirer.",
        ),
      )
      .toBeVisible();
  });

  it("says no number, and not « none », while an environment does not answer", async () => {
    const [local, production] = project.environments;
    unfinished = { [local!.id]: 0, [production!.id]: "down" };
    const screen = await open(FLOW);
    const list = await openProblems(screen);
    await expect.element(list.getByText(COLUMN)).toBeVisible();
    // Both environments have answered, one of them that it is down.
    await expect.poll(() => checked, SOON).toBeGreaterThanOrEqual(2);
    await expect.element(list.getByText(/Aucune exécution n'est en cours/)).not.toBeInTheDocument();
    await expect.element(list.getByText(/^En cours sur cette version/)).not.toBeInTheDocument();
  });
});
