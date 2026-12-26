// Merging the branch worked on into another, from the menu of the branch (ADR 0048).
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type {
  BranchComparison,
  Job,
  ExtensionCheck,
  MigrationCheck,
  MigrationTrial,
  Project,
} from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const OTHER = "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";

const [local] = project.environments;
const withProduction: Project = {
  ...project,
  environments: [
    { ...local!, branch: "dev", deployedByTool: true },
    {
      ...local!,
      id: "0198f0b2-0000-7000-8000-0000000000b2",
      slug: "production",
      name: "Production",
      branch: "main",
      protected: true,
    },
  ],
};

let compared: BranchComparison;
const asked: URLSearchParams[] = [];
const ORDERS = "apps/api/src/orders.ts";
const resolved: { query: URLSearchParams; body: unknown }[] = [];
const sent: { query: URLSearchParams; body: unknown }[] = [];

const comparison = (
  state: BranchComparison["state"],
  conflicts: string[] = [],
): BranchComparison => ({
  source: { name: "dev", head: HEAD },
  target: { name: "main", head: OTHER },
  base: null,
  state,
  conflicts,
  commits: { total: 2, items: [] },
  files: { total: 0, items: [] },
  migrations: [],
});

let devReads = 0;
/** The latest checks of the branch merged, and what replaying its migrations said. */
let checks: Job[] = [];
let migrationCheck: MigrationCheck = { state: "none" };
/** What the buttons of the extensions wrote, and whether the merge of the target into the source conflicts. */
const written: { what: "add" | "remove"; slug: string; body: unknown }[] = [];
let mergeConflicts = false;
const previewOf = () => ({
  plan: "",
  settings: {},
  installed: null,
  conflicts: [],
  files: [],
  tables: [],
  renamable: [],
  routes: [],
  env: [],
  providers: [],
  hooks: [],
  dependencies: [],
  set: [],
  choices: [],
  satisfied: [],
  declaredConflicts: [],
  adaptations: [],
  problems: [],
  warnings: [],
});
let extensionCheck: ExtensionCheck = { problems: [], conflict: false, fixes: [] };

const worker = mockApi(
  http.get("*/projects/:projectId/environments/:environmentId/dev", () => {
    devReads += 1;
    return HttpResponse.json({
      branch: "dev",
      head: HEAD,
      commit: HEAD,
      deployedAt: "2026-11-15T10:00:00.000Z",
      job: null,
      applications: [],
    });
  }),
  getListProjectsMockHandler({ projects: [withProduction] }),
  http.get("*/projects/:projectId/repository", () =>
    HttpResponse.json({
      ...linkedRepository,
      workspace: {
        defaultBranch: "dev",
        branches: ["dev", "main", "release"].map((name) => ({ name, head: HEAD })),
      },
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      head: HEAD,
      drafts: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      path: "",
      entries: [{ name: "README.md", path: "README.md", type: "file", size: 10 }],
    }),
  ),
  http.get("*/projects/:projectId/branch-merges/comparison", ({ request }) => {
    asked.push(new URL(request.url).searchParams);
    return HttpResponse.json(compared);
  }),
  http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: checks })),
  http.get("*/projects/:projectId/branch-merges/migration-check", () =>
    HttpResponse.json(migrationCheck),
  ),
  http.get("*/projects/:projectId/branch-merges/extension-check", () =>
    HttpResponse.json(extensionCheck),
  ),
  http.get("*/projects/:projectId/branch-merges/conflicts", () =>
    HttpResponse.json({
      source: { name: "dev", head: HEAD },
      target: { name: "main", head: OTHER },
      files: [
        {
          path: ORDERS,
          base: "text",
          source: "text",
          target: "text",
          settles: true,
          revision: "1",
        },
      ],
    }),
  ),
  http.get("*/projects/:projectId/branch-merges/conflicts/file", () =>
    HttpResponse.json({
      path: ORDERS,
      base: "export const rate = 1;\n",
      source: "export const rate = 2;\n",
      target: "export const rate = 3;\n",
      merged: null,
    }),
  ),
  http.post("*/projects/:projectId/branch-merges/conflicts", async ({ request }) => {
    resolved.push({ query: new URL(request.url).searchParams, body: await request.json() });
    compared = comparison("fast_forward");
    return HttpResponse.json({ branch: "dev", commit: HEAD }, { status: 201 });
  }),
  http.post("*/projects/:projectId/branch-merges", async ({ request }) => {
    sent.push({ query: new URL(request.url).searchParams, body: await request.json() });
    if (mergeConflicts) {
      return HttpResponse.json({ problem: "merge_conflict" }, { status: 409 });
    }
    return HttpResponse.json({ commit: HEAD, method: "fast_forward" });
  }),
  http.post("*/projects/:projectId/extensions/:extensionId/preview", () =>
    HttpResponse.json(previewOf()),
  ),
  http.post("*/projects/:projectId/extensions/:extensionId", async ({ params, request }) => {
    written.push({ what: "add", slug: String(params.extensionId), body: await request.json() });
    return HttpResponse.json({ branch: "dev", files: [], extensions: [] }, { status: 201 });
  }),
  http.post(
    "*/projects/:projectId/extensions/:extensionId/removal",
    async ({ params, request }) => {
      written.push({
        what: "remove",
        slug: String(params.extensionId),
        body: await request.json(),
      });
      return HttpResponse.json({ branch: "dev", files: [], extensions: [] }, { status: 201 });
    },
  ),
);

function reset(state: BranchComparison["state"], conflicts: string[] = []) {
  compared = comparison(state, conflicts);
  asked.length = 0;
  sent.length = 0;
  written.length = 0;
  mergeConflicts = false;
  resolved.length = 0;
  checks = [];
  migrationCheck = { state: "none" };
  extensionCheck = { problems: [], conflict: false, fixes: [] };
  worker.resetHandlers();
}

type Screen = Awaited<ReturnType<typeof renderApp>>;

async function openDialog(screen: Screen) {
  await screen.getByRole("button", { name: "Branche : dev" }).click();
  await screen
    .getByRole("listbox", { name: "Branches" })
    .getByRole("option", { name: "Fusionner dans une autre branche…" })
    .click();
  const dialog = screen.getByRole("alertdialog", { name: "Fusionner dev dans une autre branche" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

describe("merging the branch worked on from its menu", () => {
  // From "bug/other": "bug/another", another work branch, is listed before the default "dev".
  it.each([
    { wanted: "the default branch", environments: [], proposed: "dev" },
    { wanted: "Staging's branch", environments: [["staging", "main"]], proposed: "main" },
    {
      wanted: "Dev's branch",
      environments: [
        ["staging", "main"],
        ["dev", "release"],
      ],
      proposed: "release",
    },
  ])("proposes $wanted, not another work branch listed before it", async (given) => {
    reset("fast_forward");
    const environments = given.environments.map(([slug, branch]) => ({
      ...local!,
      id: `0198f0b2-0000-7000-8000-${slug!.length.toString().padStart(12, "0")}`,
      slug: slug!,
      name: slug!,
      branch: branch!,
    }));
    worker.use(
      getListProjectsMockHandler({
        projects: [{ ...project, environments: [local!, ...environments] }],
      }),
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({
          ...linkedRepository,
          workspace: {
            defaultBranch: "dev",
            branches: ["bug/another", "bug/other", "dev", "main", "release"].map((name) => ({
              name,
              head: HEAD,
            })),
          },
        }),
      ),
    );
    const screen = await renderApp("/projects/boutique/editor?branch=bug%2Fother");
    await screen.getByRole("button", { name: "Branche : bug/other" }).click();
    await screen
      .getByRole("listbox", { name: "Branches" })
      .getByRole("option", { name: "Fusionner dans une autre branche…" })
      .click();

    await expect
      .element(screen.getByRole("button", { name: "Dans la branche" }))
      .toHaveTextContent(given.proposed);
  });

  it("compares the two branches, asks the name of a protected environment, and merges on the heads read", async () => {
    reset("fast_forward");
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    // The first other branch is the target; it is main, Production's.
    await expect
      .element(dialog.getByRole("button", { name: "Dans la branche" }))
      .toHaveTextContent("main");
    await expect.element(dialog.getByText(/avance jusqu'au dernier commit/)).toBeVisible();
    expect(asked.at(-1)?.get("source")).toBe("dev");
    expect(asked.at(-1)?.get("target")).toBe("main");

    const merge = dialog.getByRole("button", { name: "Fusionner", exact: true });
    await expect.element(merge).toBeDisabled();
    await dialog.getByRole("textbox", { name: /Production/ }).fill("Production");
    const read = devReads;
    await merge.click();
    // Dev deploys what the merge brought: read again, not at its next turn.
    await expect.poll(() => devReads, { timeout: 5000 }).toBeGreaterThan(read);

    await expect.element(dialog).not.toBeInTheDocument();
    // Nothing said it was done (demo apps).
    await expect.element(screen.getByText("dev fusionnée dans main.")).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query.get("source")).toBe("dev");
    expect(sent[0]!.query.get("target")).toBe("main");
    expect(sent[0]!.body).toMatchObject({ expected: { source: HEAD, target: OTHER } });
    // The account signs the merge: the dialog asks no name, and sends none.
    expect(sent[0]!.body).not.toHaveProperty("author");
  });

  // Merging code that does not compile, or a migration that stops, only showed up at the next
  // deploy of Dev (test of 2026-12-23, H9).
  it("warns that the checks of the branch failed, and offers to merge anyway", async () => {
    reset("fast_forward");
    checks = [
      {
        id: "0198f0b2-0000-7000-8000-0000000000c1",
        kind: "checks",
        branch: "dev",
        commit: HEAD,
        status: "failed",
        createdAt: "2026-11-15T10:00:00.000Z",
        startedAt: "2026-11-15T10:00:00.000Z",
        endedAt: "2026-11-15T10:01:00.000Z",
        steps: [
          {
            name: "install",
            status: "passed",
            startedAt: null,
            endedAt: null,
            exitCode: 0,
            output: "",
          },
          {
            name: "build",
            status: "failed",
            startedAt: null,
            endedAt: null,
            exitCode: 1,
            output: "",
          },
        ],
      },
    ];
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect.element(dialog.getByText("Les vérifications de dev ont échoué")).toBeVisible();
    const merge = dialog.getByRole("button", { name: "Fusionner quand même" });
    await expect.element(merge).toBeVisible();
    // A warning, not a refusal: the name of the protected environment still opens it.
    await dialog.getByRole("textbox", { name: /Production/ }).fill("Production");
    await merge.click();
    await expect.poll(() => sent.length).toBe(1);
  });

  // ADR 0091: the two lock files are judged together before the merge, a warning after it is late.
  it("warns, before merging, that the extensions of both branches contradict each other", async () => {
    reset("fast_forward");
    extensionCheck = {
      problems: ["Permissions needs Basic Auth, which is not in the project."],
      conflict: false,
      fixes: [],
    };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect
      .element(dialog.getByText("La fusion laisse dans main des extensions qui se contredisent"))
      .toBeVisible();
    await expect.element(dialog.getByText(/Permissions needs Basic Auth/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner quand même" }))
      .toBeVisible();
  });

  // Mockup 7 of ADR 0091: what settles a requirement the merge would break, as drafts of the source.
  const permissionsLacksAuth = {
    broken: { key: "neithly-com--permissions", name: "neithly-com/permissions" },
    lacks: "auth.user@1",
    keep: {
      id: "neithly-com/basic-auth",
      slug: "basic-auth",
      name: "neithly-com/basic-auth",
      apps: ["api"],
    },
  };

  it("puts the removed extension back as drafts of the source branch", async () => {
    reset("fast_forward");
    extensionCheck = {
      problems: ["Permissions needs auth.user@1, which no extension gives."],
      conflict: false,
      fixes: [permissionsLacksAuth],
    };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await dialog.getByRole("button", { name: "Remettre Basic Auth" }).click();

    await expect.poll(() => written.length).toBe(1);
    expect(written[0]).toMatchObject({
      what: "add",
      slug: "basic-auth",
      body: { branch: "dev", apps: ["api"] },
    });
    expect(sent).toHaveLength(0);
  });

  it("brings the target into the source, then writes the removal as drafts of the source", async () => {
    reset("fast_forward");
    extensionCheck = { problems: ["x"], conflict: false, fixes: [permissionsLacksAuth] };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await dialog.getByRole("button", { name: "Retirer aussi Permissions" }).click();
    await dialog.getByRole("button", { name: /^Amener .* dans .*, puis retirer$/ }).click();

    await expect.poll(() => written.length).toBe(1);
    // The merge goes the other way round: the target is the source of it, so nothing lands on it.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query.get("source")).toBe("main");
    expect(sent[0]!.query.get("target")).toBe("dev");
    expect(written[0]).toMatchObject({
      what: "remove",
      slug: "permissions",
      body: { branch: "dev" },
    });
  });

  it("stops without writing when bringing the target in conflicts", async () => {
    reset("fast_forward");
    mergeConflicts = true;
    extensionCheck = { problems: ["x"], conflict: false, fixes: [permissionsLacksAuth] };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await dialog.getByRole("button", { name: "Retirer aussi Permissions" }).click();
    await dialog.getByRole("button", { name: /^Amener .* dans .*, puis retirer$/ }).click();

    // The explanation of the panel says it too, before anything is tried: the alert is the answer
    // of the merge, so reading it means the attempt is over and the removal did not follow.
    await expect
      .element(dialog.getByRole("alert").getByText(/ont changé les mêmes lignes/))
      .toBeVisible();
    expect(sent).toHaveLength(1);
    expect(written).toHaveLength(0);
  });

  it("warns that the lock files of the extensions conflict", async () => {
    reset("fast_forward");
    extensionCheck = { problems: [], conflict: true, fixes: [] };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect
      .element(dialog.getByText("Les fichiers de lock des extensions sont en conflit"))
      .toBeVisible();
  });

  it("warns that a migration of the branch does not apply", async () => {
    reset("fast_forward");
    migrationCheck = {
      state: "failed",
      on: "new",
      path: "0007_clients_phone",
      message: 'column "phone" contains null values',
    };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect.element(dialog.getByText("Une migration ne s'applique pas")).toBeVisible();
    await expect.element(dialog.getByText(/0007_clients_phone/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner quand même" }))
      .toBeVisible();
  });

  // H4: what Dev would refuse, tried on its rows, and the way to the page that fixes it.
  it("says what Dev would refuse of the migrations merged into it, and leads to the page that fixes it", async () => {
    reset("fast_forward");
    const FILE = "packages/db/migrations/20261223100000_customers_and_orders/migration.sql";
    const trial: MigrationTrial = {
      pending: ["20261223100000_customers_and_orders"],
      heldBy: null,
      trial: {
        state: "blocked",
        blockers: ["phone", "birth_date"].map((name) => ({
          kind: "required" as const,
          migration: FILE,
          table: "clients",
          column: name,
          type: "text",
          tableRows: 5,
          rows: 5,
        })),
      },
    };
    const asked: URLSearchParams[] = [];
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: [
              ...project.environments,
              {
                ...local!,
                id: "0198f0b2-0000-7000-8000-0000000000d1",
                slug: "dev",
                name: "Dev",
                branch: "release",
              },
            ],
          },
        ],
      }),
      http.get("*/projects/:projectId/repository/migrations/trial", ({ request }) => {
        asked.push(new URL(request.url).searchParams);
        return HttpResponse.json(trial);
      }),
    );
    const screen = await renderApp("/projects/boutique/editor");
    await screen.getByRole("button", { name: "Branche : dev" }).click();
    await screen
      .getByRole("listbox", { name: "Branches" })
      .getByRole("option", { name: "Fusionner dans une autre branche…" })
      .click();
    // Dev is not a protected environment: a dialog, not an alert dialog.
    const dialog = screen.getByRole("dialog", { name: "Fusionner dev dans une autre branche" });

    await expect
      .element(dialog.getByText("Dev refuserait la migration 20261223100000_customers_and_orders"))
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(/2 colonnes dans 1 table la bloquent\. Rien n'a été changé sur Dev\./),
      )
      .toBeVisible();
    expect(asked[0]?.get("branch")).toBe("dev");
    // The older row says the same thing less well: it is not there twice.
    expect(dialog.getByText("Une migration ne s'applique pas").query()).toBeNull();
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner quand même" }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("link", { name: "Corriger la migration" }))
      .toHaveAttribute("href", expect.stringContaining("/environments/dev/migration?branch=dev"));
  });

  it("says nothing, and keeps the plain button, when the checks passed and the migrations apply", async () => {
    reset("fast_forward");
    checks = [
      {
        id: "0198f0b2-0000-7000-8000-0000000000c2",
        kind: "checks",
        branch: "dev",
        commit: HEAD,
        status: "passed",
        createdAt: "2026-11-15T10:00:00.000Z",
        startedAt: null,
        endedAt: null,
        steps: [],
      },
    ];
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect
      .element(dialog.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeVisible();
    expect(dialog.getByText("ont échoué").elements()).toHaveLength(0);
    expect(dialog.getByText("Fusionner quand même").elements()).toHaveLength(0);
  });

  // The merge window said nothing of a migration that drops the engine's schema, while the MCP
  // and the checks badge did: Dev degraded without a word (test of 2026-12-23, H8).
  it("warns of the data the migrations lose, and what they may break, from the comparison", async () => {
    reset("fast_forward");
    compared = {
      ...comparison("fast_forward"),
      migrations: [
        {
          path: "packages/db/migrations/20261223100000_drop_engine/migration.sql",
          warnings: [
            {
              kind: "drop_schema",
              path: "packages/db/migrations/20261223100000_drop_engine/migration.sql",
              table: "wf",
            },
            {
              kind: "set_not_null",
              path: "packages/db/migrations/20261223100000_drop_engine/migration.sql",
              table: "clients",
              column: "phone",
            },
          ],
        },
      ],
    };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect
      .element(
        dialog.getByText("La fusion apporte des migrations qui suppriment des données de main"),
      )
      .toBeVisible();
    const list = dialog.getByRole("list", {
      name: "Changements que les migrations font aux lignes",
    });
    await expect.element(list.getByText(/tables du moteur de workflows/)).toBeVisible();
    await expect.element(list.getByText(/rendue obligatoire/)).toBeVisible();
    const merge = dialog.getByRole("button", { name: "Fusionner quand même" });
    await expect.element(merge).toBeVisible();
    await dialog.getByRole("textbox", { name: /Production/ }).fill("Production");
    await merge.click();
    await expect.poll(() => sent.length).toBe(1);
  });

  // An update of an extension that met a change of the person leaves conflict marks on its branch:
  // merged, they broke the code of the target (#1462).
  it("refuses to merge a branch that still holds conflict marks, and leads to the file", async () => {
    reset("fast_forward");
    compared = {
      ...comparison("fast_forward"),
      marked: ["packages/basic-auth/src/login.ts", "packages/basic-auth/src/register.ts"],
    };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    const list = dialog.getByRole("list", {
      name: "Fichiers qui contiennent encore des marqueurs de conflit",
    });
    await expect.element(list.getByText("packages/basic-auth/src/login.ts")).toBeVisible();
    await expect.element(list.getByText("packages/basic-auth/src/register.ts")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();
    await expect.element(dialog.getByRole("link", { name: "Régler les conflits" })).toBeVisible();
    expect(sent).toHaveLength(0);
  });

  it("says nothing of conflict marks when the comparison finds none", async () => {
    reset("fast_forward");
    compared = { ...comparison("fast_forward"), marked: [] };
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    expect(dialog.getByText("marqueurs de conflit").elements()).toHaveLength(0);
    expect(dialog.getByRole("link", { name: "Régler les conflits" }).elements()).toHaveLength(0);
  });

  it("lists the files in conflict and merges nothing", async () => {
    reset("conflicts", ["src/orders.ts"]);
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);

    await expect
      .element(dialog.getByRole("list", { name: "Fichiers en conflit" }).getByText("src/orders.ts"))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();
  });

  it("settles the files in conflict on the source, then lets the merge go", async () => {
    reset("conflicts", [ORDERS]);
    const screen = await renderApp("/projects/boutique/editor");
    const dialog = await openDialog(screen);
    await dialog.getByRole("button", { name: "Régler les conflits" }).click();
    const settle = screen.getByRole("dialog", { name: "Régler les conflits entre dev et main" });
    const files = settle.getByRole("list", { name: "Conflits à régler" });
    await files.getByRole("button", { name: /^orders\.ts/ }).click();
    await settle.getByRole("button", { name: "Garder dev" }).click();
    await settle.getByRole("button", { name: "Enregistrer sur dev" }).click();

    // The click answers before the request is received: wait for it.
    await expect.poll(() => resolved.length).toBe(1);
    expect(resolved[0]!.query.get("source")).toBe("dev");
    expect(resolved[0]!.query.get("target")).toBe("main");
    expect(resolved[0]!.body).toMatchObject({
      expected: { source: HEAD, target: OTHER },
      files: [{ path: ORDERS, keep: "source" }],
    });
    // Settled: the comparison is read again, and says the merge is a fast-forward.
    await expect.element(dialog.getByText(/avance jusqu'au dernier commit/)).toBeVisible();
  });
});
