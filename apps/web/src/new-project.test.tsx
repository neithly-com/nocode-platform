import { said } from "@repo/element-index/say";

import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import { getGetRepositoryQueryKey } from "#src/api/generated/api";
import {
  getCreateProjectMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type {
  ApplicationsRead,
  ElementIndex,
  Job,
  JobStepsItem,
  Project,
} from "#src/api/generated/api.schemas";
import { linkedRepository, localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** The project the API answers it made: Support and its API, no environment yet. */
const created: Project = {
  id: "0198f0b2-0000-7000-8000-0000000000a1",
  slug: "support",
  name: "Support",
  icon: null,
  color: null,
  description: "",
  tags: [],
  group: null,
  banner: null,
  bannerImageAt: null,
  iconImageAt: null,
  lastOpened: null,
  createdAt: "2026-11-12T09:00:00.000Z",
  applications: [
    {
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "api",
      name: "API principale",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
  ],
  environments: [],
};

const editor = "/projects/support/editor";

/** The elements of a new monorepo, which its first start reads before the editor opens. */
const starterIndex: ElementIndex = {
  branch: "main",
  head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
  elements: [],
  problems: [],
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(starterIndex)),
);

/**
 * A server that makes the project, then its repository with `repository`: what each was sent, in
 * the order they were asked.
 */
function serveCreation(
  repository: (body: unknown) => Response = () =>
    HttpResponse.json(localRepository, { status: 201 }),
) {
  const sent: { project: unknown[]; repository: unknown[]; order: string[] } = {
    project: [],
    repository: [],
    order: [],
  };
  let projects = [project];
  worker.use(
    getListProjectsMockHandler(() => ({ projects })),
    getCreateProjectMockHandler(async ({ request }) => {
      sent.order.push("project");
      sent.project.push(await request.json());
      projects = [...projects, created];
      return created;
    }),
    http.put("*/projects/:projectId/repository", async ({ request, params }) => {
      sent.order.push(`repository of ${String(params.projectId)}`);
      const body = await request.json();
      sent.repository.push(body);
      return repository(body);
    }),
  );
  return sent;
}

/** A request held until `release` is called, which the end of the test calls too. */
function held() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  return { promise, release: () => release() };
}

/** The token, given once in its dialog, as on the settings (#546). */
async function giveToken(screen: Awaited<ReturnType<typeof renderApp>>, token: string) {
  await screen.getByRole("button", { name: /^(Indiquer|Changer) le jeton$/ }).click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByLabelText("Jeton d'accès").fill(token);
  await dialog.getByRole("button", { name: "Valider" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
}

describe("a new project", () => {
  // In StrictMode, as in dev: React mounts the page twice, and it still opens what it made.
  it("is made on one page from scratch, with no application, then opens in the editor", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new", { strict: true });
    await expect
      .element(screen.getByRole("heading", { name: "Nouveau projet", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByRole("radio", { name: /^Partir de zéro/ })).toBeChecked();
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .toHaveValue("main");
    // Its first application comes later, from the project: nothing to name here.
    await expect
      .element(screen.getByRole("textbox", { name: "Première application" }))
      .not.toBeInTheDocument();

    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent).toEqual({
      project: [{ name: "Support" }],
      repository: [{ start: "empty", defaultBranch: "main" }],
      order: ["project", `repository of ${created.id}`],
    });
    expect(screen.queryClient.getQueryData(getGetRepositoryQueryKey(created.id))).toEqual(
      localRepository,
    );
  });

  it("says a name another project has, under its field, and cannot be sent with it", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new");
    const name = screen.getByRole("textbox", { name: "Nom du projet" });
    const create = screen.getByRole("button", { name: "Créer le projet" });

    await name.fill(" boutique ");

    await expect
      .element(screen.getByText("Un projet s'appelle déjà « Boutique » (identifiant boutique)."))
      .toBeVisible();
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(create).toBeDisabled();
    await name.fill("Support");
    await expect.element(create).toBeEnabled();
    await expect.element(name).toHaveAttribute("aria-invalid", "false");
    expect(sent.order).toEqual([]);
  });

  // A project the viewer does not see (ADR 0066) is not in their list: the API says it.
  it("says under the name the refusal of a name the list does not show", async () => {
    worker.use(
      http.post("*/projects", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "project_name_taken",
            message: "A project is already called Support",
            values: { name: "Support", slug: "support" },
          },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp("/projects/new");
    const name = screen.getByRole("textbox", { name: "Nom du projet" });

    await name.fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByText("Un projet s'appelle déjà « Support » (identifiant support)."))
      .toBeVisible();
    await expect.element(name).toHaveFocus();
    await expect.element(screen.getByRole("button", { name: "Créer le projet" })).toBeDisabled();
  });

  it("refuses dev as the main branch, says why, and sends nothing (L7)", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Potager");
    const branch = screen.getByRole("textbox", { name: "Branche principale" });
    await branch.fill("dev");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(branch).toHaveAttribute("aria-invalid", "true");
    await expect.element(branch).toHaveFocus();
    await expect
      .element(screen.getByText(/« dev » est déjà la branche de Local et de Dev/))
      .toBeVisible();
    expect(sent.order).toEqual([]);
  });

  it("says what is wrong under each field, the focus on the first, and sends nothing", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Branche principale" }).fill("-main");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const name = screen.getByRole("textbox", { name: "Nom du projet" });
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(name).toHaveFocus();
    await expect
      .element(
        screen.getByText(/Pas de « \.\. », de partie vide ou qui commence par « \. » ou « - »/),
      )
      .toBeVisible();
    expect(sent.order).toEqual([]);
  });

  it("folds its remote, and opens it to say what is wrong in it", async () => {
    serveCreation();
    const screen = await renderApp("/projects/new");
    const url = screen.getByRole("textbox", { name: "Adresse du dépôt" });
    expect(url.elements()).toEqual([]);

    await screen.getByText(/^Dépôt distant/).click();
    await url.fill("https://me:secret@github.com/equipe/support.git");
    await screen.getByText(/^Dépôt distant/).click();
    await expect.element(url).not.toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(url).toBeVisible();
    await expect.element(url).toHaveFocus();
    await expect
      .element(
        screen.getByText(
          "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part",
        ),
      )
      .toBeVisible();
  });

  it("pushes a new monorepo to the empty remote it is given", async () => {
    const sent = serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByText(/^Dépôt distant/).click();
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await giveToken(screen, "ghp_token-of-the-test");

    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.repository).toEqual([
      {
        start: "empty",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_token-of-the-test" },
      },
    ]);
  });

  it("links an existing repository with its token, its applications read from it", async () => {
    const sent = serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    const screen = await renderApp("/projects/new");
    await screen.getByRole("radio", { name: /^Relier un dépôt existant/ }).click();

    // Its branch and its applications are the repository's.
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("textbox", { name: "Première application" }))
      .not.toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    // The address is required to start from a repository that exists.
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();
    await expect
      .element(
        screen.getByText(
          "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part",
        ),
      )
      .toBeVisible();
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await giveToken(screen, "ghp_token-of-the-test");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();
    // What the tool found is said first: the viewer opens the editor.
    await screen.getByRole("button", { name: "Ouvrir l'éditeur" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.project).toEqual([{ name: "Support" }]);
    expect(sent.repository).toEqual([
      {
        start: "remote",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_token-of-the-test" },
      },
    ]);
  });

  it("says a project the server refuses, and keeps what is typed", async () => {
    worker.use(
      http.post("*/projects", () =>
        HttpResponse.json({ statusCode: 503, message: "La base ne répond pas" }, { status: 503 }),
      ),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent("La base ne répond pas");
    await expect
      .element(screen.getByRole("textbox", { name: "Nom du projet" }))
      .toHaveValue("Support");
    expect(screen.getByRole("heading", { name: "Premier démarrage" }).elements()).toEqual([]);
  });
});

describe("the first start of a new project", () => {
  it("says each step while it is sent, sends it once, and freezes what is typed", async () => {
    const project = held();
    let posts = 0;
    worker.use(
      getCreateProjectMockHandler(async () => {
        posts += 1;
        await project.promise;
        return created;
      }),
      http.put("*/projects/:projectId/repository", () =>
        HttpResponse.json(localRepository, { status: 201 }),
      ),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    const submit = screen.getByRole("button", { name: "Créer le projet" });
    await submit.click();

    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect.element(start.getByText("Création du projet Support")).toBeVisible();
    await expect.element(start.getByText("En cours : Enregistrer le projet")).toBeVisible();
    await expect.element(start.getByText("À venir : Écrire le monorepo de départ")).toBeVisible();
    await expect
      .element(start.getByText("Le projet s'ouvrira dans l'éditeur à la fin."))
      .toBeVisible();
    await expect.element(submit).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Nom du projet" })).toBeDisabled();
    // Base UI draws a radio as a span, which the fieldset does not reach: it is off itself.
    await expect
      .element(screen.getByRole("radio", { name: /^Relier un dépôt existant/ }))
      .toHaveAttribute("aria-disabled", "true");
    // The page says the step as soon as it sends it; the request reaches the service worker of MSW
    // a moment later.
    await expect.poll(() => posts).toBe(1);

    project.release();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(posts).toBe(1);
  });

  it("keeps the project it saved when its repository fails, and makes only the repository next", async () => {
    let puts = 0;
    const sent = serveCreation(() => {
      puts += 1;
      return puts === 1
        ? HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "down" },
            { status: 503 },
          )
        : HttpResponse.json(localRepository, { status: 201 });
    });
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      );
    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect.element(start.getByText("Terminé : Enregistrer le projet")).toBeVisible();
    await expect.element(start.getByText("Échec : Écrire le monorepo de départ")).toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "créez le dépôt plus tard dans les réglages du projet" }),
      )
      .toHaveAttribute("href", "/projects/support/settings?tab=repository");
    // What is saved is asked no more: only the fields of its repository are left.
    expect(screen.getByRole("textbox", { name: "Nom du projet" }).elements()).toEqual([]);
    expect(screen.getByRole("radio").elements()).toEqual([]);
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .toHaveValue("main");
    await screen.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.order).toEqual([
      "project",
      `repository of ${created.id}`,
      `repository of ${created.id}`,
    ]);
  });

  it("asks the token again where the viewer is when the remote refuses it, and sends the new one", async () => {
    const sent = serveCreation(() =>
      sent.repository.length === 1
        ? HttpResponse.json(
            {
              statusCode: 424,
              problem: "remote_auth",
              message: "The remote repository refused the token",
            },
            { status: 424 },
          )
        : HttpResponse.json(linkedRepository, { status: 201 }),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("radio", { name: /^Relier un dépôt existant/ }).click();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await giveToken(screen, "ghp_first-token");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();

    await expect
      .element(screen.getByRole("alert").filter({ hasText: /^Le projet est enregistré/ }))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );
    const change = screen.getByRole("button", { name: "Changer le jeton" });
    await expect.element(change).toHaveAttribute("aria-invalid", "true");
    await expect.element(change).toHaveFocus();
    await giveToken(screen, "ghp_second-token");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();
    await screen.getByRole("button", { name: "Ouvrir l'éditeur" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.project).toHaveLength(1);
    expect(sent.repository).toMatchObject([
      {
        start: "remote",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_first-token" },
      },
      {
        start: "remote",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_second-token" },
      },
    ]);
  });

  it("leaves the viewer where they went when they leave while the repository is made, and keeps what it made", async () => {
    const repository = held();
    let asked = false;
    worker.use(
      getCreateProjectMockHandler(() => created),
      http.put("*/projects/:projectId/repository", async () => {
        asked = true;
        await repository.promise;
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();
    await expect.poll(() => asked).toBe(true);
    await expect
      .element(
        screen
          .getByRole("region", { name: "Premier démarrage" })
          .getByText("En cours : Écrire le monorepo de départ"),
      )
      .toBeVisible();

    await screen.getByRole("link", { name: "Annuler" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe("/");
    repository.release();

    await expect
      .poll(() => screen.queryClient.getQueryData(getGetRepositoryQueryKey(created.id)))
      .toEqual(localRepository);
    // What would come after the answer: a move to the project.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.router.state.location.pathname).toBe("/");
  });
});

/** A step of the first migration, as the executor lists it. */
function jobStep(
  name: JobStepsItem["name"],
  status: JobStepsItem["status"],
  startedAt: string | null = null,
  endedAt: string | null = null,
  output = "",
): JobStepsItem {
  const exitCode = status === "passed" ? 0 : status === "failed" ? 1 : null;
  return { name, status, startedAt, endedAt, exitCode, output };
}

/** The first migration of a new monorepo, started with its repository. */
function firstMigration(status: Job["status"], steps: JobStepsItem[]): Job {
  return {
    id: "0198f0b2-0000-7000-8000-0000000000b1",
    kind: "migrations",
    branch: "main",
    commit: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    status,
    createdAt: "2026-12-08T09:00:00.000Z",
    startedAt: "2026-12-08T09:00:00.000Z",
    endedAt: status === "passed" || status === "failed" ? "2026-12-08T09:00:44.300Z" : null,
    steps,
  };
}

/** What pnpm install writes, its last 4 lines held something. */
const INSTALLING = [
  "Scope: all 7 workspace projects",
  "Lockfile is up to date, resolution step is skipped",
  "Packages: +612",
  "",
  "Progress: resolved 612, reused 0, downloaded 371, added 371",
  "Progress: resolved 612, reused 0, downloaded 380, added 380",
  "",
].join("\n");

const checkout = jobStep(
  "checkout",
  "passed",
  "2026-12-08T09:00:00.000Z",
  "2026-12-08T09:00:00.400Z",
  "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b\n",
);

/** Serves the migrations of the branch as `job()` has them, and counts the reads of the index. */
function serveStart(job: () => Job | "down") {
  const asked = { jobs: [] as string[], index: [] as string[] };
  worker.use(
    http.get("*/projects/:projectId/repository/jobs", ({ request }) => {
      const query = new URL(request.url).searchParams;
      if (query.get("kind") !== "migrations") return HttpResponse.json({ jobs: [] });
      asked.jobs.push(`${query.get("branch")}`);
      const now = job();
      return now === "down"
        ? HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "down" },
            { status: 503 },
          )
        : HttpResponse.json({ jobs: [now] });
    }),
    http.get("*/projects/:projectId/repository/index", ({ request }) => {
      asked.index.push(`${new URL(request.url).searchParams.get("branch")}`);
      return HttpResponse.json(starterIndex);
    }),
  );
  return asked;
}

describe("the first start of a new monorepo, once its repository is made", () => {
  it("follows its install, the last lines under it, then its first migration and read, and opens the editor", async () => {
    serveCreation();
    let job = firstMigration("running", [
      checkout,
      jobStep("install", "running", "2026-12-08T09:00:00.400Z", null, INSTALLING),
      jobStep("generate", "pending"),
      jobStep("commit", "pending"),
    ]);
    const asked = serveStart(() => job);
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect
      .element(start.getByText("En cours : Installer les dépendances (pnpm install)"))
      .toBeVisible();
    await expect.element(start.getByText("Terminé : Enregistrer le projet")).toBeVisible();
    await expect.element(start.getByText("Terminé : Écrire le monorepo de départ")).toBeVisible();
    await expect
      .element(start.getByText("À venir : Écrire la première migration des tables"))
      .toBeVisible();
    await expect.element(start.getByText("À venir : Lire les éléments du projet")).toBeVisible();
    const journal = start.getByRole("figure", { name: "Journal · 4 dernières lignes" });
    await expect
      .element(journal)
      .toMatchTextContent(
        [
          "Lockfile is up to date, resolution step is skipped",
          "Packages: +612",
          "Progress: resolved 612, reused 0, downloaded 371, added 371",
          "Progress: resolved 612, reused 0, downloaded 380, added 380",
        ].join(" "),
      );
    await expect.element(journal).not.toMatchTextContent("Scope");
    await expect
      .element(start.getByText("Le projet s'ouvrira dans l'éditeur à la fin."))
      .toBeVisible();
    // Made: nothing more to send, nothing to cancel.
    expect(screen.getByRole("button", { name: "Créer le projet" }).elements()).toEqual([]);
    expect(asked.index).toEqual([]);

    job = firstMigration("running", [
      checkout,
      jobStep(
        "install",
        "passed",
        "2026-12-08T09:00:00.400Z",
        "2026-12-08T09:00:41.400Z",
        INSTALLING,
      ),
      jobStep("generate", "running", "2026-12-08T09:00:41.400Z", null, "Reading config file\n"),
      jobStep("commit", "pending"),
    ]);
    await expect
      .element(start.getByText("En cours : Écrire la première migration des tables"), {
        timeout: 5000,
      })
      .toBeVisible();
    await expect
      .element(start.getByRole("listitem").filter({ hasText: "Installer les dépendances" }))
      .toHaveTextContent("Terminé : Installer les dépendances (pnpm install)41,4 s");
    await expect.element(journal).toMatchTextContent("Reading config file");

    job = firstMigration("passed", [
      checkout,
      jobStep(
        "install",
        "passed",
        "2026-12-08T09:00:00.400Z",
        "2026-12-08T09:00:41.400Z",
        INSTALLING,
      ),
      jobStep("generate", "passed", "2026-12-08T09:00:41.400Z", "2026-12-08T09:00:44.000Z"),
      jobStep("commit", "passed", "2026-12-08T09:00:44.000Z", "2026-12-08T09:00:44.300Z"),
    ]);
    await expect.poll(() => screen.router.state.location.pathname, { timeout: 5000 }).toBe(editor);
    expect(asked.index).toEqual(["main"]);
    expect(new Set(asked.jobs)).toEqual(new Set(["main"]));
  });

  it("counts up the time of the running step between two reads of the job", async () => {
    serveCreation();
    // Started 5 s ago, and read the same each time.
    const since = new Date(Date.now() - 5000).toISOString();
    serveStart(() =>
      firstMigration("running", [
        jobStep("checkout", "passed", since, since),
        jobStep("install", "running", since, null, INSTALLING),
        jobStep("generate", "pending"),
        jobStep("commit", "pending"),
      ]),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const install = screen
      .getByRole("region", { name: "Premier démarrage" })
      .getByRole("listitem")
      .filter({ hasText: "Installer les dépendances" });
    // The seconds on the line, read as they come: the test asks for what the page shows going up,
    // not for the seconds a slow runner reaches by the time it looks (issue #2022).
    const seconds = () =>
      Number(
        (/install\)(\d+(?:,\d)?) s$/.exec(install.element().textContent) ?? [])[1]?.replace(
          ",",
          ".",
        ),
      );
    await expect.poll(seconds, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
    const first = seconds();
    await expect.poll(seconds, { timeout: 10_000 }).toBeGreaterThan(first);
  });

  it("stops at a step that fails, says it with the last lines it wrote, and opens the editor when asked", async () => {
    serveCreation();
    const asked = serveStart(() =>
      firstMigration("failed", [
        checkout,
        jobStep(
          "install",
          "failed",
          "2026-12-08T09:00:00.400Z",
          "2026-12-08T09:00:05.400Z",
          "Progress: resolved 12, reused 0, downloaded 3, added 0\n ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/nope: Not Found - 404\n",
        ),
        jobStep("generate", "skipped"),
        jobStep("commit", "skipped"),
      ]),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect
      .element(start.getByRole("listitem").filter({ hasText: "Installer les dépendances" }))
      .toHaveTextContent("Échec : Installer les dépendances (pnpm install)5,4 s");
    await expect
      .element(start.getByText("Non lancé : Écrire la première migration des tables"))
      .toBeVisible();
    await expect.element(start.getByText("Non lancé : Lire les éléments du projet")).toBeVisible();
    await expect
      .element(start.getByRole("figure", { name: "Journal · 4 dernières lignes" }))
      .toMatchTextContent("ERR_PNPM_FETCH_404");
    await expect
      .element(start.getByRole("alert"))
      .toHaveTextContent(
        "Le premier démarrage s'est arrêté. L'éditeur montre ce que chaque étape a écrit, et permet de relancer la migration.",
      );
    expect(start.getByText("Le projet s'ouvrira dans l'éditeur à la fin.").elements()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.router.state.location.pathname).toBe("/projects/new");
    expect(asked.index).toEqual([]);

    await start.getByRole("button", { name: "Ouvrir l'éditeur" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    // The editor reads the index as it opens. Left pending, that read reaches the next test's
    // handlers, which the page of this one outlives, and is counted there.
    await expect.poll(() => asked.index).toEqual(["main"]);
  });

  it("says it cannot follow it when the jobs cannot be read, and opens the editor when asked", async () => {
    serveCreation();
    const asked = serveStart(() => "down");
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect
      .element(start.getByRole("alert"))
      .toHaveTextContent(
        "Le suivi du premier démarrage n'a pas pu être lu : l'éditeur montre où il en est.",
      );
    await expect
      .element(start.getByText("Échec : Installer les dépendances (pnpm install)"))
      .toBeVisible();
    await expect.element(start.getByText("Son suivi n'a pas pu être lu.")).toBeVisible();
    expect(asked.index).toEqual([]);
    await start.getByRole("button", { name: "Ouvrir l'éditeur" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
  });
});

describe("the first start of a repository that exists, once linked", () => {
  const at = { from: 0, to: 0, line: 1, endLine: 1 };
  const shop: ElementIndex = {
    ...starterIndex,
    elements: [
      {
        kind: "workflow",
        path: "apps/api/src/orders/fulfill-order.workflow.ts",
        at,
        version: 1,
        trigger: { type: "manual" },
        emits: [],
        waits: [],
      },
      {
        kind: "workflow",
        path: "apps/shipping/src/orders/shipping/return-order.workflow.ts",
        at,
        version: 1,
        trigger: { type: "manual" },
        emits: [],
        waits: [],
      },
      { kind: "event", path: "apps/api/src/orders/order-paid.event.ts", at, fields: [] },
      { kind: "table", path: "packages/db/src/tables/orders.ts", at, columns: [] },
      { kind: "function", path: "apps/api/src/orders/invoices.function.ts", at, steps: [] },
    ],
    problems: [
      {
        severity: "warning",
        code: "workflow-in-no-module",
        ...said("problem.inNoModule", { class: "ReturnOrderWorkflow" }),
        path: "apps/shipping/src/orders/shipping/return-order.workflow.ts",
      },
    ],
  };
  const read: ApplicationsRead = {
    branch: "main",
    devBranch: null,
    problem: null,
    changed: true,
    applications: [
      { ...created.applications[0]!, name: "api" },
      {
        id: "0198f0b2-0000-7000-8000-0000000000a3",
        slug: "shipping",
        name: "shipping",
        type: "api",
        group: null,
        missingSince: null,
        upcoming: false,
      },
    ],
    kinds: {},
    unrecognised: [{ folder: "docs", reason: "no_package" }],
  };

  async function link() {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("radio", { name: /^Relier un dépôt existant/ }).click();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();
    return screen;
  }

  it("says what the tool found there, and opens the editor when asked", async () => {
    serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    worker.use(
      http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(shop)),
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
    );
    const screen = await link();

    const found = screen.getByRole("region", { name: "Ce que l'outil a trouvé" });
    await expect.element(found).toBeVisible();
    await expect.element(found.getByText("support.git")).toBeVisible();
    await expect
      .element(found.getByText("2 applications · 2 workflows · 1 événement · 1 table · 1 fonction"))
      .toBeVisible();
    await expect.element(found).toMatchTextContent("Applications lues dans apps/* : api, shipping");
    await expect
      .element(found)
      .toMatchTextContent("Ignorés dans apps/* : docs (pas de package.json)");
    await expect
      .element(
        found.getByText(
          "Avertissement : ReturnOrderWorkflow n'est dans les providers d'aucun module : son application ne le lance pas.",
        ),
      )
      .toBeVisible();
    await expect
      .element(found.getByText("apps/shipping/src/orders/shipping/return-order.workflow.ts"))
      .toBeVisible();
    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect.element(start.getByText("Terminé : Lire les éléments du projet")).toBeVisible();
    await expect.element(start.getByText("Terminé : Récupérer le dépôt github.com")).toBeVisible();
    // The viewer reads it: nothing opens by itself.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.router.state.location.pathname).toBe("/projects/new");

    await found.getByRole("button", { name: "Ouvrir l'éditeur" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
  });

  it("says what it could not read there, and opens the editor all the same", async () => {
    serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "down" },
          { status: 503 },
        ),
      ),
      http.get("*/projects/:projectId/applications", () =>
        HttpResponse.json({ ...read, problem: "executor_unavailable", applications: [] }),
      ),
    );
    const screen = await link();

    const found = screen.getByRole("region", { name: "Ce que l'outil a trouvé" });
    await expect
      .element(
        found.getByText("Les éléments n'ont pas pu être lus : l'éditeur les lira à son ouverture."),
      )
      .toBeVisible();
    await expect
      .element(
        found.getByText(
          "Les dossiers apps/* n'ont pas pu être lus : l'éditeur les lira à son ouverture.",
        ),
      )
      .toBeVisible();
    // Neither a count nor « Aucune application »: nothing was read.
    expect(found.getByText(/application/).elements()).toHaveLength(0);
    await expect
      .element(
        screen
          .getByRole("region", { name: "Premier démarrage" })
          .getByText("Échec : Lire les éléments du projet"),
      )
      .toBeVisible();
    await found.getByRole("button", { name: "Ouvrir l'éditeur" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
  });
});
