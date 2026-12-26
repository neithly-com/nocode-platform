import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getDeleteProjectMockHandler,
  getListProjectsMockHandler,
  getReadBranchProtectionMockHandler,
  getReadApplicationsMockHandler,
  getRenameProjectMockHandler,
} from "#src/api/generated/api.msw";
import type { ApplicationsRead, Project, Repository } from "#src/api/generated/api.schemas";
import { pressToDrag } from "#src/lib/ui/press-to-drag";
import { linkedRepository, LOCAL, localRepository, project } from "#src/test-fixtures";
import { mockApi, optionsOf, pick, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000c1";

/** Boutique, its API (deployed in Local and Production) and a site (deployed in Local). */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    {
      id: SITE,
      slug: "site",
      name: "Site",
      type: "web",
      group: null,
      missingSince: null,
      upcoming: false,
    },
  ],
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SITE, url: "http://localhost:5173", connected: true, keySetAt: null },
          ],
        }
      : environment,
  ),
};

// Playwright's drag presses and moves at once: no press time, as a drag by a script. The press
// a drag waits for (#474) has its own tests, in explorer-menu.test.tsx.
beforeEach(() => {
  pressToDrag.delay = 0;
});

const worker = mockApi(getListProjectsMockHandler({ projects: [boutique] }));

const settings = "/projects/boutique/settings";
const repositoryTab = `${settings}?tab=repository`;

/** The smallest PNG there is: 1 px, signature included. */
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);

describe("the banner and the icon of a project, from its settings (R40)", () => {
  /** The project as the server keeps it once an image is set or taken away. */
  function serveImages() {
    const sent: { kind: string; body: unknown }[] = [];
    let state = { ...boutique };
    worker.use(
      getListProjectsMockHandler(() => ({ projects: [state] })),
      http.put("*/projects/:projectId/images/:kind", async ({ request, params }) => {
        sent.push({ kind: String(params.kind), body: await request.json() });
        state = {
          ...state,
          [params.kind === "banner" ? "bannerImageAt" : "iconImageAt"]: "2026-12-21T10:00:00.000Z",
        };
        return HttpResponse.json(state);
      }),
      http.delete("*/projects/:projectId/images/:kind", ({ params }) => {
        sent.push({ kind: String(params.kind), body: null });
        state = {
          ...state,
          [params.kind === "banner" ? "bannerImageAt" : "iconImageAt"]: null,
        };
        return HttpResponse.json(state);
      }),
      // The bytes the address of the image gives: the page only needs it to answer.
      http.get("*/projects/:projectId/images/:kind", () =>
        HttpResponse.arrayBuffer(PNG_BYTES.buffer, { headers: { "content-type": "image/png" } }),
      ),
    );
    return sent;
  }
  const png = () => new File([PNG_BYTES], "band.png", { type: "image/png" });

  it("sets a banner image from the appearance, shows it, and takes it away", async () => {
    const sent = serveImages();
    const screen = await renderApp(settings);
    const card = screen.getByRole("region", { name: "Apparence" });
    await expect.element(card.getByText("Pas de bannière").first()).toBeVisible();

    await card.getByLabelText("Choisir une image").first().upload(png());
    await expect
      .element(card.getByRole("img", { name: "Image de bannière du projet" }))
      .toBeVisible();
    expect(sent).toEqual([
      {
        kind: "banner",
        body: { contentType: "image/png", data: btoa(String.fromCharCode(...PNG_BYTES)) },
      },
    ]);
    // An image stands in for the colour: only its own actions remain.
    expect(card.getByRole("group", { name: "Couleur de la bannière" }).elements()).toEqual([]);

    await card.getByRole("button", { name: "Retirer l'image" }).click();
    await expect.element(card.getByText("Pas de bannière").first()).toBeVisible();
    expect(sent.at(-1)).toEqual({ kind: "banner", body: null });
  });

  it("sets an icon image that takes the place of the icon of the set", async () => {
    const sent = serveImages();
    const screen = await renderApp(settings);
    const card = screen.getByRole("region", { name: "Apparence" });
    await card.getByLabelText("Choisir une image").nth(1).upload(png());
    await expect.element(card.getByRole("img", { name: "Image d'icône du projet" })).toBeVisible();
    expect(sent.map((one) => one.kind)).toEqual(["icon"]);
  });

  it("refuses a file that is not an image, and one that is too large, before sending it", async () => {
    const sent = serveImages();
    const screen = await renderApp(settings);
    const card = screen.getByRole("region", { name: "Apparence" });
    const choose = card.getByLabelText("Choisir une image").nth(1);
    await choose.upload(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }));
    await expect
      .element(card.getByText("Seule une image PNG, JPEG, WebP ou GIF est prise."))
      .toBeVisible();
    await choose.upload(new File([new Uint8Array(300 * 1024)], "big.png", { type: "image/png" }));
    await expect
      .element(card.getByText(/Cette image est trop grande : 256 KB au plus/))
      .toBeVisible();
    expect(sent).toEqual([]);
  });

  it("sets a colour for the banner from the appearance, since the page no longer has the button", async () => {
    const sent: unknown[] = [];
    let banner: Project["banner"] = null;
    worker.use(
      getListProjectsMockHandler(() => ({ projects: [{ ...boutique, banner }] })),
      getRenameProjectMockHandler(async ({ request }) => {
        const body = (await request.json()) as { banner: Project["banner"] };
        sent.push(body);
        banner = body.banner;
        return { ...boutique, banner };
      }),
    );
    const screen = await renderApp(settings);
    const card = screen.getByRole("region", { name: "Apparence" });
    await card
      .getByRole("group", { name: "Couleur de la bannière" })
      .getByRole("radio", { name: "Bleu" })
      .click({ force: true });
    await expect.element(card.getByRole("img", { name: "Bannière du projet, Bleu" })).toBeVisible();
    expect(sent).toEqual([{ name: "Boutique", banner: "blue" }]);
  });
});

describe("the settings of a project", () => {
  it("shows its parts in tabs, the general one first, each at its own address", async () => {
    const screen = await renderApp(settings);
    const tabs = screen.getByRole("tablist", { name: "Parties des réglages du projet" });
    await expect.element(tabs).toBeVisible();
    expect(
      tabs
        .getByRole("tab")
        .elements()
        .map((tab) => tab.textContent),
    ).toEqual(["Général", "Dépôt", "Services", "Mise à jour"]);
    await expect
      .element(tabs.getByRole("tab", { name: "Général" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Zone de danger" })).toBeVisible();
    // One tab at a time: the repository waits for its own.
    expect(screen.getByRole("region", { name: "Dépôt" }).elements()).toEqual([]);

    await tabs.getByRole("tab", { name: "Dépôt" }).click();

    await expect.element(screen.getByRole("region", { name: "Dépôt" })).toBeVisible();
    expect(screen.router.state.location.search).toEqual({ tab: "repository" });
    await tabs.getByRole("tab", { name: "Général" }).click();
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    expect(screen.router.state.location.search).toEqual({});

    // Its address opens a tab.
    await screen.router.navigate({
      to: "/projects/$project/settings",
      params: { project: "boutique" },
      search: { tab: "update" },
    });
    await expect
      .element(tabs.getByRole("tab", { name: "Mise à jour" }))
      .toHaveAttribute("aria-selected", "true");
  });

  // The code editor is set in the preferences, for every project: an address kept from the tab it
  // had here opens the settings all the same.
  it("opens the general tab for the address of the tab that moved to the preferences", async () => {
    const screen = await renderApp(`${settings}?tab=editor`);
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Général" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("renames the project, its identifier fixed", async () => {
    const sent: unknown[] = [];
    worker.use(
      getRenameProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...boutique, name: "Boutique en ligne" };
      }),
    );
    const screen = await renderApp(settings);
    await expect
      .element(screen.getByRole("heading", { name: "Réglages du projet", level: 1 }))
      .toBeVisible();
    // The identifier is said, not explained: everyone knows what an identifier is (R41).
    expect(
      screen.getByText("L'identifiant ne change plus : il est dans les adresses.").elements(),
    ).toEqual([]);

    const name = screen.getByRole("textbox", { name: "Nom" }).first();
    await name.fill("Boutique en ligne");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    // The whole of « Projet », the card's fields as they were.
    expect(sent).toEqual([
      {
        name: "Boutique en ligne",
        icon: null,
        color: null,
        description: "",
        tags: [],
        group: null,
      },
    ]);
  });

  it("says what the card of the project shows: a description, tags, a group among the others'", async () => {
    const sent: unknown[] = [];
    const atelier: Project = {
      ...boutique,
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "atelier",
      name: "Atelier",
      group: "Interne",
    };
    worker.use(
      getListProjectsMockHandler({ projects: [boutique, atelier] }),
      getRenameProjectMockHandler(async ({ request }) => {
        const body = (await request.json()) as Partial<Project>;
        sent.push(body);
        return { ...boutique, ...body };
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    await expect.element(general).toBeVisible();

    await general
      .getByRole("textbox", { name: "Description" })
      .fill("  La boutique en ligne de la marque.  ");
    // Enter and a comma each make a tag of what is typed, trimmed (#546).
    const tags = general.getByRole("combobox", { name: "Tags" });
    await tags.fill(" client ");
    await userEvent.keyboard("{Enter}");
    await tags.fill("e-commerce");
    await userEvent.keyboard(",");
    const group = general.getByRole("combobox", { name: "Groupe" });
    // The groups of the other projects, to pick one, and a way to name another.
    expect(await optionsOf(group)).toEqual(["Aucun", "Interne", "Nouveau groupe…"]);
    await pick(group, "Nouveau groupe…");
    await general.getByRole("textbox", { name: "Nom du nouveau groupe" }).fill("Clients");
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([
      {
        name: "Boutique",
        icon: null,
        color: null,
        description: "La boutique en ligne de la marque.",
        tags: ["client", "e-commerce"],
        group: "Clients",
      },
    ]);
    // As they were saved: a chip each, with its trash button.
    await expect
      .element(general.getByRole("button", { name: "Retirer le tag client" }))
      .toBeVisible();
    await expect
      .element(general.getByRole("button", { name: "Retirer le tag e-commerce" }))
      .toBeVisible();
    await expect.element(tags).toHaveValue("");
    await expect
      .element(general.getByRole("textbox", { name: "Description" }))
      .toHaveValue("La boutique en ligne de la marque.");
  });

  it("takes a project out of its group by choosing none", async () => {
    const sent: unknown[] = [];
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, group: "Clients" }] }),
      getRenameProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...boutique, group: null };
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const group = general.getByRole("combobox", { name: "Groupe" });
    await expect.element(group).toHaveValue("Clients");

    await pick(group, "Aucun");
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText("Enregistré.")).toBeVisible();
    expect(sent).toMatchObject([{ group: null }]);
  });

  it("proposes the tags of the other projects as one types, and takes a tag off with its trash", async () => {
    const sent: unknown[] = [];
    const atelier: Project = {
      ...boutique,
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "atelier",
      name: "Atelier",
      tags: ["client", "Interne"],
    };
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, tags: ["propre"] }, atelier] }),
      getRenameProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...boutique, tags: ["propre", "client"] };
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const field = general.getByRole("combobox", { name: "Tags" });
    await field.click();
    const list = general.getByRole("listbox", { name: "Tags des autres projets" });
    // Those of the other projects only, not its own.
    await expect.element(list.getByRole("option", { name: "client" })).toBeVisible();
    await expect.element(list.getByRole("option", { name: "Interne" })).toBeVisible();
    await expect.element(list.getByRole("option", { name: "propre" })).not.toBeInTheDocument();

    // Typed, the list narrows; a click takes the proposition.
    await field.fill("cli");
    await expect.element(list.getByRole("option", { name: "Interne" })).not.toBeInTheDocument();
    await list.getByRole("option", { name: "client" }).click();
    await expect
      .element(general.getByRole("button", { name: "Retirer le tag client" }))
      .toBeVisible();
    // The arrows choose one, Enter takes it; a word typed as another's keeps its case.
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(general.getByRole("button", { name: "Retirer le tag Interne" }))
      .toBeVisible();
    await general.getByRole("button", { name: "Retirer le tag Interne" }).click();
    await field.fill("CLIENT");
    await userEvent.keyboard("{Enter}");
    await general.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(general.getByText("Enregistré.")).toBeVisible();
    expect(sent).toMatchObject([{ tags: ["propre", "client"] }]);
  });

  it("takes the last tag off with Backspace, and takes no tag past the eighth", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [{ ...boutique, tags: ["a", "b", "c", "d", "e", "f", "g"] }],
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const field = general.getByRole("combobox", { name: "Tags" });
    await field.fill("h");
    await userEvent.keyboard("{Enter}");
    // Eight: the field takes no more.
    await expect.element(field).toBeDisabled();
    await general.getByRole("button", { name: "Retirer le tag h" }).click();
    await expect.element(field).toBeEnabled();
    await field.click();
    await userEvent.keyboard("{Backspace}");
    await expect
      .element(general.getByRole("button", { name: "Retirer le tag g" }))
      .not.toBeInTheDocument();
  });

  it("refuses a tag too long before asking", async () => {
    let patches = 0;
    worker.use(
      getRenameProjectMockHandler(() => {
        patches += 1;
        return boutique;
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const field = general.getByRole("combobox", { name: "Tags" });

    await field.fill("x".repeat(25));
    await userEvent.keyboard("{Enter}");
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText("24 caractères au plus par tag")).toBeVisible();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(patches).toBe(0);
  });

  it("says a name another project has under its field, and does not save it", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          boutique,
          { ...boutique, id: "0198f0b2-0000-7000-8000-0000000000fe", slug: "stock", name: "Stock" },
        ],
      }),
    );
    const screen = await renderApp(settings);
    const name = screen.getByRole("textbox", { name: "Nom", exact: true });

    await name.fill("stock");

    await expect
      .element(screen.getByText("Un projet s'appelle déjà « Stock » (identifiant stock)."))
      .toBeVisible();
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(screen.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
  });

  it("says under the name the refusal of a name the list does not show", async () => {
    worker.use(
      http.patch("*/projects/:projectId", () =>
        HttpResponse.json(
          { statusCode: 409, problem: "project_name_unavailable", message: "Taken" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(settings);
    const name = screen.getByRole("textbox", { name: "Nom", exact: true });

    await name.fill("Caché");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Un autre projet porte déjà ce nom.")).toBeVisible();
    await expect.element(name).toHaveFocus();
  });

  it("refuses an empty name before asking", async () => {
    let patches = 0;
    worker.use(
      getRenameProjectMockHandler(() => {
        patches += 1;
        return boutique;
      }),
    );
    const screen = await renderApp(settings);
    const name = screen.getByRole("textbox", { name: "Nom" }).first();

    await name.fill(" ");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Donnez un nom au projet")).toBeVisible();
    await expect.element(name).toHaveFocus();
    expect(patches).toBe(0);
  });

  it("opens the repository at the anchor #depot of its old links, which no application takes", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: [
              ...boutique.applications,
              {
                id: "0198f0b2-0000-7000-8000-0000000000c3",
                slug: "depot",
                name: "Dépôt",
                type: "api",
                group: null,
                missingSince: null,
                upcoming: false,
              },
            ],
          },
        ],
      }),
    );
    const screen = await renderApp(settings);
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    expect(document.querySelectorAll("#depot")).toHaveLength(0);

    await screen.router.navigate({
      to: "/projects/$project/settings",
      params: { project: "boutique" },
      hash: "depot",
    });
    const repository = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(repository).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Dépôt" }))
      .toHaveAttribute("aria-selected", "true");
    expect(document.querySelectorAll("#depot")).toHaveLength(1);
    expect(document.getElementById("depot")).toBe(repository.element());

    // Another tab leaves the anchor behind.
    await screen.getByRole("tab", { name: "Général" }).click();
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    expect(screen.router.state.location.hash).toBe("");
  });

  it("says the folders of apps/* that are not applications, and why", async () => {
    const read: ApplicationsRead = {
      branch: "main",
      devBranch: null,
      problem: null,
      changed: false,
      applications: boutique.applications,
      kinds: {},
      unrecognised: [
        { folder: "docs", reason: "no_package" },
        // An application of the project: its own page says it, not this list.
        { folder: "site", reason: "not_json" },
      ],
    };
    worker.use(getReadApplicationsMockHandler(read));
    const screen = await renderApp(settings);

    const others = screen.getByRole("list", { name: "Pas reconnues" });
    await expect.element(others.getByText("apps/docs")).toBeVisible();
    expect(others.getByRole("listitem").elements()).toHaveLength(1);
    await expect
      .element(others.getByText("Pas de package.json : ce dossier n'est pas une application."))
      .toBeVisible();
  });

  it("reads the list of the projects again once a read of apps/* changed the applications", async () => {
    const shipping = {
      id: "0198f0b2-0000-7000-8000-0000000000c4",
      slug: "shipping",
      name: "shipping",
      type: "api" as const,
      group: null,
      missingSince: null,
      upcoming: false,
    };
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getReadApplicationsMockHandler(() => {
        projects = [{ ...boutique, applications: [...boutique.applications, shipping] }];
        return {
          branch: "main",
          devBranch: null,
          problem: null,
          changed: true,
          applications: projects[0]!.applications,
          kinds: {},
          unrecognised: [],
        };
      }),
    );
    const screen = await renderApp(settings);

    // The sidebar lists the applications the project has: the one the read found comes in.
    await expect.element(screen.getByRole("link", { name: /^shipping/ })).toBeVisible();
  });

  it("deletes the project in two steps, and goes back to the projects", async () => {
    let deleted = 0;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getDeleteProjectMockHandler(() => {
        deleted += 1;
        projects = [];
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer le projet Boutique ?" });
    await expect
      .element(dialog.getByText("ses 2 environnements (Local, Production)"))
      .toBeVisible();
    await expect
      .element(dialog.getByText("ses 2 applications déclarées (API principale, Site)"))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await dialog.getByRole("textbox", { name: "Nom du projet" }).fill("boutique");
    await expect.element(dialog.getByRole("button", { name: "Supprimer Boutique" })).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Nom du projet" }).fill("Boutique");
    await dialog.getByRole("button", { name: "Supprimer Boutique" }).click();

    await expect.poll(() => screen.router.state.location.pathname).not.toBe(settings);
    expect(deleted).toBe(1);
  });

  describe("the download of its code, where its deletion sends to", () => {
    const branch = (name: string) => ({ name, head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" });
    const open = async (branches: string[]) => {
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...boutique,
              environments: boutique.environments.map((environment) =>
                environment.id === LOCAL
                  ? {
                      ...environment,
                      name: "Dev",
                      slug: "dev",
                      branch: "dev",
                      deployedByTool: true,
                    }
                  : environment,
              ),
            },
          ],
        }),
        http.get("*/projects/:projectId/repository", () =>
          HttpResponse.json({
            ...localRepository,
            workspace: { defaultBranch: "main", branches: branches.map(branch) },
          }),
        ),
      );
      return renderApp(`${settings}?tab=repository`);
    };

    it("gives the branch Dev runs, beside the main one", async () => {
      const screen = await open(["main", "dev"]);
      await expect.element(screen.getByText("Branche principale : main")).toBeVisible();
      const link = screen.getByRole("link", { name: "Télécharger le code de dev" });
      await expect.element(link).toHaveAttribute("download");
      const url = new URL(link.element().getAttribute("href")!, location.origin);
      expect(url.pathname).toMatch(/\/repository\/archive$/);
      expect(url.searchParams.get("branch")).toBe("dev");
    });

    it("gives the main branch when the repository has not that of Dev", async () => {
      const screen = await open(["main"]);
      await expect
        .element(screen.getByRole("link", { name: "Télécharger le code de main" }))
        .toBeVisible();
    });
  });

  describe("what its deletion erases (L16)", () => {
    const withDev: Project = {
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.id === LOCAL
          ? { ...environment, name: "Dev", slug: "dev", deployedByTool: true }
          : environment,
      ),
    };
    async function openDeletion(repository: Repository, of = withDev) {
      worker.use(
        getListProjectsMockHandler({ projects: [of] }),
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
      );
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
      return screen.getByRole("alertdialog", { name: "Supprimer le projet Boutique ?" });
    }

    it("says its repository lives only there, and that the base of Dev goes with its data", async () => {
      const dialog = await openDeletion(localRepository);

      await expect
        .element(
          dialog.getByText(
            "son dépôt, avec toutes ses branches et leurs commits : il n'existe que dans l'outil",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          dialog.getByText(
            "l'environnement Dev : ses applications s'arrêtent, leur base et ses données sont effacées",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByText("les changements pas encore commités")).toBeVisible();
      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).toBeVisible();
      // What it said before of every application, that of Dev included.
      await expect.element(dialog.getByText(/^Rien n'est supprimé/)).not.toBeInTheDocument();
    });

    it("says the remote repository stays", async () => {
      const dialog = await openDeletion(linkedRepository);

      await expect
        .element(
          dialog.getByText(
            "la copie de son dépôt dans l'outil ; le dépôt distant (https://github.com/equipe/boutique.git) reste",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).not.toBeInTheDocument();
    });

    it("erases nothing of a project with no repository, whose applications run elsewhere", async () => {
      const dialog = await openDeletion({ ...localRepository, createdAt: null, workspace: null });

      await expect.element(dialog.getByText(/^Rien n'est supprimé/)).toBeVisible();
      await expect.element(dialog.getByText("Supprimé pour de bon :")).not.toBeInTheDocument();
    });

    it("holds its title and its buttons in the screen of a phone on its side: its text scrolls", async () => {
      await browser.viewport(844, 390);
      onTestFinished(() => browser.viewport(1280, 800));
      const dialog = await openDeletion(localRepository);

      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).toBeInTheDocument();
      const title = dialog.getByRole("heading", { name: "Supprimer le projet Boutique ?" });
      await expect.element(title).toBeInViewport({ ratio: 1 });
      await expect
        .element(dialog.getByRole("button", { name: "Je veux supprimer Boutique" }))
        .toBeInViewport({ ratio: 1 });
      // The whole of it, not the part a focus scrolled to.
      const { top, bottom } = dialog.element().getBoundingClientRect();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(390);
    });
  });

  it("gives the focus back to its button when its deletion is cancelled, at either step", async () => {
    const screen = await renderApp(settings);
    const open = screen.getByRole("button", { name: "Supprimer le projet…" });

    await open.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(open).toHaveFocus();

    await open.click();
    await screen.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await screen.getByRole("button", { name: "Annuler" }).last().click();
    await expect.element(open).toHaveFocus();
    expect(screen.getByRole("alertdialog").elements()).toEqual([]);
  });

  it("says why it could not delete the project, and stays", async () => {
    worker.use(
      http.delete("*/projects/:projectId", () =>
        HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
    await screen.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Boutique");
    await screen.getByRole("button", { name: "Supprimer Boutique" }).click();

    await expect
      .element(screen.getByRole("alertdialog").getByRole("alert"))
      .toHaveTextContent("La suppression a échoué : down");
    expect(screen.router.state.location.pathname).toBe(settings);
  });
  describe("« Nouvelle application »", () => {
    const HEAD = localRepository.workspace!.branches[0]!.head;
    /**
     * A repository whose branch `main` (and `feature`) has apps/api and apps/docs, the API
     * listening on 3000 and the docs on 3001: what the dialog reads of it. `created` answers the
     * creation, and keeps what was sent.
     */
    function serveRepository(created?: (body: Record<string, unknown>) => Response) {
      const sent: Record<string, unknown>[] = [];
      const examples: Record<string, string> = {
        "apps/api/.env.example": "PORT=3000\n",
        "apps/docs/.env.example": "# Les docs\nPORT=3001\n",
      };
      worker.use(
        // A repository is there: the button is shown.
        getReadApplicationsMockHandler({
          branch: "main",
          devBranch: null,
          problem: null,
          changed: false,
          applications: boutique.applications,
          kinds: {},
          unrecognised: [],
        }),
        http.get("*/projects/:projectId/repository", () =>
          HttpResponse.json({
            ...localRepository,
            workspace: {
              defaultBranch: "main",
              branches: [
                { name: "main", head: HEAD },
                { name: "feature", head: HEAD },
              ],
            },
          }),
        ),
        http.get("*/projects/:projectId/repository/tree", ({ request }) => {
          const url = new URL(request.url);
          return HttpResponse.json({
            branch: url.searchParams.get("branch"),
            path: "apps",
            entries: ["api", "docs"].map((name) => ({
              name,
              path: `apps/${name}`,
              type: "folder",
            })),
          });
        }),
        http.get("*/projects/:projectId/repository/file", ({ request }) => {
          const path = new URL(request.url).searchParams.get("path")!;
          const content = examples[path];
          return content === undefined
            ? HttpResponse.json(
                { statusCode: 404, problem: "not_found", message: "No file" },
                { status: 404 },
              )
            : HttpResponse.json({
                branch: "main",
                path,
                sha: HEAD,
                commit: HEAD,
                size: content.length,
                encoding: "utf-8",
                content,
              });
        }),
        http.post("*/projects/:projectId/applications", async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          sent.push(body);
          return (
            created?.(body) ??
            HttpResponse.json(
              {
                application: {
                  id: "0198f0b2-0000-7000-8000-0000000000d1",
                  slug: body.slug,
                  name: body.name,
                  type: "api",
                  group: null,
                  missingSince: "2026-12-08T10:00:00.000Z",
                  upcoming: true,
                },
                files: [`apps/${String(body.slug)}/package.json`],
              },
              { status: 201 },
            )
          );
        }),
      );
      return sent;
    }

    it("says when no application type matches what is typed in the type list", async () => {
      serveRepository();
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });

      await dialog.getByRole("combobox", { name: "Type" }).fill("zzz");
      await expect.element(screen.getByText("Rien ne correspond à « zzz ».")).toBeVisible();
    });

    it("makes an application from its dialog: its folder from its name, the next free port, then the editor of its branch", async () => {
      const sent = serveRepository();
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const folder = dialog.getByRole("textbox", { name: /^Dossier/ });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await expect.element(folder).toHaveValue("facturation");
      await expect
        .element(dialog.getByRole("textbox", { name: "Port en local" }))
        .toHaveValue("3002");
      // A port another application listens on is said, not refused.
      const port = dialog.getByRole("textbox", { name: "Port en local" });
      await port.fill("3000");
      await expect.element(dialog.getByText(/^Déjà le port de /)).toBeVisible();
      await expect
        .element(dialog.getByRole("button", { name: "Créer l'application" }))
        .toBeEnabled();
      await port.fill("3002");
      await expect.element(dialog.getByText(/^Déjà le port de /)).not.toBeInTheDocument();
      await expect
        .element(dialog.getByRole("button", { name: "Branche" }))
        .toHaveTextContent("main");
      await expect
        .element(dialog.getByRole("combobox", { name: "Type" }))
        .toHaveValue("API (NestJS)");
      await folder.fill("billing");
      await dialog
        .getByRole("button", { name: "Revenir au dossier tiré du nom : apps/facturation" })
        .click();
      await expect.element(folder).toHaveValue("facturation");
      await folder.fill("billing");
      await dialog.getByRole("button", { name: "Branche" }).click();
      await screen.getByRole("option", { name: "feature" }).click();
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(screen.router.state.location.search).toEqual({ branch: "feature" });
      expect(sent).toEqual([
        {
          name: "Facturation",
          slug: "billing",
          type: "api",
          kind: "nestjs",
          port: 3002,
          branch: "feature",
        },
      ]);
    });

    it("makes a FastAPI application when the model of its extension is chosen", async () => {
      const sent = serveRepository();
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      const type = dialog.getByRole("combobox", { name: "Type" });
      await type.click();
      await screen.getByRole("option", { name: /^API \(FastAPI\)/ }).click();
      await expect.element(type).toHaveValue("API (FastAPI)");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(sent).toEqual([
        {
          name: "Facturation",
          slug: "facturation",
          type: "api",
          kind: "fastapi",
          port: 3002,
          branch: "main",
        },
      ]);
    });

    it("says a folder taken, by an application or on the branch, and a name the server refuses", async () => {
      serveRepository(() =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "application_name_taken",
            message: "The project has an application named Facturation",
            values: { name: "Facturation" },
          },
          { status: 409 },
        ),
      );
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const folder = dialog.getByRole("textbox", { name: /^Dossier/ });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await folder.fill("api");
      await expect
        .element(dialog.getByText("Déjà le dossier de l'application API principale."))
        .toBeVisible();
      await folder.fill("docs");
      await expect
        .element(dialog.getByText("apps/docs est déjà sur la branche main."))
        .toBeVisible();
      await folder.fill("Pas un dossier");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();
      await expect
        .element(dialog.getByText("Des minuscules, des chiffres et des tirets, une lettre d'abord"))
        .toBeVisible();
      await folder.fill("billing");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .element(dialog.getByText("Ce projet a déjà une application de ce nom."))
        .toBeVisible();
      await expect
        .element(dialog.getByRole("textbox", { name: "Nom" }))
        .toHaveAttribute("aria-invalid", "true");
      expect(screen.router.state.location.pathname).toBe(settings);
    });

    /** Boutique, with a protected environment on each of `branches`. */
    const locked = (branches: string[]): Project => ({
      ...boutique,
      environments: [
        ...boutique.environments,
        ...branches.map((branch, index) => ({
          ...boutique.environments[0]!,
          id: `0198f0b2-0000-7000-8000-0000000000e${index}`,
          slug: `prod-${index}`,
          name: `Production ${index}`,
          branch,
          protected: true,
        })),
      ],
    });

    it("leaves the branch of a protected environment out", async () => {
      serveRepository();
      worker.use(getListProjectsMockHandler({ projects: [locked(["main"])] }));
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const branch = dialog.getByRole("button", { name: "Branche" });

      await expect.element(branch).toHaveTextContent("feature");
      await branch.click();
      await expect
        .element(screen.getByRole("option", { name: /^main,/ }))
        .toHaveAttribute("aria-disabled", "true");
    });

    it("says when every branch is protected, and creates nothing", async () => {
      const sent = serveRepository();
      worker.use(getListProjectsMockHandler({ projects: [locked(["main", "feature"])] }));
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });

      await expect
        .element(
          dialog.getByText("Toutes les branches sont protégées : créez-en une depuis l'éditeur."),
        )
        .toBeVisible();
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await expect
        .element(dialog.getByRole("button", { name: "Créer l'application" }))
        .toBeDisabled();
      expect(sent).toEqual([]);
    });
  });
});

describe("the repository of a project", () => {
  const repositoryOf = (repository: Repository) =>
    http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository));

  it("makes one from scratch for a project that has none, then says its code lives only there", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(section.getByText("Ce projet n'a pas encore de dépôt.")).toBeVisible();
    await section.getByRole("textbox", { name: "Branche principale" }).fill("trunk");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect
      .element(section.getByText("Ce projet n'a pas encore de dépôt."))
      .not.toBeInTheDocument();
    // Its branches are managed in the editor (#490): the settings list none.
    expect(section.getByRole("list", { name: "Branches", exact: true }).query()).toBeNull();
    // That its code lives only there, the state of the project says it, in the header.
    await expect
      .element(
        screen
          .getByRole("group", { name: "État du projet" })
          .getByRole("link", { name: /^Sans dépôt distant : / }),
      )
      .toBeVisible();
    expect(sent).toEqual([{ start: "empty", defaultBranch: "trunk" }]);
  });

  it("reads again the branch of each environment once the repository is made: Production follows its main branch (J7)", async () => {
    let made = false;
    const production = (branch: string) => ({
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.slug === "production" ? { ...environment, branch } : environment,
      ),
    });
    worker.use(
      http.get("*/projects", () =>
        HttpResponse.json({ projects: [production(made ? "trunk" : "main")] }),
      ),
      http.put("*/projects/:projectId/repository", () => {
        made = true;
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    const productionRow = table.getByRole("row").filter({ hasText: "Production" });
    await expect.element(productionRow.getByText("main", { exact: true })).toBeVisible();
    await section.getByRole("textbox", { name: "Branche principale" }).fill("trunk");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.element(productionRow.getByText("trunk", { exact: true })).toBeVisible();
  });

  it("starts from a remote that exists, whatever the hidden branch field holds", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(linkedRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("textbox", { name: "Branche principale" }).fill("");
    await section
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    await expect
      .element(section.getByRole("textbox", { name: "Branche principale" }))
      .not.toBeInTheDocument();
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    // The branch of a repository that exists is its own: the schema's default, never the field.
    expect(sent).toEqual([
      {
        start: "remote",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/boutique.git" },
      },
    ]);
  });

  it("links an empty remote, and never shows the token again", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(linkedRepository);
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    // The token is given once, in a dialog: the form says it is given, never what it is.
    await section.getByRole("button", { name: "Indiquer le jeton" }).click();
    const dialog = screen.getByRole("dialog", { name: "Indiquer le jeton d'accès" });
    await dialog.getByLabelText("Jeton d'accès").fill("ghp_a-token-3f9a");
    await dialog.getByRole("button", { name: "Valider" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(section.getByText("Jeton indiqué : il ne sera plus affiché."))
      .toBeVisible();
    expect(document.body.innerHTML).not.toContain("ghp_a-token-3f9a");
    await section.getByRole("button", { name: "Relier le dépôt" }).click();

    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    await expect.element(section.getByText("3f9a")).toBeVisible();
    // The remote is asked whether it answers with the token.
    await expect
      .element(section.getByText("Connecté : le dépôt répond avec ce jeton."))
      .toBeVisible();
    // The state of the project, in the header, says no more that the code has no remote.
    await expect
      .element(screen.getByRole("link", { name: /^Sans dépôt distant : / }))
      .not.toBeInTheDocument();
    await expect
      .element(
        screen.getByRole("group", { name: "État du projet" }).getByRole("link", {
          name: /^Dépôt distant : https:\/\/github\.com\/equipe\/boutique\.git/,
        }),
      )
      .toBeVisible();
    expect(sent).toEqual([
      { url: "https://github.com/equipe/boutique.git", token: "ghp_a-token-3f9a" },
    ]);
  });

  it("says which right the token lacks when the workflow file is refused", async () => {
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", () =>
        HttpResponse.json(
          { statusCode: 424, problem: "remote_workflows", message: "workflows" },
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByRole("button", { name: "Relier le dépôt" }).click();
    await expect.element(section.getByText(/ajoutez « Workflows »/)).toBeVisible();
  });

  it("offers the CI of the host of the address, and asks for it once ticked", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(linkedRepository);
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const address = section.getByRole("textbox", { name: "Adresse du dépôt" });
    await address.fill("https://git.example.test/equipe/boutique.git");
    await expect.element(section.getByRole("checkbox")).not.toBeInTheDocument();
    await address.fill("https://gitlab.com/equipe/boutique.git");
    await expect
      .element(section.getByRole("checkbox", { name: "Ajouter une CI (GitLab CI)" }))
      .not.toBeChecked();
    await address.fill("https://github.com/equipe/boutique.git");
    await section.getByRole("checkbox", { name: "Ajouter une CI (GitHub Actions)" }).click();
    await section.getByRole("button", { name: "Relier le dépôt" }).click();
    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    expect(sent).toEqual([{ url: "https://github.com/equipe/boutique.git", ci: "github" }]);
  });

  it("unlinks the repository once confirmed", async () => {
    let calls = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.delete("*/projects/:projectId/repository/remote", () => {
        calls += 1;
        return HttpResponse.json(localRepository);
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Délier le dépôt" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Délier le dépôt ?" });
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(calls).toBe(0);
    await section.getByRole("button", { name: "Délier le dépôt" }).click();
    await dialog.getByRole("button", { name: "Délier", exact: true }).click();
    await expect.element(section.getByRole("button", { name: "Relier le dépôt" })).toBeVisible();
    expect(calls).toBe(1);
  });

  it("says why the remote is refused: not empty", async () => {
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", () =>
        HttpResponse.json(
          { statusCode: 409, problem: "remote_not_empty", message: "not empty" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByRole("button", { name: "Relier le dépôt" }).click();
    await expect
      .element(section.getByRole("alert"))
      .toHaveTextContent(
        "Ce dépôt n'est pas vide : donnez un dépôt vide, ou partez d'un dépôt existant.",
      );
  });

  it("asks the token for the rights of the host of the address (ADR 0029)", async () => {
    const push =
      "Droits nécessaires : lire et pousser sur ce dépôt, rien d'autre. Il est chiffré, et ne revient jamais à la page.";
    const github =
      "Droits nécessaires : lire et pousser sur ce dépôt. Sur GitHub, un jeton à granularité fine avec « Contents » en lecture et écriture, rien d'autre. Il est chiffré, et ne revient jamais à la page.";
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    const token = section.getByLabelText("Jeton d'accès");
    await expect.element(token).toHaveAccessibleDescription(push);
    const address = section.getByRole("textbox", { name: "Adresse du dépôt" });
    await address.fill("https://github.com/equipe/boutique.git");
    await expect.element(token).toHaveAccessibleDescription(github);
    await address.fill("https://gitlab.com/equipe/boutique.git");
    await expect
      .element(token)
      .toHaveAccessibleDescription(
        "Droits nécessaires : lire et pousser sur ce dépôt. Sur GitLab, un jeton avec les portées « read_api » et « write_repository ». Il est chiffré, et ne revient jamais à la page.",
      );
    // Any other host is known once linked: the push alone until then.
    await address.fill("https://git.example.com/equipe/boutique.git");
    await expect.element(token).toHaveAccessibleDescription(push);
    await screen.unmount();

    // A new token, for the host recognized.
    worker.use(repositoryOf(linkedRepository));
    const linked = await renderApp(repositoryTab);
    await linked.getByRole("button", { name: "Remplacer le jeton" }).click();
    await expect
      .element(linked.getByRole("dialog").getByLabelText("Jeton d'accès"))
      .toHaveAccessibleDescription(github);
    await linked.unmount();

    worker.use(
      repositoryOf({
        ...linkedRepository,
        remote: { ...linkedRepository.remote!, host: { kind: "forgejo", chosen: false } },
      }),
    );
    const forgejo = await renderApp(repositoryTab);
    await forgejo.getByRole("button", { name: "Remplacer le jeton" }).click();
    await expect
      .element(forgejo.getByRole("dialog").getByLabelText("Jeton d'accès"))
      .toHaveAccessibleDescription(
        "Droits nécessaires : lire et pousser sur ce dépôt. Sur Forgejo, un jeton avec la portée « repository » en lecture et écriture, rien d'autre. Il est chiffré, et ne revient jamais à la page.",
      );
  });

  it("says whether the remote answers with its token, and asks again on demand (#546)", async () => {
    let state = "auth";
    worker.use(
      repositoryOf(linkedRepository),
      http.get("*/projects/:projectId/repository/connection", () =>
        HttpResponse.json({ state, checkedAt: "2026-12-21T08:00:00.000Z" }),
      ),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await expect
      .element(section.getByText("Le dépôt refuse le jeton : remplacez-le."))
      .toBeVisible();
    state = "unreachable";
    await section.getByRole("button", { name: "Vérifier la connexion à nouveau" }).click();
    await expect
      .element(
        section.getByText("Le dépôt ne répond pas : vérifiez son adresse, ou réessayez plus tard."),
      )
      .toBeVisible();
    state = "connected";
    await section.getByRole("button", { name: "Vérifier la connexion à nouveau" }).click();
    await expect
      .element(section.getByText("Connecté : le dépôt répond avec ce jeton."))
      .toBeVisible();
  });

  it("says when the connection cannot be checked, the execution server down", async () => {
    worker.use(
      repositoryOf(linkedRepository),
      http.get("*/projects/:projectId/repository/connection", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "down" },
          { status: 503 },
        ),
      ),
    );
    const screen = await renderApp(repositoryTab);
    await expect
      .element(
        screen.getByText(
          "La connexion n'a pas pu être vérifiée : le serveur d'exécution ne répond pas.",
        ),
      )
      .toBeVisible();
  });

  it("replaces the token, and says when the remote refuses the new one", async () => {
    let tries = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/token", () => {
        tries += 1;
        return tries === 1
          ? HttpResponse.json(
              { statusCode: 424, problem: "remote_auth", message: "refused" },
              { status: 424 },
            )
          : HttpResponse.json({
              ...linkedRepository,
              remote: { ...linkedRepository.remote!, tokenHint: "77aa" },
            });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Remplacer le jeton" }).click();
    const dialog = screen.getByRole("dialog", { name: "Remplacer le jeton" });
    await dialog.getByLabelText("Jeton d'accès").fill("ghp_wrong-0000");
    await dialog.getByRole("button", { name: "Valider" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );
    await dialog.getByLabelText("Jeton d'accès").fill("ghp_right-77aa");
    await dialog.getByRole("button", { name: "Valider" }).click();
    await expect.element(section.getByText("77aa")).toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("says what serves the remote (ADR 0029)", async () => {
    const hostOf = (host: NonNullable<Repository["remote"]>["host"]) => ({
      ...linkedRepository,
      remote: { ...linkedRepository.remote!, host },
    });
    let repository = hostOf({ kind: "github", chosen: false });
    worker.use(http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const host = section.getByRole("definition").filter({ hasText: /^GitHub ·/ });
    await expect.element(host).toHaveTextContent("GitHub · reconnu");
    await screen.unmount();

    repository = hostOf({ kind: "gitlab", chosen: false });
    const gitlab = await renderApp(repositoryTab);
    await expect
      .element(gitlab.getByRole("definition").filter({ hasText: /^GitLab ·/ }))
      .toHaveTextContent("GitLab · reconnu");
    await gitlab.unmount();

    repository = hostOf({ kind: "git", chosen: true });
    const again = await renderApp(repositoryTab);
    const git = again.getByRole("definition").filter({ hasText: /^Serveur git/ });
    await expect.element(git).toHaveTextContent("Serveur git sans interface · choisi");
    await again.unmount();

    // Not reached at the link: said as such, to correct by hand.
    repository = hostOf(null);
    const unknown = await renderApp(repositoryTab);
    await expect
      .element(unknown.getByText("Pas encore reconnu : corrigez-le à la main."))
      .toBeVisible();
  });

  it("corrects the host by hand, and recognizes it again from the address (ADR 0029)", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/host", async ({ request }) => {
        const body = (await request.json()) as { host: string };
        sent.push(body);
        return body.host === "auto"
          ? HttpResponse.json(
              { statusCode: 424, problem: "remote_unreachable", message: "unreachable" },
              { status: 424 },
            )
          : HttpResponse.json({
              ...linkedRepository,
              remote: { ...linkedRepository.remote!, host: { kind: body.host, chosen: true } },
            });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Corriger l'hébergeur" }).click();
    const choice = section.getByRole("combobox", { name: "Hébergeur" });
    await expect.element(choice).toHaveValue("github");
    await choice.selectOptions("Gitea");
    await section.getByRole("button", { name: "Enregistrer l'hébergeur" }).click();

    const gitea = "Gitea · choisi";
    await expect
      .element(section.getByRole("definition").filter({ hasText: /^Gitea ·/ }))
      .toHaveTextContent(gitea);
    await expect.element(choice).not.toBeInTheDocument();

    await section.getByRole("button", { name: "Corriger l'hébergeur" }).click();
    await section
      .getByRole("combobox", { name: "Hébergeur" })
      .selectOptions("Le reconnaître depuis l'adresse");
    await section.getByRole("button", { name: "Enregistrer l'hébergeur" }).click();
    await expect
      .element(section.getByRole("alert"))
      .toHaveTextContent(
        "Le dépôt distant ne répond pas. Rien n'est perdu : votre brouillon est gardé, et le commit pourra être refait quand il répondra.",
      );
    // Refused: the choice stays as it was.
    await expect
      .element(section.getByRole("definition").filter({ hasText: /^Gitea ·/ }))
      .toHaveTextContent(gitea);
    expect(sent).toEqual([{ host: "gitea" }, { host: "auto" }]);
  });

  it("sets the convention of the titles of commits, and refuses a regular expression that does not read (ADR 0020)", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/commit-convention", async ({ request }) => {
        const body = await request.json();
        sent.push(body);
        return HttpResponse.json({ ...linkedRepository, commitConvention: body });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const form = screen.getByRole("form", { name: "Convention des commits" });
    await expect
      .element(form.getByRole("button", { name: "Aucune" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(form.getByRole("button", { name: "Enregistrer" })).toBeDisabled();

    await form.getByRole("button", { name: "Expression régulière" }).click();
    await form.getByRole("textbox", { name: "Expression régulière" }).fill("([A-Z]");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(form.getByText("Cette expression régulière ne se lit pas")).toBeVisible();
    expect(sent).toEqual([]);

    await form.getByRole("textbox", { name: "Expression régulière" }).fill("^\\[[A-Z]+-\\d+\\] ");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(form.getByRole("status")).toHaveTextContent("Enregistré.");
    expect(sent).toEqual([{ kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " }]);

    await form.getByRole("button", { name: "Conventional Commits" }).click();
    await expect.element(form.getByText(/type\(portée\): description/)).toBeVisible();
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ kind: "conventional" });
  });

  it("fetches the remote now", async () => {
    let fetches = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.post("*/projects/:projectId/repository/fetch", () => {
        fetches += 1;
        return HttpResponse.json({
          ...linkedRepository,
          workspace: {
            defaultBranch: "main",
            branches: [
              ...linkedRepository.workspace!.branches,
              { name: "staging", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
            ],
          },
        });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Récupérer maintenant" }).click();
    await expect.poll(() => fetches).toBe(1);
  });

  it("still shows the remote while the executor does not answer", async () => {
    worker.use(repositoryOf({ ...linkedRepository, workspace: null }));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    await expect
      .element(
        section.getByText(
          "Le serveur d'exécution ne répond pas : les branches ne se lisent pas pour l'instant.",
        ),
      )
      .toBeVisible();
    await expect.element(section.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });
});

describe("the branches of the environments", () => {
  it("shows the branch of each environment and its protection, set in its form", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: boutique.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(repositoryTab);
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    await expect.element(table.getByRole("row", { name: /Production main oui/ })).toBeVisible();
    await expect.element(table.getByRole("row", { name: /Local — non/ })).toBeVisible();
    await expect
      .element(table.getByRole("link", { name: "Modifier Production" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings");
  });

  it("says whether the host protects the branch of each environment, and when it leaves open one the tool protects (#570)", async () => {
    const withBranches = {
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.slug === "production"
          ? { ...environment, branch: "main", protected: true }
          : { ...environment, branch: "dev" },
      ),
    };
    const asked: string[] = [];
    worker.use(
      getListProjectsMockHandler({ projects: [withBranches] }),
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({
          ...linkedRepository,
          workspace: {
            defaultBranch: "main",
            branches: ["main", "dev"].map((name) => ({
              name,
              head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
            })),
          },
        }),
      ),
      getReadBranchProtectionMockHandler(({ request }) => {
        const branch = new URL(request.url).searchParams.get("branch")!;
        asked.push(branch);
        return branch === "main"
          ? { branch, state: "unprotected" }
          : {
              branch,
              state: "unknown",
              reason: "the token cannot read the protection of branches",
            };
      }),
    );
    const screen = await renderApp(repositoryTab);
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    const row = (name: string) => table.getByRole("row").filter({ hasText: name });

    await expect
      .element(row("Production"))
      .toMatchTextContent(/L'hébergeur ne la protège pas : un push n'y est pas refusé\./);
    await expect.element(row("Dev")).toMatchTextContent(/Hébergeur : non lue/);
    await expect
      .element(row("Dev"))
      .toMatchTextContent(/the token cannot read the protection of branches/);
    expect(new Set(asked)).toEqual(new Set(["main", "dev"]));
  });

  it("asks the host nothing without a remote", async () => {
    const asked: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
      getReadBranchProtectionMockHandler(({ request }) => {
        asked.push(request.url);
        return { branch: "main", state: "no_remote" };
      }),
    );
    const screen = await renderApp(repositoryTab);
    await expect
      .element(screen.getByRole("table", { name: "Branches des environnements" }))
      .toBeVisible();

    expect(asked).toEqual([]);
  });

  it("says which branch the repository does not have, made by the first merge into it (ADR 0048)", async () => {
    const production = boutique.environments.find(
      (environment) => environment.slug === "production",
    )!;
    const withBranches = {
      ...boutique,
      environments: [
        ...boutique.environments.map((environment) =>
          environment.slug === "production"
            ? { ...environment, branch: "main", protected: true }
            : { ...environment, branch: "dev" },
        ),
        {
          ...production,
          id: "01a2779a-9615-7593-806a-c15dbea57c00",
          slug: "staging",
          name: "Staging",
          branch: "staging",
          protected: true,
        },
      ],
    };
    const branches = (...names: string[]) =>
      names.map((name) => ({ name, head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" }));
    let repository: Repository = {
      ...localRepository,
      workspace: { defaultBranch: "main", branches: branches("main", "dev") },
    };
    worker.use(
      getListProjectsMockHandler({ projects: [withBranches] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
    );
    const screen = await renderApp(repositoryTab);
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    const branchOf = (screen: { getByRole: typeof table.getByRole }, name: string) =>
      screen
        .getByRole("table", { name: "Branches des environnements" })
        .getByRole("row")
        .filter({ hasText: name })
        .getByRole("cell")
        .nth(1);
    await expect
      .element(branchOf(screen, "Staging"))
      .toHaveTextContent("staging absente : créée par la première fusion dedans");
    await expect.element(table.getByRole("row", { name: /Production main oui/ })).toBeVisible();
    expect(table.getByText(/absente/).elements()).toHaveLength(1);
    await screen.unmount();

    // Whatever the host: the merge makes the branch, in the tool.
    repository = { ...linkedRepository, workspace: repository.workspace };
    const github = await renderApp(repositoryTab);
    await expect
      .element(branchOf(github, "Staging"))
      .toHaveTextContent("staging absente : créée par la première fusion dedans");
    await github.unmount();

    // The executor does not answer: what the repository has is not known, nothing is said.
    repository = { ...localRepository, workspace: null };
    const down = await renderApp(repositoryTab);
    await expect
      .element(down.getByText("Le serveur d'exécution ne répond pas", { exact: false }))
      .toBeVisible();
    expect(down.getByText(/absente/).query()).toBeNull();
  });
});
