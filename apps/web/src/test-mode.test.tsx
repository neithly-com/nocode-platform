import "./styles.css";
import type { AdminApp } from "@repo/schemas";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getListProjectsQueryKey,
  getReadDevQueryKey,
  getReadEnvironmentPlanQueryKey,
} from "#src/api/generated/api";
import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type {
  AdminMeta,
  AdminRun,
  ElementIndex,
  Project,
  Repository,
} from "#src/api/generated/api.schemas";
import { forgetLocal } from "#src/lib/local/relay";
import { POLL_MS } from "#src/lib/polling";
import { PREFERENCES_KEY } from "#src/lib/preferences";
import { PROBLEM } from "#src/lib/runs/runs";
import { testFailure } from "#src/lib/runs/test-mode";
import {
  engine,
  LOCAL,
  linkedRepository,
  MAIN_API,
  meta,
  PROJECT,
  project,
  run,
  workflows,
} from "#src/test-fixtures";
import { mockApi, pick, pollingClock, renderApp } from "#src/testing";

const KEY = "a-local-admin-key-of-forty-characters-xx";
const ADMIN = "http://localhost:3000/admin/v1";

/** Boutique, whose Local is read by this browser at http://localhost:3000. */
const boutique: Project = {
  ...project,
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          readByBrowser: true,
          deployments: [
            {
              applicationId: MAIN_API,
              url: "http://localhost:3000",
              connected: true,
              keySetAt: null,
            },
          ],
        }
      : environment,
  ),
};

const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: "a".repeat(40) }] },
};

/** The API of Local: a workflow started by an event, one by a route, and its events. */
const app: AdminApp = {
  id: "api",
  port: 3000,
  serves: { root: true, modules: [] },
  workflows: [
    {
      slug: "ship-order",
      name: "Expédier",
      version: 1,
      inRequest: false,
      versions: [
        { version: 1, trigger: { type: "event", event: "order.created" }, emits: [], waits: [] },
      ],
    },
    {
      slug: "create-order",
      name: "Créer une commande",
      version: 1,
      inRequest: true,
      versions: [
        {
          version: 1,
          trigger: { type: "http", method: "POST", path: "/orders" },
          emits: [],
          waits: [],
        },
      ],
    },
  ],
  events: [{ name: "order.created", label: "Commande créée" }],
};

/** Local in development: its test mode is open. */
const localMeta: AdminMeta = {
  ...meta,
  revision: 5,
  features: [...meta.features, "meta.app", "app", "test"],
  app: { id: "api" },
  test: true,
};

const DEV = "0198f0b2-0000-7000-8000-0000000000d1";

/** Boutique with its Dev, which the executor runs: the environment of the console by default. */
const withDev: Project = {
  ...boutique,
  environments: [
    ...boutique.environments,
    {
      id: DEV,
      slug: "dev",
      name: "Dev",
      icon: null,
      color: null,
      branch: "dev",
      protected: false,
      deployedByTool: true,
      readByBrowser: false,
      createdAt: "2026-11-10T09:02:00.000Z",
      deployments: [
        {
          applicationId: MAIN_API,
          url: "http://127.0.0.1:41000",
          connected: true,
          keySetAt: "2026-11-10T09:02:00.000Z",
        },
      ],
    },
  ],
};

/**
 * The environment of the console the next page opens on: the last one visited in Boutique; and
 * the last one with a test mode, when one was.
 */
function lastVisited(environment: string, tested?: string) {
  localStorage.setItem(
    PREFERENCES_KEY,
    JSON.stringify({
      lastPlace: { project: "boutique", environment },
      ...(tested && { lastTested: { project: "boutique", environment: tested } }),
    }),
  );
}

const sleeping: AdminRun = { ...run, workflow: "ship-order", status: "sleeping" };

/** The index of the branch the editor reads: no element, unless a test gives some. */
let indexed: ElementIndex;
const noElement: ElementIndex = {
  branch: "main",
  head: "a".repeat(40),
  elements: [],
  problems: [],
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
};

const at = { from: 0, to: 10, line: 1, endLine: 1 };
const CREATE_ORDER = "apps/api/src/workflows/create-order.workflow.ts";

/** The code of Boutique, as the index reads it: its two workflows, and its event with its schema. */
const boutiqueCode: ElementIndex = {
  ...noElement,
  elements: [
    {
      kind: "workflow",
      path: "apps/api/src/workflows/ship-order.workflow.ts",
      at,
      slug: "ship-order",
      version: 1,
      trigger: { type: "event", event: "order.created" },
      emits: [],
      waits: [],
    },
    {
      kind: "workflow",
      path: CREATE_ORDER,
      at,
      slug: "create-order",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/orders" },
      emits: [],
      waits: [],
    },
    {
      kind: "event",
      path: "apps/api/src/events/order-created.event.ts",
      at,
      name: "order.created",
      fields: ["order_id", "quantity", "note", "paid", "status", "lines"],
      schema: {
        fields: [
          { name: "order_id", type: "text", format: "uuid", code: "z.uuid()", at },
          {
            name: "quantity",
            type: "number",
            int: true,
            min: { value: 0, exclusive: true },
            code: "z.int().positive()",
            at,
          },
          { name: "note", type: "text", optional: true, code: "z.string().optional()", at },
          { name: "paid", type: "boolean", code: "z.boolean()", at },
          {
            name: "status",
            type: "enum",
            values: ["new", "paid"],
            code: 'z.enum(["new", "paid"])',
            at,
          },
          { name: "lines", type: "object", array: true, code: "z.array(z.object({ … }))", at },
          { name: "sku", parent: "lines[]", type: "text", code: "z.string()", at },
        ],
      },
    },
  ],
};

/** The app Local describes now: `app`, unless a test changes it. */
let served: AdminApp = app;

/** What Local was asked by the test mode, and what the tool was asked of Local: never anything. */
let asked: { method: string; path: string; body: unknown }[] = [];
let toTool: string[] = [];
let emissions: {
  id: string;
  seq: number;
  event: string;
  payload: unknown;
  sourceRunId: string | null;
}[] = [];

const emission = (
  id: string,
  seq: number,
  payload: unknown,
  sourceRunId: string | null = null,
) => ({
  id,
  seq,
  event: "order.created",
  payload,
  sourceRunId,
  sourceStepKey: null,
  createdAt: "2026-11-10T11:00:00.000Z",
  dispatchedAt: "2026-11-10T11:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/tree", () => HttpResponse.json({ entries: [] })),
  http.get("*/projects/:projectId/repository/drafts", () => HttpResponse.json({ drafts: [] })),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(indexed)),
  http.get(`*/projects/:projectId/environments/${LOCAL}/*`, ({ request }) => {
    toTool.push(new URL(request.url).pathname);
    return HttpResponse.json({ statusCode: 409 }, { status: 409 });
  }),
  http.all(`${ADMIN}/test/*`, async ({ request }) => {
    const url = new URL(request.url);
    const path = url.pathname.slice(`/admin/v1/test/`.length);
    const body = request.method === "GET" ? undefined : await request.json().catch(() => undefined);
    asked.push({ method: request.method, path, body });
    if (path === "events" && request.method === "GET") {
      return HttpResponse.json({ emissions, last: emissions.at(-1)?.seq ?? null });
    }
    if (path === "events") {
      const sent = emission(
        "0198f0b2-0000-7000-8000-0000000000e9",
        9,
        (body as { payload: unknown }).payload,
      );
      emissions = [...emissions, sent];
      return HttpResponse.json({ id: sent.id }, { status: 201 });
    }
    if (path === "request") {
      return HttpResponse.json({
        status: 201,
        contentType: "application/json; charset=utf-8",
        body: '{"id":"order-1"}',
        oldVersionColumns: [],
        permissionUses: [],
        truncated: false,
        ms: 12,
      });
    }
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(`${ADMIN}/*`, ({ request }) => {
    const path = new URL(request.url).pathname.slice("/admin/v1/".length);
    if (request.headers.get("authorization") !== `Bearer ${KEY}`) {
      return HttpResponse.json({ statusCode: 401 }, { status: 401 });
    }
    if (path === "meta") return HttpResponse.json(localMeta);
    if (path === "app") return HttpResponse.json(served);
    if (path === "workflows") return HttpResponse.json(workflows);
    if (path === "engine") return HttpResponse.json(engine);
    if (path === "runs") return HttpResponse.json({ runs: [sleeping], next: null });
    if (path === `runs/${sleeping.id}`) return HttpResponse.json(sleeping);
    return HttpResponse.json({ statusCode: 404 }, { status: 404 });
  }),
  http.get("http://localhost:3000/swagger-json", () =>
    HttpResponse.json({
      openapi: "3.1.0",
      paths: {
        "/orders": {
          post: {
            operationId: "createOrder",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { quantity: { type: "integer", example: 2 } },
                  },
                },
              },
            },
            responses: { "201": { description: "Créée" } },
          },
        },
      },
    }),
  ),
);

const page = "/projects/boutique/editor?test=true";

beforeEach(() => {
  served = app;
  indexed = noElement;
  asked = [];
  toTool = [];
  emissions = [
    emission("0198f0b2-0000-7000-8000-0000000000e1", 1, { order_id: "o-1", quantity: 3 }),
  ];
  localStorage.clear();
  forgetLocal();
});

describe("the test mode of the editor", () => {
  // Production has none: a visit to it turned the test mode to it, which then said so (first pass
  // of the staging test of 2026-12-13). The test mode keeps the environment tested last.
  it("keeps the environment tested last while the console shows Production, which has none", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    lastVisited("production", "local");
    const screen = await renderApp(page, { keepPreferences: true });
    await expect.element(screen.getByText("Mode test · Local")).toBeVisible();
    await expect
      .element(screen.getByText(/Production n'a pas de mode test/))
      .not.toBeInTheDocument();
    await expect
      .poll(() => asked.some((call) => call.path === "events" && call.method === "GET"))
      .toBe(true);
  });

  it("widens the panel to launch and inspect by its edge, and keeps that width (#476)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    const panel = screen.getByRole("complementary", { name: "Lancer et inspecter" });
    await expect.element(panel).toBeVisible();
    const width = () => panel.element().parentElement!.getBoundingClientRect().width;
    const own = width();

    screen.getByRole("separator", { name: "Largeur du panneau" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => Math.abs(width() - own - 16)).toBeLessThanOrEqual(1);
    await screen.unmount();

    const next = await renderApp(page, { keepPreferences: true });
    const again = next.getByRole("complementary", { name: "Lancer et inspecter" });
    await expect.element(again).toBeVisible();
    expect(
      Math.abs(again.element().parentElement!.getBoundingClientRect().width - own - 16),
    ).toBeLessThanOrEqual(1);
  });

  it("sends to the dashboard of Local to start it, until this page has its key", async () => {
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("link", { name: "Démarrer votre projet local" }))
      .toBeVisible();
  });

  it("says, centred, that the test mode of Local is not open when Local runs without it", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(http.get(`${ADMIN}/meta`, () => HttpResponse.json({ ...localMeta, test: false })));
    const screen = await renderApp(page);
    await expect
      .element(screen.getByText(/^Le mode test n'est pas ouvert dans Local : lancez le projet/))
      .toBeVisible();
    // Its routes are never called.
    expect(asked).toEqual([]);
  });

  it("emits the event of a workflow, from the payload of its last emission, and says it sent it", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    // Local answers: the state of the project says so, in the header.
    await expect
      .element(
        screen
          .getByRole("group", { name: "État du projet" })
          .getByRole("link", { name: "Local : connecté" }),
      )
      .toBeVisible();

    const field = screen.getByLabelText("Charge utile de order.created");
    await expect
      .element(field)
      .toHaveValue(JSON.stringify({ order_id: "o-1", quantity: 3 }, null, 2));
    await field.fill('{ "order_id": "o-2", "quantity": 1 }');
    await screen.getByRole("button", { name: "Émettre order.created" }).click();

    await expect
      .poll(() => asked.find((call) => call.path === "events" && call.method === "POST")?.body)
      .toEqual({ event: "order.created", payload: { order_id: "o-2", quantity: 1 } });
    // The runs are shown first in the dock; the events are one tab away.
    await screen.getByRole("tab", { name: /^Événements/ }).click();
    await expect.element(screen.getByRole("cell", { name: "envoyé par vous" })).toBeVisible();
    expect(toTool).toEqual([]);
  });

  it("shows the payload of the first emission once it comes, and says so only then", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    emissions = [];
    const clock = pollingClock();
    const screen = await renderApp(page);
    const field = screen.getByLabelText("Charge utile de order.created");
    await expect.element(field).toHaveValue("{}");
    await expect
      .element(field)
      .toHaveAccessibleDescription("Le schéma de l'événement le vérifie à l'envoi.");

    emissions = [
      emission("0198f0b2-0000-7000-8000-0000000000e1", 1, { order_id: "o-1", quantity: 3 }),
    ];
    await clock.until(
      () => (field.element() as HTMLTextAreaElement).value.includes("o-1"),
      POLL_MS.run,
    );
    await expect
      .element(field)
      .toHaveValue(JSON.stringify({ order_id: "o-1", quantity: 3 }, null, 2));
    await expect
      .element(field)
      .toHaveAccessibleDescription("Repris de la dernière émission de order.created.");

    // Typed, the field keeps what is typed, and says no more that it comes from an emission.
    await field.fill('{ "order_id": "o-2" }');
    await expect
      .element(field)
      .toHaveAccessibleDescription("Le schéma de l'événement le vérifie à l'envoi.");
  });

  it("emits the payload of the last emission as the field shows it, null included", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    emissions = [emission("0198f0b2-0000-7000-8000-0000000000e1", 1, null)];
    const screen = await renderApp(page);
    const field = screen.getByLabelText("Charge utile de order.created");
    await expect.element(field).toHaveValue("null");
    await expect
      .element(field)
      .toHaveAccessibleDescription("Repris de la dernière émission de order.created.");
    await screen.getByRole("button", { name: "Émettre order.created" }).click();

    await expect
      .poll(() => asked.find((call) => call.path === "events" && call.method === "POST")?.body)
      .toEqual({ event: "order.created", payload: null });
  });

  it("keeps nothing typed for the event of a workflow once Local starts it otherwise", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await screen.getByLabelText("Charge utile de order.created").fill('{ "order_id": "o-2" }');

    served = {
      ...app,
      workflows: app.workflows.map((workflow) =>
        workflow.slug === "ship-order"
          ? {
              ...workflow,
              versions: [{ version: 1, trigger: { type: "manual" }, emits: [], waits: [] }],
            }
          : workflow,
      ),
    };
    // This browser keeps what Local described a minute: forgotten, it is read again, once the
    // environments it reads are known again.
    forgetLocal();
    await screen.queryClient.refetchQueries({ queryKey: getListProjectsQueryKey() });
    await screen.queryClient.invalidateQueries({
      queryKey: getReadEnvironmentPlanQueryKey(PROJECT, LOCAL),
    });
    await expect.element(screen.getByLabelText("Entrée (JSON)")).toHaveValue("{}");
    expect(toTool).toEqual([]);
  });

  it("keeps the runs, the events and the logs in one block, and sizes it from its edge", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    const tools = screen.getByRole("region", { name: "Outils du mode test" });

    await expect.element(tools.getByRole("tab", { name: /^Runs/ })).toBeVisible();
    await expect.element(tools.getByRole("tab", { name: /^Événements/ })).toBeVisible();
    await expect.element(tools.getByRole("tab", { name: "Journaux" })).toBeVisible();
    await expect.element(tools.getByRole("navigation", { name: "Derniers runs" })).toBeVisible();

    const edge = tools.getByRole("separator", { name: "Hauteur des outils" });
    edge.element().focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect
      .poll(() => Number(edge.element().getAttribute("aria-valuenow")))
      .toBeGreaterThan(224);
    edge.element().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await expect.element(edge).toHaveAttribute("aria-valuenow", "224");
  });

  it("says the emissions of Local could not be read, when it answers something else", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(http.get(`${ADMIN}/test/events`, () => HttpResponse.json({ nothing: true })));
    const screen = await renderApp(page);
    await screen.getByRole("tab", { name: /^Événements/ }).click();
    await expect
      .element(screen.getByText("Les émissions de Local n'ont pas pu se lire."))
      .toBeVisible();
  });

  it("follows no redirect of Local, which could take the key elsewhere, and says so", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const elsewhere: string[] = [];
    worker.use(
      http.post(
        `${ADMIN}/test/events`,
        () =>
          new HttpResponse(null, {
            status: 302,
            headers: { location: "http://elsewhere.localhost:4000/collect" },
          }),
      ),
      http.all("http://elsewhere.localhost:4000/*", ({ request }) => {
        elsewhere.push(`${request.method} ${request.url}`);
        return HttpResponse.json({ id: "0198f0b2-0000-7000-8000-0000000000e9" }, { status: 201 });
      }),
    );
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Émettre order.created" }).click();

    await expect
      .element(screen.getByText(/par une redirection, que le mode test ne suit pas/))
      .toBeVisible();
    expect(elsewhere).toEqual([]);
  });

  it("says the runs of Local could not be read, never that it has none", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(http.get(`${ADMIN}/runs`, () => HttpResponse.error()));
    const screen = await renderApp(page);
    const recent = screen.getByRole("navigation", { name: "Derniers runs" });
    await expect.element(recent.getByText(PROBLEM.unreachable)).toBeVisible();
    await expect.element(recent.getByText(/Aucun run dans Local/)).not.toBeInTheDocument();
  });

  it("says the runs of Local load while they do, never that it has none", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    // Held until the test ends: a read left pending would keep the worker from stopping.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get(`${ADMIN}/runs`, async () => {
        await held;
        return HttpResponse.json({ runs: [], next: null });
      }),
    );
    const screen = await renderApp(page);
    const recent = screen.getByRole("navigation", { name: "Derniers runs" });
    // Loading fades in: it is there before it is visible.
    await expect.element(recent.getByText("Chargement des runs…")).toBeInTheDocument();
    await expect.element(recent.getByText(/Aucun run dans Local/)).not.toBeInTheDocument();
  });

  it("keeps the runs of Local when a later read fails, and says they are shown as they were", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const clock = pollingClock();
    const screen = await renderApp(page);
    const recent = screen.getByRole("navigation", { name: "Derniers runs" });
    await expect.element(recent.getByRole("button", { name: /ship-order/ })).toBeVisible();

    worker.use(http.get(`${ADMIN}/runs`, () => HttpResponse.error()));
    // The notice goes on with why: its first sentence is matched alone.
    const stale = /Les runs n'ont pas pu être relus : ils sont montrés tels qu'ils étaient\./;
    await clock.until(() => recent.getByText(stale).query() !== null, POLL_MS.run);
    await expect.element(recent.getByText(stale)).toBeVisible();
    await expect.element(recent.getByRole("button", { name: /ship-order/ })).toBeVisible();
  });

  it("refuses JSON that is none before it sends anything", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    const field = screen.getByLabelText("Charge utile de order.created");
    await field.fill("{ order_id: ");
    await expect.element(screen.getByText(/Ce n'est pas du JSON/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Émettre order.created" }))
      .toBeDisabled();
  });

  // « Ce n'est pas du JSON : Expected property name or '}' in JSON at position 2 (line 1 column
  // 3) », half in English (test of 2026-12-13).
  it("says where typed JSON stops being JSON, in French", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    const field = screen.getByLabelText("Charge utile de order.created");
    await field.fill("{ order_id: ");
    await expect
      .element(
        screen.getByText("Ce n'est pas du JSON valide : il ne se lit plus ligne 1, colonne 3."),
      )
      .toBeVisible();

    await field.fill('{ "order_id": "o-1"');
    await expect.element(screen.getByText(/il s'arrête avant la fin/)).toBeVisible();
    expect(screen.getByText(/JSON at position|end of JSON/).elements()).toEqual([]);
  });

  // A workflow run in its request left no run, and nothing said so (test of 2026-12-13).
  it("says a workflow that answers in its request leaves no run, and an answer with no body", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(
      http.get(`${ADMIN}/runs`, () => HttpResponse.json({ runs: [], next: null })),
      http.post(`${ADMIN}/test/request`, () =>
        HttpResponse.json({ status: 201, contentType: null, body: "", truncated: false, ms: 72 }),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByText(/Un workflow qui répond dans la requête n'en laisse pas/))
      .toBeVisible();
    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    await expect
      .element(screen.getByText(/il ne laisse pas de run, seule sa réponse s'affiche ici/))
      .toBeVisible();
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();

    await expect.element(screen.getByText("HTTP 201")).toBeVisible();
    await expect.element(screen.getByText("Réponse sans corps.")).toBeVisible();
  });

  // 499 reads of the runs and the emissions in a few minutes, the tab only open (test of
  // 2026-12-13).
  it("reads the runs at the pace of a run only while one moves", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    let reads = 0;
    let moving = false;
    worker.use(
      http.get(`${ADMIN}/runs`, () => {
        reads += 1;
        return HttpResponse.json({ runs: [moving ? sleeping : run], next: null });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const recent = screen.getByRole("navigation", { name: "Derniers runs" });
    await expect.element(recent.getByRole("button", { name: /fulfill-order/ })).toBeVisible();

    // Every run finished: 8 s go by without a read.
    const idle = reads;
    clock.advance(POLL_MS.environment - 2000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reads).toBe(idle);
    clock.advance(2000);
    await expect.poll(() => reads).toBe(idle + 1);

    // A run moves: read again every 2 s.
    moving = true;
    clock.advance(POLL_MS.environment);
    await expect.element(recent.getByRole("button", { name: /ship-order/ })).toBeVisible();
    const before = reads;
    clock.advance(POLL_MS.run);
    await expect.poll(() => reads).toBe(before + 1);
  });

  it("sends a request to the route of a workflow, with the example of its OpenAPI, and shows the answer", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    await expect
      .element(screen.getByLabelText("Corps (JSON)"))
      .toHaveValue(JSON.stringify({ quantity: 2 }, null, 2));
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();

    await expect
      .poll(() => asked.find((call) => call.path === "request")?.body)
      .toEqual({ method: "POST", path: "/orders", body: { quantity: 2 } });
    await expect.element(screen.getByText("HTTP 201")).toBeVisible();
  });

  it("sends the headers added to a request, and none for a row left empty", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    const add = screen.getByRole("button", { name: "Ajouter un en-tête" });
    await add.click();
    await add.click();
    await screen.getByLabelText("Nom de l'en-tête 1").fill("Authorization");
    await screen.getByLabelText("Valeur de l'en-tête 1").fill("Bearer abc");
    await screen.getByLabelText("Nom de l'en-tête 2").fill("Not a name");
    await expect.element(screen.getByRole("button", { name: "Envoyer la requête" })).toBeDisabled();
    await screen.getByRole("button", { name: "Retirer l'en-tête 2" }).click();
    await add.click();
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();

    await expect
      .poll(() => asked.find((call) => call.path === "request")?.body)
      .toMatchObject({ headers: { Authorization: "Bearer abc" } });
  });

  // The app dropped it without a word: the request left without what was typed.
  it("refuses a header the request sets itself, and says why", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    await screen.getByRole("button", { name: "Ajouter un en-tête" }).click();
    await screen.getByLabelText("Nom de l'en-tête 1").fill("Host");

    await expect
      .element(screen.getByText("L'en-tête Host est posé à l'envoi de la requête : retirez-le."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Envoyer la requête" })).toBeDisabled();
  });

  // The run of another workflow stayed, and what a run was given read only in the console.
  it("shows what the run was given, and no run of another workflow once one is chosen", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("region", { name: "Entrée" }))
      .toMatchTextContent('"order_id": "o-1"');

    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    await expect
      .element(screen.getByText(/^Aucun run de « Créer une commande » : il répond dans la requête/))
      .toBeVisible();
    expect(screen.getByRole("region", { name: "Entrée" }).query()).toBeNull();
  });

  it.each([
    ["Sortie", { status: "completed", output: { sent: true } }, '"sent": true'],
    ["Erreur", { status: "failed" }, "answered 500"],
  ] as const)("shows the %s of a run", async (title, given, text) => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const shown: AdminRun = { ...run, workflow: "ship-order", ...given };
    worker.use(
      http.get(`${ADMIN}/runs`, () => HttpResponse.json({ runs: [shown], next: null })),
      http.get(`${ADMIN}/runs/:runId`, () => HttpResponse.json(shown)),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("region", { name: title, exact: true }))
      .toMatchTextContent(text);
  });

  describe("the person a route is called as", () => {
    /** The route of create-order asks for a signed-in user; these people signed in to Local. */
    const signedIn = (rows: () => Response) =>
      worker.use(
        http.get("http://localhost:3000/swagger-json", () =>
          HttpResponse.json({
            openapi: "3.1.0",
            paths: { "/orders": { post: { security: [{ bearer: [] }], responses: {} } } },
            components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
          }),
        ),
        http.get(`${ADMIN}/tables/auth_users/rows`, rows),
        http.get(`${ADMIN}/meta`, () =>
          HttpResponse.json({
            ...localMeta,
            revision: 27,
            features: [...localMeta.features, "tables", "people", "test.as"],
          }),
        ),
      );

    it("is chosen among those who signed in, and no one at first", async () => {
      localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
      signedIn(() =>
        HttpResponse.json({
          rows: [
            { id: "basic-auth:1", name: "noe@example.com", role: "Seller", blocked: false },
            { id: "github:2", name: null, role: null, blocked: false },
          ],
          total: 2,
        }),
      );
      const screen = await renderApp(page);
      await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
      const as = screen.getByLabelText("En tant que");
      await expect.element(as).toHaveValue("Personne");
      const send = screen.getByRole("button", { name: "Envoyer la requête" });
      await send.click();
      await expect
        .poll(() => asked.filter((call) => call.path === "request").map((call) => call.body))
        .toEqual([{ method: "POST", path: "/orders" }]);

      await pick(as, /noe@example\.com/);
      await send.click();
      await expect
        .poll(() => asked.findLast((call) => call.path === "request")?.body)
        .toEqual({ method: "POST", path: "/orders", as: "basic-auth:1" });
      await pick(as, /github:2/);
      await expect.element(as).toHaveValue("github:2");
    });

    it("says when the people could not be read, and still sends the request", async () => {
      localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
      signedIn(() => new HttpResponse(null, { status: 500 }));
      const screen = await renderApp(page);
      await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
      await expect
        .element(screen.getByText("Les personnes de cet environnement n'ont pas pu être lues."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Envoyer la requête" }))
        .toBeEnabled();
    });

    it("is not asked by a route that takes no signed-in user", async () => {
      localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
      const screen = await renderApp(page);
      await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
      await expect
        .element(screen.getByLabelText("Corps (JSON)"))
        .toHaveValue(JSON.stringify({ quantity: 2 }, null, 2));
      await expect.element(screen.getByLabelText("En tant que")).not.toBeInTheDocument();
    });
  });

  // Under a request refused before it was sent, the green « HTTP 201 » of the one before read as its
  // own (test of 2026-12-15, K20).
  it("says an answer is of the request before once the request changes (K20)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await pick(screen.getByLabelText("Workflow"), /^Créer une commande/);
    const body = screen.getByLabelText("Corps (JSON)");
    const example = JSON.stringify({ quantity: 2 }, null, 2);
    await expect.element(body).toHaveValue(example);
    const send = screen.getByRole("button", { name: "Envoyer la requête" });
    await send.click();
    const answer = screen.getByRole("region", { name: "Réponse de la route" });
    await expect.element(answer.getByRole("status")).toMatchTextContent(/^HTTP 201 · \d+ ms$/);

    await body.fill('{ "quantity": ');
    await expect.element(send).toBeDisabled();
    const before = screen.getByRole("region", { name: "Réponse à la requête d'avant" });
    await expect
      .element(before.getByRole("status"))
      .toMatchTextContent(/^HTTP 201 · \d+ ms · à la requête d'avant$/);
    expect(answer.query()).toBeNull();

    // The same request again: its answer is its own.
    await body.fill(example);
    await expect.element(answer.getByRole("status")).toMatchTextContent(/^HTTP 201 · \d+ ms$/);
  });

  // `:id` had no field: it was replaced by hand in the path, and sent as it was the API answered
  // 400 « id: Invalid UUID », with no word of the path (test of 2026-12-13, J34).
  it("asks each parameter of the path in a field of its own, and sends it in the path (J34)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    served = {
      ...app,
      workflows: [
        ...app.workflows,
        {
          slug: "ship-parcel",
          name: "Expédier un colis",
          version: 1,
          inRequest: false,
          versions: [
            {
              version: 1,
              trigger: { type: "http", method: "POST", path: "/orders/:id/parcels/:parcel" },
              emits: [],
              waits: [],
            },
          ],
        },
      ],
    };
    worker.use(
      http.get("http://localhost:3000/swagger-json", () =>
        HttpResponse.json({
          openapi: "3.1.0",
          paths: {
            "/orders/{id}/parcels/{parcel}": {
              post: {
                operationId: "shipParcel",
                parameters: [
                  {
                    name: "id",
                    in: "path",
                    required: true,
                    schema: { type: "string", format: "uuid" },
                  },
                  { name: "parcel", in: "path", required: true, schema: { type: "string" } },
                ],
                responses: { "201": { description: "Créée" } },
              },
            },
          },
        }),
      ),
    );
    const screen = await renderApp(page);
    await pick(screen.getByLabelText("Workflow"), /^Expédier un colis/);
    const id = screen.getByLabelText(":id");
    await expect
      .element(id)
      .toHaveAccessibleDescription("Va dans le chemin à la place de :id (uuid).");
    await expect
      .element(screen.getByLabelText(":parcel"))
      .toHaveAccessibleDescription("Va dans le chemin à la place de :parcel (texte).");

    // Empty, it is asked, and nothing is sent.
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();
    await expect.element(id).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(screen.getByText("Donnez une valeur : elle va dans le chemin à la place de :id."))
      .toBeVisible();
    await expect.element(screen.getByLabelText(":parcel")).toHaveAttribute("aria-invalid", "true");
    expect(asked.find((call) => call.path === "request")).toBeUndefined();

    await id.fill("0198f0b2-0000-7000-8000-000000000001");
    await screen.getByLabelText(":parcel").fill("A 1/2");
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();
    await expect
      .poll(() => (asked.find((call) => call.path === "request")?.body as { path?: string })?.path)
      .toBe("/orders/0198f0b2-0000-7000-8000-000000000001/parcels/A%201%2F2");
  });

  // The list offered the first workflow, then the last one chosen, never that of the file open
  // (test of 2026-12-13, J40).
  it("starts on the workflow of the file open, and keeps the one chosen while that file stays (J40)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    indexed = boutiqueCode;
    const screen = await renderApp(`${page}&path=${encodeURIComponent(CREATE_ORDER)}`);
    const workflow = screen.getByLabelText("Workflow");
    await expect.element(workflow).toHaveValue("Créer une commande");
    await expect.element(screen.getByLabelText("Corps (JSON)")).toBeVisible();

    await pick(workflow, /^Expédier(?! un)/);
    await expect.element(screen.getByLabelText("Charge utile de order.created")).toBeVisible();
    await expect.element(workflow).toHaveValue("Expédier");
  });

  // An event never emitted was offered `{}`, its schema known all the same (J40).
  it("starts the payload of an event never emitted from an example of its schema (J40)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    indexed = boutiqueCode;
    emissions = [];
    const screen = await renderApp(page);
    await expect.element(screen.getByLabelText("Charge utile de order.created")).toHaveValue(
      JSON.stringify(
        {
          order_id: "00000000-0000-4000-8000-000000000000",
          quantity: 1,
          paid: true,
          status: "new",
          lines: [{ sku: "texte" }],
        },
        null,
        2,
      ),
    );
    await expect
      .element(
        screen.getByText("Un exemple tiré du schéma de order.created : donnez-lui vos valeurs."),
      )
      .toBeVisible();
  });

  // The path typed, with its id, was lost at each change of workflow (J40).
  it("keeps the path and the body typed for each workflow, when another is chosen and it comes back (J40)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    const workflow = screen.getByLabelText("Workflow");
    await pick(workflow, /^Créer une commande/);
    await screen.getByLabelText("Chemin").fill("/orders/42");
    await screen.getByLabelText("Corps (JSON)").fill('{ "quantity": 5 }');
    await pick(workflow, /^Expédier(?! un)/);
    await screen.getByLabelText("Charge utile de order.created").fill('{ "order_id": "o-9" }');

    await pick(workflow, /^Créer une commande/);
    await expect.element(screen.getByLabelText("Chemin")).toHaveValue("/orders/42");
    await expect.element(screen.getByLabelText("Corps (JSON)")).toHaveValue('{ "quantity": 5 }');
    await pick(workflow, /^Expédier(?! un)/);
    await expect
      .element(screen.getByLabelText("Charge utile de order.created"))
      .toHaveValue('{ "order_id": "o-9" }');

    await pick(workflow, /^Créer une commande/);
    await screen.getByRole("button", { name: "Envoyer la requête" }).click();
    await expect
      .poll(() => asked.find((call) => call.path === "request")?.body)
      .toEqual({ method: "POST", path: "/orders/42", body: { quantity: 5 } });
  });

  it("moves a sleeping run on in time", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Avancer le temps" }).click();
    await expect
      .poll(() => asked.some((call) => call.path === `runs/${sleeping.id}/advance`))
      .toBe(true);
  });

  // Only the events that start a workflow could be emitted: a run that waits for another could not
  // be answered (test of 2026-12-15, K24).
  it("emits the event a run waits for, from its schema and what the run asks of it (K24)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    indexed = boutiqueCode;
    const wait = {
      key: "wait:order.created",
      kind: "wait",
      status: "pending",
      attempts: 0,
      wakeAt: "2026-11-17T09:00:00.000Z",
      startedAt: "2026-11-10T10:00:00.000Z",
      finishedAt: null,
      error: null,
    };
    const waiting = { ...sleeping, status: "waiting", steps: [...run.steps, wait] };
    worker.use(
      http.get(`${ADMIN}/runs`, () => HttpResponse.json({ runs: [waiting], next: null })),
      http.get(`${ADMIN}/runs/:runId`, () => HttpResponse.json(waiting)),
      http.get(`${ADMIN}/runs/:runId/steps/:key`, ({ params }) =>
        HttpResponse.json(
          params.key === wait.key
            ? {
                ...wait,
                input: null,
                output: null,
                event: "order.created",
                match: { order_id: "o-7" },
                matchedOccurrenceId: null,
              }
            : {
                ...run.steps[0],
                input: null,
                output: null,
                event: null,
                match: null,
                matchedOccurrenceId: null,
              },
        ),
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("row", { name: /wait:order\.created/ }).click();
    const answer = screen.getByRole("region", { name: "Émettre order.created" });
    await expect
      .element(answer.getByLabelText("Charge utile de order.created"))
      .toHaveValue(
        JSON.stringify(
          { order_id: "o-7", quantity: 1, paid: true, status: "new", lines: [{ sku: "texte" }] },
          null,
          2,
        ),
      );
    await answer.getByRole("button", { name: "Émettre order.created" }).click();
    await expect
      .poll(() => asked.filter((call) => call.method === "POST" && call.path === "events"))
      .toEqual([
        {
          method: "POST",
          path: "events",
          body: {
            event: "order.created",
            payload: {
              order_id: "o-7",
              quantity: 1,
              paid: true,
              status: "new",
              lines: [{ sku: "texte" }],
            },
          },
        },
      ]);

    // A step that waits for nothing has nothing to emit.
    await screen.getByRole("table", { name: "Étapes du run" }).getByRole("row").nth(1).click();
    await expect.element(screen.getByRole("tab", { name: "Étape reserve" })).toBeVisible();
    await expect.poll(() => answer.query()).toBeNull();
  });

  // « Avancer le temps » answered 404, « No run of a workflow of this app », with the run in sight
  // under it (test of 2026-12-15, K23).
  it("says the code of a run's version is gone, in place of moving it on in time (K23)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(
      http.get(`${ADMIN}/workflows`, () =>
        HttpResponse.json({
          workflows: [
            {
              slug: "ship-order",
              name: "Expédier",
              enabled: true,
              currentVersion: sleeping.version + 1,
              versions: [
                {
                  version: sleeping.version,
                  status: "retired",
                  trigger: "event",
                  createdAt: null,
                  unfinished: 1,
                },
              ],
              runs: {},
            },
          ],
        }),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByText(/^Le code de la v1 n'est plus dans Local : ce run ne peut plus/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Relancer avec la même entrée" }))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Avancer le temps" }).query()).toBeNull();
  });

  it("relaunches a run with the same input, as a new run of its workflow", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await expect
      .poll(() => asked.find((call) => call.method === "POST" && call.path === "runs")?.body)
      .toEqual({ workflow: "ship-order", input: sleeping.input });
  });

  it("says a workflow is cut where it is launched, why no run comes, and lets it go on (L11)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    let enabled = false;
    const switched: unknown[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 10,
          features: [...localMeta.features, "actions"],
        }),
      ),
      http.get(`${ADMIN}/workflows`, () =>
        HttpResponse.json({
          workflows: workflows.workflows.map((workflow) =>
            workflow.slug === "ship-order" ? { ...workflow, enabled } : workflow,
          ),
        }),
      ),
      http.post(`${ADMIN}/test/runs`, () =>
        HttpResponse.json(
          { statusCode: 409, message: "The workflow ship-order is disabled" },
          { status: 409 },
        ),
      ),
      http.put(`${ADMIN}/workflows/ship-order/enabled`, async ({ request }) => {
        switched.push(await request.json());
        enabled = true;
        return HttpResponse.json({ slug: "ship-order", enabled });
      }),
    );
    const screen = await renderApp(page);
    const launch = screen.getByRole("complementary", { name: "Lancer et inspecter" });
    const notice = launch.getByText(/^« Expédier » est suspendu dans Local : aucun run ne partira/);
    await expect.element(notice).toBeVisible();

    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await expect
      .element(
        screen.getByText(
          "ship-order est suspendu dans Local : réactivez-le pour qu'il prenne de nouveaux runs.",
        ),
      )
      .toBeVisible();

    await launch.getByRole("button", { name: "Réactiver" }).click();
    await expect.element(notice).not.toBeInTheDocument();
    expect(switched).toEqual([{ enabled: true }]);
    // The refusal said before goes with it: it no longer holds (#457).
    await expect
      .element(screen.getByText(/^ship-order est suspendu dans Local : réactivez-le/))
      .not.toBeInTheDocument();
    await expect
      .element(launch.getByRole("button", { name: "Émettre order.created" }))
      .toBeEnabled();
  });

  // It started a run like another: « Déclenché par : un appel » (test of 2026-12-15, K25).
  it("relaunches a run that ended as a relaunch of it, so that each names the other (K25)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const relaunched: string[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 17,
          features: [...localMeta.features, "actions", "runs.relaunch"],
        }),
      ),
      http.get(`${ADMIN}/runs/:runId`, () =>
        HttpResponse.json({ ...run, workflow: "ship-order", relaunchOf: null, relaunches: [] }),
      ),
      http.post(`${ADMIN}/runs/:runId/relaunch`, ({ params }) => {
        relaunched.push(String(params.runId));
        return HttpResponse.json({ id: "02b382b4-0000-7000-8000-000000000002" }, { status: 201 });
      }),
    );
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await expect.poll(() => relaunched).toEqual([run.id]);
    expect(asked.filter((call) => call.method === "POST" && call.path === "runs")).toEqual([]);
  });

  // The tab « Journaux » said « Plus tard » : after a 500, the log was in Monitoring, out of the
  // test mode (test of 2026-12-13, J22).
  it("shows the log of the API tested in its tab « Journaux », as Monitoring shows it (J22)", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 9,
          features: [...localMeta.features, "metrics", "logs"],
        }),
      ),
      http.get(`${ADMIN}/logs`, () =>
        HttpResponse.json({
          instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
          lines: [
            {
              seq: 1,
              time: "2026-11-10T12:20:00.000Z",
              level: "error",
              message: "insert into heures failed",
              traceId: null,
              runId: null,
              text: '{"level":"error","msg":"insert into heures failed"}',
              truncated: false,
            },
          ],
          first: 1,
          last: 1,
          limits: { lines: 2000, bytes: 1_048_576, line: 8192 },
        }),
      ),
    );
    const screen = await renderApp(page);

    await screen.getByRole("tab", { name: "Journaux" }).click();
    const logs = screen.getByRole("region", { name: "Journaux" });
    await expect
      .element(logs.getByText("insert into heures failed", { exact: true }))
      .toBeVisible();
    expect(screen.getByText(/Plus tard/).elements()).toEqual([]);
  });

  it("has no tool to reset the database of Local for now", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("tablist", { name: "Outils du mode test" }))
      .toBeVisible();
    // « Événements 1 » once the emissions are read: the name says their count after it.
    await expect.element(screen.getByRole("tab", { name: /^Événements/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Base de Local" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: /Réinitialiser la base/ }).query()).toBeNull();
  });
});

describe("Local in the state of the project, in the header of the editor", () => {
  const editor = "/projects/boutique/editor";
  const statusOf = (screen: Awaited<ReturnType<typeof renderApp>>) =>
    screen.getByRole("group", { name: "État du projet" });

  it("says Local answers, and lets the test mode open", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(editor);

    const badge = statusOf(screen).getByRole("link", { name: "Local : connecté" });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveAttribute("href", "/projects/boutique/environments/local");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir le mode test" }))
      .toHaveAttribute("href", "/projects/boutique/editor?test=true");
    expect(toTool).toEqual([]);
  });

  it("says Local does not answer, where, and what to start; « Ouvrir le mode test » stays off and says why", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(http.get(`${ADMIN}/*`, () => HttpResponse.error()));
    const screen = await renderApp(editor);

    const badge = statusOf(screen).getByRole("link", {
      name: "Local éteint : Local ne répond pas sur http://localhost:3000 : lancez pnpm dev.",
    });
    await expect.element(badge).toHaveTextContent("Local éteint");
    const test = screen.getByRole("button", { name: "Ouvrir le mode test" });
    await expect.element(test).toHaveAttribute("aria-disabled", "true");
    await expect.element(test).toHaveAccessibleDescription("Lancez Local (pnpm dev) pour tester.");
    // A button that does nothing, no more a link to the test mode.
    expect(screen.getByRole("link", { name: "Ouvrir le mode test" }).query()).toBeNull();
  });

  it("lets the test mode be left while Local does not answer", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    worker.use(http.get(`${ADMIN}/*`, () => HttpResponse.error()));
    const screen = await renderApp(page);

    await expect.element(statusOf(screen).getByText("Local éteint")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Quitter le mode test" }))
      .toHaveAttribute("href", "/projects/boutique/editor");
  });

  it("says this page has no key of Local yet, the way to its dashboard; « Ouvrir le mode test » says why", async () => {
    const screen = await renderApp(editor);

    const badge = statusOf(screen).getByRole("link", { name: /^Local non relié : / });
    await expect.element(badge).toHaveTextContent("Local non relié");
    await expect.element(badge).toHaveAttribute("href", "/projects/boutique/environments/local");
    const test = screen.getByRole("button", { name: "Ouvrir le mode test" });
    await expect.element(test).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(test)
      .toHaveAccessibleDescription(
        "Démarrez votre projet local pour tester : cette page ne l'a pas encore lu.",
      );
  });

  it("says nothing of Local in a browser, where it cannot be read (R38)", async () => {
    const door = (window as { desktop?: unknown }).desktop;
    delete (window as { desktop?: unknown }).desktop;
    onTestFinished(() => {
      (window as { desktop?: unknown }).desktop = door;
    });
    const screen = await renderApp(editor);

    await expect.element(screen.getByRole("button", { name: "Ouvrir le mode test" })).toBeVisible();
    expect(statusOf(screen).getByText("Local non relié").query()).toBeNull();
    expect(
      statusOf(screen)
        .getByRole("link", { name: /^Local / })
        .query(),
    ).toBeNull();
  });

  it("lets « Ouvrir le mode test » open on Production's console, for the environment tested last", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    lastVisited("production", "local");
    const screen = await renderApp(editor, { keepPreferences: true });

    await expect.element(screen.getByRole("link", { name: "Ouvrir le mode test" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Ouvrir le mode test" }).query()).toBeNull();
  });
});

describe("the test mode of Dev, through the tool", () => {
  /** What the tool was asked of the test mode of Dev. */
  let toDev: { method: string; path: string; body: unknown }[] = [];
  let devEmissions: ReturnType<typeof emission>[] = [];
  const devTest = `*/projects/:projectId/environments/${DEV}/applications/${MAIN_API}/test`;

  beforeEach(() => {
    toDev = [];
    devEmissions = [emission("0198f0b2-0000-7000-8000-0000000000f1", 4, { order_id: "o-7" })];
    worker.use(
      getListProjectsMockHandler({ projects: [withDev] }),
      http.get(`*/projects/:projectId/environments/${DEV}/plan`, () =>
        HttpResponse.json({
          applications: [
            {
              applicationId: MAIN_API,
              source: "live",
              readAt: "2026-12-09T10:00:00.000Z",
              plan: app,
            },
          ],
        }),
      ),
      http.get(`*/projects/:projectId/environments/${DEV}/runs`, () =>
        HttpResponse.json({ runs: [], next: null }),
      ),
      http.all(`${devTest}/*`, async ({ request }) => {
        const path = new URL(request.url).pathname.replace(/^.*\/test\//, "");
        const body =
          request.method === "GET" ? undefined : await request.json().catch(() => undefined);
        toDev.push({ method: request.method, path, body });
        if (path === "events" && request.method === "GET") {
          return HttpResponse.json({ emissions: devEmissions, last: devEmissions.at(-1)?.seq });
        }
        if (path === "events") {
          const sent = emission(
            "0198f0b2-0000-7000-8000-0000000000f9",
            9,
            (body as { payload: unknown }).payload,
          );
          devEmissions = [...devEmissions, sent];
          return HttpResponse.json({ id: sent.id }, { status: 201 });
        }
        return new HttpResponse(null, { status: 204 });
      }),
    );
  });

  it("drives Dev through the tool, which the header says: « Mode test · Dev »", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Mode test · Dev")).toBeVisible();

    const field = screen.getByLabelText("Charge utile de order.created");
    await expect.element(field).toHaveValue(JSON.stringify({ order_id: "o-7" }, null, 2));
    await screen.getByRole("button", { name: "Émettre order.created" }).click();

    await expect
      .poll(() => toDev.find((call) => call.path === "events" && call.method === "POST")?.body)
      .toEqual({ event: "order.created", payload: { order_id: "o-7" } });
    // The runs are shown first in the dock; the events are one tab away.
    await screen.getByRole("tab", { name: /^Événements/ }).click();
    await expect.element(screen.getByRole("cell", { name: "envoyé par vous" })).toBeVisible();
    await expect
      .element(screen.getByText(/Elles restent dans Dev : aucune ne part vers Local/))
      .toBeVisible();
    // Local, which this browser reads, is not asked.
    expect(asked).toEqual([]);
  });

  // The workflows committed stayed missing until the page was reloaded (demo apps, 2026-12-22).
  it("reads the workflows and the routes again once Dev runs another commit", async () => {
    let deployed = false;
    const added = {
      ...app.workflows[1]!,
      slug: "cancel-order",
      name: "Annuler",
      versions: [
        {
          ...app.workflows[1]!.versions[0]!,
          trigger: { type: "http" as const, method: "POST", path: "/cancellations" },
        },
      ],
    };
    worker.use(
      http.get(`*/projects/:projectId/environments/${DEV}/dev`, () =>
        HttpResponse.json({
          branch: "dev",
          head: (deployed ? "b" : "a").repeat(40),
          commit: (deployed ? "b" : "a").repeat(40),
          deployedAt: "2026-12-09T10:00:00.000Z",
          job: null,
          applications: [
            {
              applicationId: MAIN_API,
              name: "API",
              status: "running",
              restarts: 0,
              startedAt: null,
              output: "",
            },
          ],
        }),
      ),
      http.get(`*/projects/:projectId/environments/${DEV}/plan`, () =>
        HttpResponse.json({
          applications: [
            {
              applicationId: MAIN_API,
              source: "live",
              readAt: "2026-12-09T10:00:00.000Z",
              plan: deployed ? { ...app, workflows: [...app.workflows, added] } : app,
            },
          ],
        }),
      ),
      http.get(`*/projects/:projectId/environments/${DEV}/applications/${MAIN_API}/routes`, () =>
        HttpResponse.json({
          routes: deployed
            ? [
                {
                  method: "POST",
                  path: "/cancellations",
                  operationId: "cancel",
                  summary: null,
                  description: null,
                  parameters: [],
                  body: {
                    required: true,
                    schema: { type: "object", properties: { reason: { type: "string" } } },
                  },
                  responses: [],
                },
              ]
            : [],
        }),
      ),
    );
    const screen = await renderApp(page);
    const chosen = screen.getByRole("combobox", { name: "Workflow" });
    await chosen.click();
    await expect.element(screen.getByRole("option", { name: /Créer une commande/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /^Annuler/ }).query()).toBeNull();
    // A workflow with a route: the routes are read, and kept, before the deploy.
    await screen.getByRole("option", { name: /Créer une commande/ }).click();
    await expect.element(screen.getByLabelText("Corps (JSON)")).toHaveValue("");

    deployed = true;
    await screen.queryClient.invalidateQueries({ queryKey: getReadDevQueryKey(PROJECT, DEV) });
    await chosen.click();
    await screen.getByRole("option", { name: /^Annuler/ }).click();
    await expect
      .element(screen.getByLabelText("Corps (JSON)"))
      .toHaveValue(JSON.stringify({ reason: "texte" }, null, 2));
  });

  it("says which commit Dev runs, and which one it is deploying", async () => {
    let deploying = false;
    let queued = false;
    worker.use(
      http.get(`*/projects/:projectId/environments/${DEV}/dev`, () =>
        HttpResponse.json({
          branch: "dev",
          head: (deploying ? "c" : "a").repeat(40),
          commit: "a".repeat(40),
          deployedAt: "2026-12-09T10:00:00.000Z",
          job: deploying
            ? {
                id: "0198f0b2-0000-7000-8000-0000000000bc",
                kind: "dev",
                branch: "dev",
                commit: queued ? null : "c".repeat(40),
                status: queued ? "queued" : "running",
                createdAt: "2026-12-09T10:00:00.000Z",
                startedAt: "2026-12-09T10:00:00.000Z",
                endedAt: null,
                steps: [],
              }
            : null,
          applications: [],
        }),
      ),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText(/^Code de Dev : dev · aaaaaaa/)).toBeVisible();

    deploying = true;
    queued = true;
    await screen.queryClient.invalidateQueries({ queryKey: getReadDevQueryKey(PROJECT, DEV) });
    await expect.element(screen.getByText(/^Dev se déploie : dev · ccccccc/)).toBeVisible();

    queued = false;
    await screen.queryClient.invalidateQueries({ queryKey: getReadDevQueryKey(PROJECT, DEV) });
    await expect.element(screen.getByText(/^Dev se déploie : dev · ccccccc/)).toBeVisible();
  });

  // The old code was run without a word once Dev had not deployed a commit (demo apps).
  it("says Dev is behind its branch, and deploys it again", async () => {
    let asked: unknown;
    let head = "c";
    worker.use(
      http.get(`*/projects/:projectId/environments/${DEV}/dev`, () =>
        HttpResponse.json({
          branch: "dev",
          head: head.repeat(40),
          commit: "a".repeat(40),
          deployedAt: "2026-12-09T10:00:00.000Z",
          job: null,
          applications: [],
        }),
      ),
      http.post(`*/projects/:projectId/environments/${DEV}/dev/deploy`, async ({ request }) => {
        asked = await request.json();
        head = "a";
        return new HttpResponse(null, { status: 202 });
      }),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByText(/^Dev exécute encore aaaaaaa\. dev a avancé depuis : ccccccc/))
      .toBeVisible();

    await screen.getByRole("button", { name: "Redéployer" }).click();

    await expect.element(screen.getByText(/^Code de Dev : dev · aaaaaaa/)).toBeVisible();
    expect(asked).toEqual({ anyway: false });
    expect(screen.getByRole("button", { name: "Redéployer" }).query()).toBeNull();
  });

  it("offers no redeploy of a deploy held back: the dashboard says what holds it", async () => {
    worker.use(
      http.get(`*/projects/:projectId/environments/${DEV}/dev`, () =>
        HttpResponse.json({
          branch: "dev",
          head: "c".repeat(40),
          commit: "a".repeat(40),
          deployedAt: "2026-12-09T10:00:00.000Z",
          job: {
            id: "0198f0b2-0000-7000-8000-0000000000bd",
            kind: "dev",
            branch: "dev",
            commit: "c".repeat(40),
            status: "failed",
            held: "migration",
            createdAt: "2026-12-09T10:00:00.000Z",
            startedAt: "2026-12-09T10:00:00.000Z",
            endedAt: "2026-12-09T10:01:00.000Z",
            steps: [],
          },
          applications: [],
        }),
      ),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText(/^Dev exécute encore aaaaaaa/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Redéployer" }).query()).toBeNull();
  });

  // « Aucun workflow à lancer » for a workflow still in drafts (test of 2026-12-13).
  it("says Dev has none of the drafts of its branch, and how they get there", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
        HttpResponse.json({
          head: "a".repeat(40),
          drafts:
            new URL(request.url).searchParams.get("branch") === "dev"
              ? [
                  {
                    path: "apps/api/src/orders/pay.workflow.ts",
                    kind: "added",
                    baseSha: null,
                    base: "a".repeat(40),
                    encoding: "utf8",
                    updatedAt: "2026-12-09T10:00:00.000Z",
                    stale: false,
                    conflicted: false,
                  },
                  {
                    path: "apps/api/src/orders/orders.module.ts",
                    kind: "modified",
                    baseSha: "b".repeat(40),
                    base: "a".repeat(40),
                    encoding: "utf8",
                    updatedAt: "2026-12-09T10:00:00.000Z",
                    stale: false,
                    conflicted: false,
                  },
                ]
              : [],
        }),
      ),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Mode test · Dev")).toBeVisible();

    await expect
      .element(screen.getByText(/^2 fichiers sont encore en brouillon : Dev ne les a pas\./))
      .toBeVisible();
    await expect.element(screen.getByText(/Dev se redéploie à chaque commit/)).toBeVisible();
  });

  it("lets « Ouvrir le mode test » open on Dev, whatever Local does", async () => {
    worker.use(http.get(`${ADMIN}/*`, () => HttpResponse.error()));
    const screen = await renderApp("/projects/boutique/editor");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir le mode test" }))
      .toHaveAttribute("href", "/projects/boutique/editor?test=true");
  });

  it("has none on a Dev marked protected, which keeps its data: « Ouvrir le mode test » off, and why", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...withDev,
            environments: withDev.environments.map((environment) =>
              environment.id === DEV ? { ...environment, protected: true } : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp("/projects/boutique/editor");

    const test = screen.getByRole("button", { name: "Ouvrir le mode test" });
    await expect.element(test).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(test)
      .toHaveAccessibleDescription(
        "Dev est protégé : le mode test, qui lance des runs et remet sa base à zéro, n'y tourne pas. Choisissez Local, ou retirez sa protection.",
      );
    expect(toDev).toEqual([]);
  });

  it("says, centred, that the test mode of Dev opens once Dev is deployed again, and the way there", async () => {
    worker.use(
      http.get(`${devTest}/events`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message:
              "The test mode is not open in this environment: a project opens it in development, or with ADMIN_TEST_MODE=on (Dev, once deployed again)",
            error: "Conflict",
          },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByText(/^Le mode test de Dev n'est pas ouvert\. Redéployez Dev depuis/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir le tableau de bord de Dev" }))
      .toHaveAttribute("href", "/projects/boutique/environments/dev");
    expect(screen.getByRole("button", { name: /Émettre/ }).query()).toBeNull();
  });

  it("drives Dev while the console shows Production, when no environment was tested before", async () => {
    lastVisited("production");
    const screen = await renderApp(page, { keepPreferences: true });
    await expect.element(screen.getByText("Mode test · Dev")).toBeVisible();
  });

  it("follows the environment chosen in the sidebar, and stays in the editor", async () => {
    localStorage.setItem(`neithly-studio.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Mode test · Dev")).toBeVisible();

    await screen.getByRole("button", { name: "Dev, environnement de la console" }).click();
    await screen.getByRole("menuitem", { name: "Local" }).click();

    await expect.element(screen.getByText("Mode test · Local")).toBeVisible();
    await expect
      .poll(() => asked.some((call) => call.path === "events" && call.method === "GET"))
      .toBe(true);
    expect(screen.router.state.location.href).toBe(page);
  });
});

describe("what a refusal of the test mode says", () => {
  const forbidden = (message: string) =>
    Object.assign(new Error(message), { status: 403, info: { message } });

  it("says a Dev the tool found protected is, though the console still showed it open", () => {
    const error = forbidden(
      "This environment is protected: the test mode, which starts runs, calls its routes and resets its data, does not run here",
    );
    expect(testFailure(error, undefined, { name: "Dev", local: false }, "")).toBe(
      "Dev est protégé : le mode test, qui lance des runs et remet sa base à zéro, n'y tourne pas. Choisissez Local, ou retirez sa protection.",
    );
  });

  it("says Staging and Production have none, as before", () => {
    const error = forbidden(
      "The test mode runs on Local and Dev only: an app deployed by its developer is tested there itself",
    );
    expect(testFailure(error, undefined, { name: "Staging", local: false }, "")).toBe(
      "Staging n'a pas de mode test : on teste l'application déployée elle-même. Choisissez Local ou Dev.",
    );
  });
});
