// The extensions of the instance (ADR 0036): the page at the bottom of the sidebar, in cards, and the
// same seen from a project, its own first; the page of one, with the applications that use it, its
// update and its removal, refused while it is used; the import from a public GitHub repository.
import "./styles.css";
import { type Message, messageText } from "@repo/extensions/messages";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import {
  getGetRepositoryMockHandler,
  getListExtensionsMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type {
  ExtensionItem,
  Extensions,
  ExtensionSources,
  Marketplace,
} from "#src/api/generated/api.schemas";
import {
  localRepository,
  MAIN_API,
  noRepository,
  PROJECT,
  project,
  signedIn,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const fastapi: ExtensionItem = {
  id: "fastapi",
  name: "FastAPI",
  version: "1.1.0",
  description: "A Python API, with SQLAlchemy over the tables of the project.",
  type: "app-kind",
  tier: "official",
  source: {
    repository: "neithly-com/neithly-studio-extensions",
    folder: "fastapi",
    ref: "v1.1.0",
    commit: "b".repeat(40),
    installedAt: "2026-12-20T00:30:00.000Z",
  },
  family: "api",
  language: "python",
  model: true,
  targets: [],
  planSettings: [],
  icon: null,
  banner: null,
  tools: [
    { name: "python", version: "3.13.18" },
    { name: "uv", version: "0.14.0" },
  ],
  uses: [
    {
      projectId: PROJECT,
      projectSlug: "boutique",
      projectName: "Boutique",
      applicationId: MAIN_API,
      applicationName: "API principale",
      folder: "api",
    },
  ],
};

const django: ExtensionItem = {
  id: "django",
  name: "Django",
  version: "1.0.0",
  description: "A Python API with Django.",
  type: "app-kind",
  tier: "community",
  source: {
    repository: "someone/extensions",
    folder: "django",
    ref: "v1.0.0",
    commit: "a".repeat(40),
    installedAt: "2026-12-20T01:00:00.000Z",
  },
  family: "api",
  language: "python",
  model: true,
  targets: [],
  planSettings: [],
  icon: null,
  banner: null,
  tools: [],
  uses: [],
};

const listed: Extensions = { extensions: [fastapi, django], unread: 0 };

// A module (ADR 0051), added to NestJS applications, its plan picked by two settings.
const basicAuth: ExtensionItem = {
  ...django,
  id: "basic-auth",
  name: "Basic Auth",
  description: "Sign in with an email and a password.",
  type: "module",
  tier: "official",
  family: null,
  language: null,
  model: false,
  targets: ["nestjs"],
  planSettings: [
    {
      name: "registration",
      options: [],
      default: true,
      label: { en: "Sign up", fr: "Inscription" },
    },
    { name: "session", options: ["token", "cookie"], default: "token", label: null },
  ],
};

const sources = (version: string, ref = `v${version}`): ExtensionSources => ({
  repository: "someone/extensions",
  defaultBranch: "main",
  tags: [ref, "v1.0.0"].filter((tag, index, all) => all.indexOf(tag) === index),
  ref,
  commit: "b".repeat(40),
  extensions: [
    {
      folder: "django",
      id: "django",
      name: "Django",
      version,
      description: "A Python API with Django.",
      tools: [],
      problem: null,
      installed: "1.0.0",
      compatible: null,
    },
    {
      folder: "vite",
      id: "vite",
      name: "Vite",
      version: "2.0.0",
      description: null,
      tools: [],
      problem: "built_in",
      installed: null,
      compatible: null,
    },
  ],
});

// The marketplace (ADR 0051): Basic Auth, whose newest version needs a newer tool, and the
// version of FastAPI installed here, revoked. Django, imported from its repository, is not listed.
const listedVersion = (version: string, more: object = {}) => ({
  version,
  tag: `v${version}`,
  commit: "c".repeat(40),
  published: "2026-12-20T18:00:00.000Z",
  revoked: false,
  verified: true,
  targets: ["nestjs"],
  permissions: {
    hooks: ["nestjs.imports@1"],
    tables: ["basic_auth_users"],
    routes: ["POST /auth/login"],
  },
  engines: { plan: "1" },
  docs: {
    icon: null,
    banner: null,
    screenshots: [],
    readme: null,
    changelog: null,
    locales: {},
  },
  ...more,
});

/** What the registry says of maintenance when nobody said anything. */
const nothingSaid = {
  maintenance: null,
  replacement: null,
  signals: { lastRelease: null, stale: false, incompatible: false },
} as const;

const market: Marketplace = {
  fetchedAt: "2026-12-20T19:00:00.000Z",
  stale: false,
  extensions: [
    {
      id: "neithly-com/basic-auth",
      key: "neithly-com--basic-auth",
      kind: "module",
      name: "Basic Auth",
      description: "Sign in with an email and a password.",
      author: "neithly-com",
      categories: ["auth"],
      license: "MIT",
      homepage: null,
      repository: "neithly-com/neithly-studio-extensions",
      path: "modules/basic-auth",
      icon: null,
      badges: ["official", "verified"],
      installs: null,
      latest: "1.2.0",
      offered: "1.1.0",
      installed: null,
      ...nothingSaid,
      versions: [
        listedVersion("1.2.0"),
        listedVersion("1.1.0", {
          tag: "v1.3.0",
          provides: ["auth.user@1", "auth.password@1"],
          requires: [{ extension: "neithly-com/permissions", range: "^1.0.0" }],
          conflicts: [
            {
              extension: "acme-corp/auth-express",
              reason: { en: "Same table of users.", fr: "Même table d'utilisateurs." },
            },
          ],
          integrates: [{ extension: "neithly-com/mailer" }],
        }),
      ],
    },
    {
      id: "neithly-com/fastapi",
      key: "fastapi",
      kind: "app-kind",
      name: "FastAPI",
      description: null,
      author: "neithly-com",
      categories: [],
      license: "MIT",
      homepage: null,
      repository: "neithly-com/neithly-studio-extensions",
      path: "fastapi",
      icon: null,
      badges: ["official"],
      installs: null,
      latest: "1.2.0",
      offered: "1.2.0",
      installed: "1.1.0",
      ...nothingSaid,
      versions: [listedVersion("1.2.0"), listedVersion("1.1.0", { revoked: true })],
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListExtensionsMockHandler(listed),
  http.get("*/extensions/sources", () => HttpResponse.json(sources("1.0.0"))),
  http.get("*/marketplace", () => HttpResponse.json(market)),
);

describe("the extensions page", () => {
  it("is at the bottom of the sidebar, and shows each extension in a card", async () => {
    const screen = await renderApp("/");
    await screen.getByRole("link", { name: "Extensions", exact: true }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Extensions", level: 1 }))
      .toBeVisible();
    // A line of 30 px, as the controls of a list: the title is where every page has it.
    const title = screen.getByRole("heading", { name: "Extensions", level: 1 }).element();
    expect(title.getBoundingClientRect().height).toBeCloseTo(30, 0);
    // No project open: all of them at once, in no section.
    await expect
      .element(screen.getByRole("region", { name: "Utilisées par Boutique" }))
      .not.toBeInTheDocument();
    const card = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(card.getByText("Officielle", { exact: true })).toBeVisible();
    await expect.element(card.getByText("1 application", { exact: true })).toBeVisible();
    await expect.element(card.getByText("1.1.0", { exact: true })).toBeVisible();
    await expect.element(card.getByText("neithly-com/neithly-studio-extensions")).toBeVisible();
    const other = screen.getByRole("listitem").filter({ hasText: "Django" });
    await expect.element(other.getByText("someone/extensions")).toBeVisible();
  });

  // The tool ships none (ADR 0036): a new instance learns where the official ones are.
  it("says where the official extensions are when none is installed", async () => {
    worker.use(getListExtensionsMockHandler({ extensions: [], unread: 0 }));
    const screen = await renderApp("/extensions");

    await expect.element(screen.getByText(/neithly-com\/neithly-studio-extensions/)).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "FastAPI" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Aucune extension installée" }))
      .toBeVisible();
    // Nothing to filter yet: the search and the import stay, the chips do not.
    await expect
      .element(screen.getByRole("button", { name: "Origine tous" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Découvrir" }).click();
    await expect
      .element(screen.getByRole("tab", { name: "Découvrir" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("filters the cards by who stands behind them", async () => {
    const screen = await renderApp("/extensions");
    await screen.getByRole("button", { name: "Origine tous" }).click();
    await screen.getByRole("menuitemcheckbox", { name: "Communautaires" }).click();

    await expect.element(screen.getByRole("link", { name: "Django" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "FastAPI" })).not.toBeInTheDocument();
  });

  it("tells the type of each card of « Découvrir » as « Installées » does, from the same component", async () => {
    const screen = await renderApp("/extensions?view=discover");

    const module = screen.getByRole("listitem").filter({ hasText: "Basic Auth" });
    await expect.element(module.getByText("Module", { exact: true })).toBeVisible();
    const kind = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(kind.getByText("Type d'application", { exact: true })).toBeVisible();
    // The registry's list says no language, family nor tool: no empty tag stands for them.
    expect(kind.element().querySelectorAll("ul li")).toHaveLength(1);
  });

  it("tells the language, the family and the tools of a card of « Découvrir » when the index gives them", async () => {
    const [basic, fast] = market.extensions as [
      Marketplace["extensions"][number],
      Marketplace["extensions"][number],
    ];
    const told = (version: string) =>
      listedVersion(version, {
        family: "api",
        language: "python",
        tools: [
          { name: "python", version: "3.13.18" },
          { name: "uv", version: "0.14.0" },
        ],
      });
    worker.use(
      http.get("*/marketplace", () =>
        HttpResponse.json({
          ...market,
          extensions: [basic, { ...fast, versions: [told("1.2.0"), told("1.1.0")] }],
        }),
      ),
    );
    const screen = await renderApp("/extensions?view=discover");

    const card = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(card.getByText("python", { exact: true })).toBeVisible();
    await expect.element(card.getByText("API", { exact: true })).toBeVisible();
    await expect.element(card.getByText("python, uv", { exact: true })).toBeVisible();
    // A module of the same list, which gives none, keeps the type alone.
    const module = screen.getByRole("listitem").filter({ hasText: "Basic Auth" });
    expect(module.element().querySelectorAll("ul li")).toHaveLength(1);
  });

  describe("an extension its author or the registry says is not maintained", () => {
    const [basic, fast] = market.extensions as [
      Marketplace["extensions"][number],
      Marketplace["extensions"][number],
    ];
    const said = {
      status: "unmaintained",
      message: "Remplacée par Basic Auth.",
      since: "2026-12-03",
      by: "author",
    } as const;
    const withFastapiUnmaintained = (more: Partial<typeof fast> = {}) =>
      worker.use(
        http.get("*/marketplace", () =>
          HttpResponse.json({
            ...market,
            extensions: [
              basic,
              {
                ...fast,
                maintenance: said,
                replacement: {
                  id: "neithly-com/basic-auth",
                  key: "basic-auth",
                  name: "Basic Auth",
                },
                ...more,
              },
            ],
          }),
        ),
      );

    it("is said on its card, with the one to use instead, and on its page, which still lets it be", async () => {
      withFastapiUnmaintained();
      const screen = await renderApp("/extensions");
      await expect.element(screen.getByText("Non maintenue", { exact: true })).toBeVisible();
      await screen.getByRole("link", { name: "FastAPI" }).click();
      // The mark is beside its name and version too, not only in the notice.
      await expect.element(screen.getByText("Non maintenue", { exact: true })).toBeVisible();
      const notice = screen.getByRole("alert").filter({ hasText: "n'est plus maintenue" });
      await expect.element(notice).toBeVisible();
      await expect
        .element(notice.getByText(/Déclaré par son auteur le 3 décembre 2026/))
        .toBeVisible();
      await expect.element(notice.getByText(/« Remplacée par Basic Auth\. »/)).toBeVisible();
      await expect.element(notice.getByRole("link", { name: "Voir Basic Auth" })).toBeVisible();
      // A revoked version is something else (this FastAPI is on one): it keeps its own words.
      await expect.element(screen.getByText(/a retiré la version/)).toBeVisible();
    });

    it("goes after the others in the marketplace, and can be hidden", async () => {
      withFastapiUnmaintained();
      const screen = await renderApp("/extensions?view=discover");
      await expect.element(screen.getByRole("link", { name: "FastAPI" })).toBeVisible();
      const names = screen.getByRole("heading", { level: 3 }).all();
      expect(names.map((each) => each.element().textContent)).toEqual(["Basic Auth", "FastAPI"]);
      await screen.getByRole("button", { name: "Masquer les extensions non maintenues" }).click();
      await expect.element(screen.getByRole("link", { name: "FastAPI" })).not.toBeInTheDocument();
      await expect.element(screen.getByRole("link", { name: "Basic Auth" })).toBeVisible();
    });

    it("marks, on the Dependencies tab, an extension it needs that is not maintained", async () => {
      worker.use(
        http.get("*/marketplace", () =>
          HttpResponse.json({
            ...market,
            extensions: [
              ...market.extensions,
              {
                ...market.extensions[0]!,
                id: "neithly-com/permissions",
                key: "neithly-com--permissions",
                name: "Permissions",
                maintenance: said,
                path: "modules/permissions",
              },
            ],
          }),
        ),
      );
      const screen = await renderApp(
        "/extensions/neithly-com--basic-auth?view=discover&tab=dependencies",
      );
      await expect.element(screen.getByText("^1.0.0")).toBeVisible();
      const needed = screen.getByText("^1.0.0").element().closest("li")!;
      await expect.poll(() => needed.textContent).toContain("Non maintenue");
    });

    it("is only hinted at by a year without release: the card stays as it is", async () => {
      withFastapiUnmaintained({
        maintenance: null,
        replacement: null,
        signals: {
          lastRelease: "2025-10-01T00:00:00.000Z",
          stale: true,
          incompatible: false,
        },
      });
      const screen = await renderApp("/extensions");
      await expect.element(screen.getByText(/Aucune version depuis \d+ mois/)).toBeVisible();
      await expect
        .element(screen.getByText("Non maintenue", { exact: true }))
        .not.toBeInTheDocument();
      await screen.getByRole("link", { name: "FastAPI" }).click();
      await expect.element(screen.getByText("n'est plus maintenue")).not.toBeInTheDocument();
    });
  });

  it("keeps one order under a project, and says on the card which extensions it uses", async () => {
    const screen = await renderApp("/projects/boutique");
    await screen.getByRole("link", { name: "Extensions", exact: true }).click();

    // By name, as with no project: no section of its own, nothing moves.
    await expect.element(screen.getByRole("link", { name: "FastAPI" })).toBeVisible();
    const names = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map((heading) => heading.textContent);
    expect(names.indexOf("Django")).toBeLessThan(names.indexOf("FastAPI"));
    expect(screen.getByText("Utilisée par ce projet").elements()).toHaveLength(1);
    expect(screen.router.state.location.search).toMatchObject({ project: "boutique" });
  });
});

describe("the icon and the banner an author gives", () => {
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>`;
  const withImages = {
    ...fastapi,
    icon: "/extensions/fastapi/images/icon?v=1.1.0",
    banner: "/extensions/fastapi/images/banner?v=1.1.0",
  };
  const imageOf = (card: { element(): Element }) => card.element().querySelector("img");

  it("shows the icon on its card, in place of the mark of its type", async () => {
    worker.use(
      getListExtensionsMockHandler({
        extensions: [withImages, django],
        unread: 0,
      }),
      http.get(
        "*/extensions/fastapi/images/:kind",
        () =>
          new HttpResponse(drawing, {
            headers: { "Content-Type": "image/svg+xml" },
          }),
      ),
    );
    const screen = await renderApp("/extensions");

    const card = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect
      .poll(() => imageOf(card)?.getAttribute("src"))
      .toBe("/api/extensions/fastapi/images/icon?v=1.1.0");
    // One that gives none keeps the mark of its type.
    const other = screen.getByRole("listitem").filter({ hasText: "Django" });
    expect(imageOf(other)).toBeNull();
    expect(other.element().querySelector("svg")).not.toBeNull();
  });

  it("takes the icon of its listing when the installed version brings none", async () => {
    // A version published before icons were allowed: the card and the page keep the face the
    // marketplace gives it (the installed one has `icon: null`).
    const listedIcon = "https://raw.example/fastapi/icon.svg";
    worker.use(
      http.get("*/marketplace", () =>
        HttpResponse.json({
          ...market,
          extensions: market.extensions.map((item) =>
            item.key === "fastapi" ? { ...item, icon: listedIcon } : item,
          ),
        }),
      ),
      http.get(
        listedIcon,
        () => new HttpResponse(drawing, { headers: { "Content-Type": "image/svg+xml" } }),
      ),
    );
    const screen = await renderApp("/extensions");

    const card = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.poll(() => imageOf(card)?.getAttribute("src")).toBe(listedIcon);
    // Django is not listed: nothing to take, it keeps the mark of its type.
    expect(imageOf(screen.getByRole("listitem").filter({ hasText: "Django" }))).toBeNull();
  });

  it("falls back to the mark of its type when the tool refuses the file", async () => {
    worker.use(
      // Another address than the other tests, whose image the browser keeps and would not ask again.
      getListExtensionsMockHandler({
        extensions: [{ ...withImages, icon: "/extensions/fastapi/images/icon?v=refused" }],
        unread: 0,
      }),
      http.get("*/extensions/fastapi/images/:kind", () => new HttpResponse(null, { status: 404 })),
    );
    const screen = await renderApp("/extensions");

    const card = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.poll(() => imageOf(card), { timeout: 5000 }).toBeNull();
    expect(card.element().querySelector("svg")).not.toBeNull();
  });

  it("opens its page with the banner, the icon over it, and no banner when it has none", async () => {
    worker.use(
      getListExtensionsMockHandler({ extensions: [withImages], unread: 0 }),
      http.get(
        "*/extensions/fastapi/images/:kind",
        () =>
          new HttpResponse(drawing, {
            headers: { "Content-Type": "image/svg+xml" },
          }),
      ),
    );
    const screen = await renderApp("/extensions/fastapi");

    const heading = screen.getByRole("heading", { level: 1, name: "FastAPI" });
    await expect.element(heading).toBeVisible();
    const header = heading.element().closest("header")!;
    const sources = [...header.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    expect(sources).toEqual([
      "/api/extensions/fastapi/images/banner?v=1.1.0",
      "/api/extensions/fastapi/images/icon?v=1.1.0",
    ]);
    // The banner is above the title, which the icon overlaps.
    const banner = header.querySelectorAll("img")[0]!.getBoundingClientRect();
    expect(banner.bottom).toBeLessThanOrEqual(heading.element().getBoundingClientRect().top);
  });

  it("keeps the header as it was for an extension with no images", async () => {
    const screen = await renderApp("/extensions/fastapi");

    const heading = screen.getByRole("heading", { level: 1, name: "FastAPI" });
    await expect.element(heading).toBeVisible();
    expect(heading.element().closest("header")!.querySelector("img")).toBeNull();
  });
});

describe("the page of an extension", () => {
  it("opens from its card on a page of its own, with an address and tabs", async () => {
    const screen = await renderApp("/extensions");
    await screen.getByRole("link", { name: "FastAPI" }).click();

    await expect.element(screen.getByRole("heading", { level: 1, name: "FastAPI" })).toBeVisible();
    expect(screen.router.state.location.pathname).toBe("/extensions/fastapi");
    // No side panel over the list: the page holds everything.
    await expect.element(screen.getByRole("region", { name: "FastAPI" })).not.toBeInTheDocument();
    await screen.getByRole("tab", { name: /Versions/ }).click();
    expect(screen.router.state.location.search).toMatchObject({ tab: "versions" });
    // Back goes to the list it came from.
    await screen.getByRole("link", { name: "Extensions" }).first().click();
    expect(screen.router.state.location.pathname).toBe("/extensions");
  });

  it("keeps an old link with ?extension= by redirecting to the page", async () => {
    const screen = await renderApp("/extensions?extension=django");
    await expect.element(screen.getByRole("heading", { level: 1, name: "Django" })).toBeVisible();
    expect(screen.router.state.location.pathname).toBe("/extensions/django");
  });

  it("says an extension that is not installed nor listed is not there", async () => {
    const screen = await renderApp("/extensions/nothing");
    await expect.element(screen.getByRole("link", { name: "Retour aux extensions" })).toBeVisible();
  });

  it("lists the applications that use it, and refuses to uninstall it then", async () => {
    const screen = await renderApp("/extensions/fastapi?tab=uses");

    await expect.element(screen.getByRole("link", { name: "Ouvrir Boutique" })).toBeVisible();
    await expect.element(screen.getByText("API principale", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("apps/api", { exact: true })).toBeVisible();
    await screen.getByRole("tab", { name: "Ce qu'elle apporte" }).click();
    await expect.element(screen.getByText("3.13.18", { exact: true })).toBeVisible();
    await screen.getByRole("tab", { name: "Source" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Désinstaller FastAPI" }))
      .toBeDisabled();
  });

  it("leaves the import and the removal of an extension to the admins", async () => {
    worker.use(
      http.get("*/session", () =>
        HttpResponse.json({ ...signedIn, account: { ...signedIn.account, role: "developer" } }),
      ),
    );
    const screen = await renderApp("/extensions");

    await expect.element(screen.getByRole("link", { name: "FastAPI", exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Importer une extension" }))
      .not.toBeInTheDocument();
  });

  it("gives every application type the same colour, whatever its language", async () => {
    const go: ExtensionItem = { ...django, id: "go", name: "Go", language: "go" };
    worker.use(getListExtensionsMockHandler({ extensions: [fastapi, django, go], unread: 0 }));
    const screen = await renderApp("/extensions");
    await expect.element(screen.getByRole("link", { name: "Go", exact: true })).toBeVisible();
    const band = (name: string) =>
      screen
        .getByRole("link", { name, exact: true })
        .element()
        .closest("li")!
        .querySelector("div[aria-hidden]")!.className;
    expect(band("Go")).toBe(band("FastAPI"));
    expect(band("Django")).toBe(band("FastAPI"));
  });

  it("lists what an extension gives, needs, excludes and adapts to on its Dependencies tab", async () => {
    const screen = await renderApp(
      "/extensions/neithly-com--basic-auth?view=discover&tab=dependencies",
    );

    await expect.element(screen.getByText("auth.user@1")).toBeVisible();
    // What it needs is a row: the extension, the range it asks, and no state without a project.
    const needs = screen.getByRole("list", { name: "Elle demande" });
    await expect.element(needs.getByText("neithly-com/permissions")).toBeVisible();
    await expect.element(needs.getByText("^1.0.0")).toBeVisible();
    await expect.element(screen.getByText("acme-corp/auth-express")).toBeVisible();
    await expect.element(screen.getByText("Même table d'utilisateurs.")).toBeVisible();
    await expect.element(screen.getByText("neithly-com/mailer")).toBeVisible();
  });

  it("says, with a project open, which of the extensions it needs the project lacks", async () => {
    const screen = await renderApp(
      "/extensions/neithly-com--basic-auth?view=discover&tab=dependencies&project=boutique",
    );
    const needs = screen.getByRole("list", { name: "Elle demande" });
    await expect
      .poll(() => needs.getByRole("listitem").first().element().textContent)
      .toMatch(/Manque/);
  });

  it("offers the newer version of its repository, and installs it", async () => {
    const installed: unknown[] = [];
    worker.use(
      http.get("*/extensions/sources", () => HttpResponse.json(sources("1.2.0"))),
      http.post("*/extensions", async ({ request }) => {
        installed.push(await request.json());
        return HttpResponse.json({ ...django, version: "1.2.0" });
      }),
    );
    const screen = await renderApp("/extensions/django?tab=versions");

    await screen.getByRole("button", { name: "Mettre à jour vers 1.2.0" }).click();
    await expect.element(screen.getByText("Mise à jour vers 1.2.0.")).toBeVisible();
    expect(installed).toEqual([
      { repository: "someone/extensions", folder: "django", ref: "v1.2.0" },
    ]);
  });

  it("lists the versions of a listed extension, and goes to one or back to another", async () => {
    const posted: unknown[] = [];
    worker.use(
      http.get("*/marketplace", () =>
        HttpResponse.json({
          ...market,
          extensions: market.extensions.map((item) =>
            item.path === "fastapi"
              ? {
                  ...item,
                  installed: "1.1.0",
                  versions: [
                    listedVersion("1.2.0"),
                    listedVersion("1.1.0"),
                    listedVersion("1.0.1", { revoked: true }),
                    listedVersion("1.0.0"),
                  ],
                }
              : item,
          ),
        }),
      ),
      http.post("*/extensions", async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({ ...django, version: "1.0.0" });
      }),
    );
    const screen = await renderApp("/extensions/fastapi?tab=versions");

    await expect.element(screen.getByRole("button", { name: "Passer à 1.2.0" })).toBeVisible();
    await expect.element(screen.getByText("Installée", { exact: true })).toBeVisible();
    // A revoked version is never offered, going back included.
    await expect
      .element(screen.getByRole("button", { name: /(Passer|Revenir) à 1\.0\.1/ }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Revenir à 1.0.0" }).click();
    expect(posted).toEqual([]);
    await screen.getByRole("button", { name: "Revenir", exact: true }).click();
    await expect
      .poll(() => posted)
      .toEqual([
        { repository: "neithly-com/neithly-studio-extensions", folder: "fastapi", ref: "v1.0.0" },
      ]);
  });

  it("says a version switch that the instance does not read is not applied", async () => {
    worker.use(http.post("*/extensions", () => HttpResponse.json({ ...django, version: "1.1.0" })));
    const screen = await renderApp("/extensions/fastapi?tab=versions");

    await screen.getByRole("button", { name: "Passer à 1.2.0" }).click();
    await expect
      .element(screen.getByRole("alert").filter({ hasText: "n'a pas été appliquée" }))
      .toBeVisible();
  });

  it("says an update that the instance does not read is not applied, instead of done", async () => {
    // The answer is still 1.0.0: what the user saw as « update, then nothing » (R14, 21 Dec).
    worker.use(
      http.get("*/extensions/sources", () => HttpResponse.json(sources("1.0.1"))),
      http.post("*/extensions", () => HttpResponse.json(django)),
    );
    const screen = await renderApp("/extensions/django?tab=versions");

    await screen.getByRole("button", { name: "Mettre à jour vers 1.0.1" }).click();
    await expect
      .element(screen.getByRole("alert").filter({ hasText: "n'a pas été appliquée" }))
      .toBeVisible();
    await expect.element(screen.getByText("Mise à jour vers 1.0.0.")).not.toBeInTheDocument();
  });

  it("offers the latest version this tool accepts when the newest needs a newer tool", async () => {
    const installed: unknown[] = [];
    const offered = sources("1.3.0");
    offered.extensions[0] = {
      ...offered.extensions[0]!,
      problem: "tool_too_old",
      installed: null,
      compatible: { ref: "v1.2.0", version: "1.2.0" },
    };
    worker.use(
      http.get("*/extensions/sources", () => HttpResponse.json(offered)),
      http.post("*/extensions", async ({ request }) => {
        installed.push(await request.json());
        return HttpResponse.json({ ...django, version: "1.2.0" });
      }),
    );
    const screen = await renderApp("/extensions/django?tab=versions");

    await expect
      .element(
        screen.getByText(
          "La 1.3.0, dernière version, demande une version plus récente de l'outil.",
        ),
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Mettre à jour vers 1.2.0" }).click();
    await expect.element(screen.getByText("Mise à jour vers 1.2.0.")).toBeVisible();
    expect(installed).toEqual([
      { repository: "someone/extensions", folder: "django", ref: "v1.2.0" },
    ]);
  });

  it("uninstalls an extension no application uses, once confirmed", async () => {
    const removed: string[] = [];
    worker.use(
      http.delete("*/extensions/:id", ({ params }) => {
        removed.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp("/extensions/django?tab=source");

    await screen.getByRole("button", { name: "Désinstaller Django" }).click();
    const confirmation = screen.getByRole("alertdialog");
    await expect.element(confirmation.getByText("Ce qui est perdu")).toBeVisible();
    await expect.element(confirmation.getByText("Ce qui reste")).toBeVisible();
    await confirmation.getByRole("button", { name: "Désinstaller" }).click();
    // The open dialog hides the page from the tree of roles: the region is looked for once it
    // has closed, which it does only when the request is answered.
    await expect.poll(() => removed).toEqual(["django"]);
    await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
    // Gone: back to the list.
    await expect.poll(() => screen.router.state.location.pathname).toBe("/extensions");
  });
});

describe("the import of an extension", () => {
  it("reads a repository, says what cannot be installed, and installs the one chosen", async () => {
    const asked: string[] = [];
    const installed: unknown[] = [];
    worker.use(
      http.get("*/extensions/sources", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("repository") ?? "");
        return HttpResponse.json(sources("1.0.0"));
      }),
      http.post("*/extensions", async ({ request }) => {
        installed.push(await request.json());
        return HttpResponse.json(django);
      }),
    );
    const screen = await renderApp("/extensions");
    await screen.getByRole("button", { name: "Importer une extension" }).click();

    const dialog = screen.getByRole("dialog");
    await dialog
      .getByRole("textbox", { name: "Dépôt" })
      .fill("https://github.com/someone/extensions");
    await dialog.getByRole("button", { name: "Lire" }).click();
    await expect.element(dialog.getByText("L'outil a déjà ce type d'application.")).toBeVisible();
    await expect.element(dialog.getByRole("radio", { name: /Vite/ })).toBeDisabled();
    await expect.element(dialog.getByRole("radio", { name: /Django/ })).toBeChecked();
    expect(asked).toEqual(["someone/extensions"]);

    await dialog.getByRole("button", { name: "Mettre à jour" }).click();
    await expect.element(screen.getByRole("heading", { level: 1, name: "Django" })).toBeVisible();
    expect(installed).toEqual([
      { repository: "someone/extensions", folder: "django", ref: "v1.0.0" },
    ]);
  });

  it("says why a repository cannot be read", async () => {
    worker.use(
      http.get("*/extensions/sources", () =>
        HttpResponse.json(
          { statusCode: 404, problem: "repository_not_found", message: "Not found" },
          { status: 404 },
        ),
      ),
    );
    const screen = await renderApp("/extensions");
    await screen.getByRole("button", { name: "Importer une extension" }).click();

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Dépôt" }).fill("someone/nothing");
    await dialog.getByRole("button", { name: "Lire" }).click();
    await expect
      .element(dialog.getByText("Ce dépôt n'existe pas, ou n'est pas public."))
      .toBeVisible();
  });

  it("says an extension that needs a newer tool, or brings a kind of a name taken, cannot be installed", async () => {
    const offered = sources("1.0.0");
    offered.extensions = [
      { ...offered.extensions[0]!, problem: "tool_too_old", installed: null },
      { ...offered.extensions[1]!, id: "someone--rails", name: "Rails", problem: "kind_taken" },
    ];
    worker.use(http.get("*/extensions/sources", () => HttpResponse.json(offered)));
    const screen = await renderApp("/extensions");
    await screen.getByRole("button", { name: "Importer une extension" }).click();

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Dépôt" }).fill("someone/extensions");
    await dialog.getByRole("button", { name: "Lire" }).click();
    await expect
      .element(
        dialog.getByText(
          "Cette extension demande une version plus récente de l'outil : mettez d'abord l'outil à jour.",
        ),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByText("Un type d'application de ce nom vient d'une autre extension."))
      .toBeVisible();
    await expect.element(dialog.getByRole("radio", { name: /Django/ })).toBeDisabled();
    await expect.element(dialog.getByRole("radio", { name: /Rails/ })).toBeDisabled();
  });

  it("reads the earlier version a tool too old for the latest accepts, and installs it", async () => {
    const asked: (string | null)[] = [];
    const installed: unknown[] = [];
    worker.use(
      http.get("*/extensions/sources", ({ request }) => {
        const ref = new URL(request.url).searchParams.get("ref");
        asked.push(ref);
        if (ref === "v1.0.0") return HttpResponse.json(sources("1.0.0"));
        const latest = sources("1.1.0");
        latest.extensions[0] = {
          ...latest.extensions[0]!,
          problem: "tool_too_old",
          installed: null,
          compatible: { ref: "v1.0.0", version: "1.0.0" },
        };
        return HttpResponse.json(latest);
      }),
      http.post("*/extensions", async ({ request }) => {
        installed.push(await request.json());
        return HttpResponse.json(django);
      }),
    );
    const screen = await renderApp("/extensions");
    await screen.getByRole("button", { name: "Importer une extension" }).click();

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Dépôt" }).fill("someone/extensions");
    await dialog.getByRole("button", { name: "Lire" }).click();
    await dialog
      .getByRole("button", {
        name: "Installer plutôt la 1.0.0, que cette version de l'outil accepte",
      })
      .click();
    await expect.element(dialog.getByRole("radio", { name: /Django/ })).toBeChecked();
    expect(asked).toEqual([null, "v1.0.0"]);

    await dialog.getByRole("button", { name: "Mettre à jour" }).click();
    await expect.element(screen.getByRole("heading", { level: 1, name: "Django" })).toBeVisible();
    expect(installed).toEqual([
      { repository: "someone/extensions", folder: "django", ref: "v1.0.0" },
    ]);
  });
});

describe("what an extension asks for", () => {
  it("names its hook points before its tables and its routes", async () => {
    const screen = await renderApp("/extensions/neithly-com--basic-auth?tab=brings");
    await expect.element(screen.getByText("nestjs.imports@1")).toBeVisible();
    const asks = [...document.querySelectorAll("li:has(> code)")].map((row) => row.textContent);
    expect(asks).toEqual([
      "Prisenestjs.imports@1",
      "Tablebasic_auth_users",
      "RoutePOST /auth/login",
    ]);
  });
});

describe("the tabs of the page of an extension", () => {
  it("start at the left, under the tabs, whichever the tab", async () => {
    await page.viewport(1400, 900);
    const screen = await renderApp("/extensions/fastapi");
    await expect.element(screen.getByRole("tablist")).toBeVisible();
    const list = screen.getByRole("tablist").element() as HTMLElement;
    for (const name of ["Ce qu'elle apporte", "Dépendances", "Source", "Documentation"]) {
      await screen.getByRole("tab", { name }).click();
      const panel = screen.getByRole("tabpanel").element() as HTMLElement;
      await expect
        .poll(() => panel.firstElementChild?.getBoundingClientRect().left ?? -1)
        .toBeCloseTo(list.getBoundingClientRect().left, -1);
    }
  });
});

describe("adding a module to a project", () => {
  // A repository with its branches: the dialog asks on which one the module goes.
  beforeEach(() => {
    worker.use(getGetRepositoryMockHandler(localRepository));
  });
  // The dialog goes by steps (where, the settings, the tables when there are some to name, what it
  // brings): by default, from the first to the last of a module with settings and no table.
  const goOn = async (dialog: Locator, times = 2) => {
    for (let step = 0; step < times; step++) {
      await dialog.getByRole("button", { name: "Continuer" }).click();
    }
  };
  const WEB = "0198f0b2-0000-7000-8000-0000000000aa";
  const read = {
    branch: "main",
    devBranch: null,
    problem: null,
    changed: false,
    applications: [
      { ...project.applications[0]! },
      {
        id: WEB,
        slug: "site",
        name: "Site",
        type: "web",
        group: null,
        missingSince: null,
        upcoming: false,
      },
    ],
    kinds: { [MAIN_API]: "nestjs", [WEB]: "vite" },
    unrecognised: [],
  };
  const preview = {
    plan: "registration=false,session=token",
    settings: { registration: false, session: "token" },
    installed: null,
    conflicts: [],
    files: [
      { path: "packages/basic-auth/src/users.table.ts", change: "added" },
      { path: "apps/api/src/app.module.ts", change: "changed" },
    ],
    tables: ["basic_auth_users"],
    renamable: [],
    routes: [{ method: "POST", path: "/auth/login" }],
    env: [{ name: "BASIC_AUTH_SECRET", secret: true }],
    providers: [{ kind: "auth", name: "basic" }],
    hooks: [],
    dependencies: [],
    set: [],
    choices: [],
    satisfied: [],
    declaredConflicts: [],
    adaptations: [],
    problems: [],
    warnings: [],
  };

  it("says, on the page of an unmaintained extension, which extension of the project needs it", async () => {
    worker.use(
      http.get("*/marketplace", () =>
        HttpResponse.json({
          ...market,
          extensions: [
            market.extensions[0]!,
            {
              ...market.extensions[1]!,
              maintenance: { status: "unmaintained", by: "author" },
            },
          ],
        }),
      ),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "acme--admin-panel",
              id: "acme/admin-panel",
              version: "1.0.0",
              apps: [],
              settings: {},
              tables: [],
              routes: [],
              providers: [],
              overrides: {},
              reason: "chosen",
              provides: [],
              requires: [{ extension: "fastapi" }],
            },
          ],
        }),
      ),
    );
    const screen = await renderApp("/extensions/fastapi?project=boutique");
    await expect.element(screen.getByText(/acme\/admin-panel a besoin de FastAPI/)).toBeVisible();
    await expect.element(screen.getByText(/la bloquerait/)).toBeVisible();
  });

  it("is said where it is added, which stays possible and proposes the replacement first", async () => {
    worker.use(
      http.get("*/marketplace", () =>
        HttpResponse.json({
          ...market,
          extensions: [
            market.extensions[0]!,
            {
              ...market.extensions[0]!,
              key: "basic-auth",
              id: "someone/basic-auth",
              repository: "someone/extensions",
              path: "django",
              maintenance: {
                status: "unmaintained",
                message: "Remplacée par FastAPI.",
                by: "registry",
              },
              replacement: {
                id: "neithly-com/fastapi",
                key: "fastapi",
                name: "FastAPI",
              },
            },
          ],
        }),
      ),
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      getListExtensionsMockHandler({
        extensions: [fastapi, basicAuth],
        unread: 0,
      }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", {
      name: "Ajouter Basic Auth à Boutique",
    });
    await expect.element(dialog.getByText("Cette extension n'est plus maintenue")).toBeVisible();
    // Above the branch, as the mockup has it.
    const notice = dialog.getByText("Cette extension n'est plus maintenue").element();
    const branch = dialog.getByText("Branche", { exact: true }).element();
    expect(notice.compareDocumentPosition(branch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await expect.element(dialog.getByRole("link", { name: "Voir FastAPI" })).toBeVisible();
    // Adding stays possible: it is the button of the last step.
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);
    await expect.element(dialog.getByRole("button", { name: "Ajouter quand même" })).toBeVisible();
    await expect.element(dialog.getByRole("link", { name: "Voir FastAPI" })).toBeVisible();
  });

  it("previews what it writes for the applications and settings picked, then adds it on a branch", async () => {
    const asked: unknown[] = [];
    const added: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      // Under /extensions too: before the list of the instance, whose handler would answer it.
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        asked.push(await request.json());
        return HttpResponse.json(preview);
      }),
      http.post("*/projects/:projectId/extensions/:id", async ({ request, params }) => {
        added.push({ id: params.id, body: await request.json() });
        return HttpResponse.json(
          { branch: "ext/basic-auth", files: [], extensions: ["basic-auth"] },
          { status: 201 },
        );
      }),
      getListExtensionsMockHandler({ extensions: [fastapi, basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    // A Vite site is not what the module is made for.
    const apps = dialog.getByRole("combobox", { name: /^Applications/ });
    await apps.click();
    await expect
      .element(screen.getByRole("option", { name: /Site/ }))
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog.getByRole("button", { name: "Continuer" })).toBeDisabled();

    await apps.click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog, 1);
    await dialog.getByRole("switch", { name: "Inscription" }).click();
    await goOn(dialog, 1);
    await expect.element(dialog.getByText("basic_auth_users")).toBeVisible();
    await expect.element(dialog.getByText("/auth/login")).toBeVisible();
    await expect.element(dialog.getByText(/1 fichier ajouté, 1 modifié/)).toBeVisible();
    await expect
      .poll(() => asked.at(-1))
      .toEqual({
        branch: "main",
        apps: ["api"],
        settings: { registration: false, session: "token" },
      });

    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();
    await expect
      .element(dialog.getByText(/est ajouté en brouillons sur ext\/basic-auth/))
      .toBeVisible();
    expect(added).toEqual([
      {
        id: "basic-auth",
        body: {
          branch: "main",
          apps: ["api"],
          settings: { registration: false, session: "token" },
        },
      },
    ]);
    await expect
      .element(dialog.getByRole("link", { name: "Ouvrir la branche dans l'éditeur" }))
      .toBeVisible();
  });

  const withOneApplication = (kinds: Record<string, string>) => {
    const only = { ...read, applications: read.applications.slice(0, 1), kinds };
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(only)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      getListExtensionsMockHandler({ extensions: [fastapi, basicAuth], unread: 0 }),
    );
  };

  it("folds what a large module brings, one kind open at a time, and opens every kind of a small one", async () => {
    const large = {
      ...preview,
      tables: ["orders", "payments", "customers"],
      routes: [
        { method: "POST", path: "/orders" },
        { method: "GET", path: "/orders" },
        { method: "GET", path: "/payments" },
      ],
      env: [{ name: "SHOP_KEY", secret: true }],
    };
    let answer: typeof preview = large;
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(answer)),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);

    // More than six things: the first kind is open, the others folded behind their count.
    await expect.element(dialog.getByText("orders", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("POST", { exact: true })).not.toBeVisible();
    await dialog.getByText("Routes", { exact: true }).click();
    await expect.element(dialog.getByText("POST", { exact: true })).toBeVisible();
    // Opening one closes the other: nothing scrolls.
    await expect.element(dialog.getByText("orders", { exact: true })).not.toBeVisible();

    // Six or fewer: every kind is open.
    answer = preview;
    await dialog.getByRole("button", { name: "Retour" }).click();
    await dialog.getByRole("switch", { name: "Inscription" }).click();
    await goOn(dialog, 1);
    await expect.element(dialog.getByText("basic_auth_users")).toBeVisible();
    await expect.element(dialog.getByText("/auth/login")).toBeVisible();
    await expect.element(dialog.getByText("BASIC_AUTH_SECRET")).toBeVisible();
  });

  it("starts with the only application checked when the module fits it", async () => {
    withOneApplication({ [MAIN_API]: "nestjs" });
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    // Nothing else to choose: checked, so the next step is open at once.
    await expect.element(dialog.getByRole("button", { name: "Continuer" })).toBeEnabled();
  });

  it("starts with none checked when the only application is of a kind the module is not for", async () => {
    withOneApplication({ [MAIN_API]: "vite" });
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await expect.element(dialog.getByRole("button", { name: "Continuer" })).toBeDisabled();
  });

  it("says what it plugs into, and among which extensions of the application", async () => {
    const hooks = [
      { at: "api.request@1", before: [], after: ["Stripe", "GitHub Auth"] },
      { at: "nestjs.imports@1", before: ["Basic Auth"], after: ["Stripe"] },
      // Of an API newer than the console.
      { at: "api.later@1", before: [], after: [] },
    ];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({ ...preview, hooks }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);
    // Each point of the application it plugs into is a line, with the modules around it.
    await expect.element(dialog.getByText("Se branche sur", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("chaque requête de l'API")).toBeVisible();
    await expect.element(dialog.getByText("avant Stripe, GitHub Auth")).toBeVisible();
    await expect.element(dialog.getByText("module NestJS")).toBeVisible();
    await expect
      .element(dialog.getByText("peut tout modifier dans l'API, après Basic Auth, avant Stripe"))
      .toBeVisible();
    // Of an API newer than the console.
    await expect.element(dialog.getByText("api.later@1")).toBeVisible();
  });

  it("keeps the window at the same height and place from step to step", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", ({ request }) =>
        HttpResponse.json({
          branch: new URL(request.url).searchParams.get("branch") ?? "",
          extensions: [],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    const box = () => {
      const { top, height } = dialog.element().getBoundingClientRect();
      return { top, height };
    };
    // No scroll bar when the content fits, the focus ring of a switch included (a bar that shows
    // up beside a lone switch is the defect of the owner's screen, where bars take room).
    const scrolls = () => {
      const area = dialog.element().querySelector("[data-scroll]")!;
      return area.scrollHeight > area.clientHeight;
    };
    expect(scrolls()).toBe(false);
    const first = box();
    await goOn(dialog, 1);
    await expect.element(dialog.getByText("Inscription")).toBeVisible();
    // By keyboard, so that the ring shows.
    (dialog.getByRole("switch").first().element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Tab}");
    expect(scrolls()).toBe(false);
    expect(box()).toEqual(first);
    await goOn(dialog, 1);
    await expect.element(dialog.getByRole("button", { name: /Ajouter/ }).last()).toBeVisible();
    expect(scrolls()).toBe(false);
    expect(box()).toEqual(first);
    // With no bar, the cards reach the same edges as the buttons under them.
    const card = dialog.element().querySelector("details")!.getBoundingClientRect();
    const button = dialog
      .getByRole("button", { name: "Ajouter en brouillons" })
      .element()
      .getBoundingClientRect();
    expect(Math.abs(card.right - button.right)).toBeLessThan(1);
  });

  it("is one window with no steps when a small extension has nothing else to ask", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      getListExtensionsMockHandler({
        extensions: [{ ...basicAuth, planSettings: [] }],
        unread: 0,
      }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    // What it brings is under the applications, open, and the button adds: no step to go through.
    await expect.element(dialog.getByText("Routes", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("/auth/login")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeEnabled();
    expect(dialog.getByRole("button", { name: "Continuer" }).elements()).toHaveLength(0);
    expect(dialog.getByRole("list", { name: "Étapes de l'ajout" }).elements()).toHaveLength(0);
  });

  it("warns, on the first step, before adding an extension that is not official, with a link to its code", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", ({ request }) =>
        HttpResponse.json({
          branch: new URL(request.url).searchParams.get("branch") ?? "",
          extensions: [],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      getListExtensionsMockHandler({
        extensions: [{ ...basicAuth, tier: "community", source: django.source }],
        unread: 0,
      }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });

    await expect
      .element(dialog.getByText("Extension communautaire, écrite par someone"))
      .toBeVisible();
    await expect.element(dialog.getByText(/peut lire toutes vos données/)).toBeVisible();
    await expect
      .element(dialog.getByRole("link", { name: "Lire son code" }))
      .toHaveAttribute("href", "https://github.com/someone/extensions/tree/v1.0.0/django");
    // It warns and never blocks: the next step opens.
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await expect.element(dialog.getByText("Extension communautaire")).not.toBeInTheDocument();
  });

  it("shows no warning for an official extension", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", ({ request }) =>
        HttpResponse.json({
          branch: new URL(request.url).searchParams.get("branch") ?? "",
          extensions: [],
        }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await expect.element(dialog.getByRole("button", { name: /Branche/ })).toBeVisible();
    await expect.element(dialog.getByText("Extension communautaire")).not.toBeInTheDocument();
  });

  it("asks the branch the module goes on, the one the editor opens on by default", async () => {
    const asked: { branch: string }[] = [];
    worker.use(
      // Local follows dev: the editor opens there, and the module is added from it.
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment, index) =>
              index === 0 ? { ...environment, readByBrowser: true, branch: "dev" } : environment,
            ),
          },
        ],
      }),
      getGetRepositoryMockHandler({
        ...localRepository,
        workspace: {
          defaultBranch: "main",
          branches: [
            { name: "main", head: "1".repeat(40) },
            { name: "dev", head: "2".repeat(40) },
          ],
        },
      }),
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", ({ request }) => {
        const branch = new URL(request.url).searchParams.get("branch") ?? "";
        asked.push({ branch });
        return HttpResponse.json({ branch, extensions: [] });
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });

    const field = dialog.getByRole("button", { name: /Branche/ });
    await expect.element(field).toHaveTextContent("dev");
    await expect
      .element(dialog.getByText(/Les changements sont ajoutés en brouillons sur dev/))
      .toBeVisible();

    await field.click();
    await screen.getByRole("option", { name: /^main/ }).click();
    await expect.element(field).toHaveTextContent("main");
    await expect.poll(() => asked.map((each) => each.branch)).toContain("main");
  });

  it("never offers a protected branch: the module goes on another one, and main stays greyed", async () => {
    const asked: string[] = [];
    worker.use(
      // The environment that runs main is protected: it receives no module.
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment, index) =>
              index === 0
                ? { ...environment, readByBrowser: true, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
      getGetRepositoryMockHandler({
        ...localRepository,
        workspace: {
          defaultBranch: "main",
          branches: [
            { name: "main", head: "1".repeat(40) },
            { name: "dev", head: "2".repeat(40) },
          ],
        },
      }),
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", ({ request }) => {
        const branch = new URL(request.url).searchParams.get("branch") ?? "";
        asked.push(branch);
        return HttpResponse.json({ branch, extensions: [] });
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });

    // The editor would open on main, protected: the dialog starts on the first open branch.
    const field = dialog.getByRole("button", { name: /Branche/ });
    await expect.element(field).toHaveTextContent("dev");
    expect(asked).not.toContain("main");
    await field.click();
    await expect
      .element(screen.getByRole("option", { name: /^main/ }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("lets the table and its columns be renamed before the module is added, and sends the names", async () => {
    const asked: Record<string, unknown>[] = [];
    const added: Record<string, unknown>[] = [];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        asked.push(body);
        const named = (body.tables as Record<string, { name?: string }> | undefined)?.[
          "basic_auth_users"
        ]?.name;
        return HttpResponse.json({
          ...preview,
          tables: [named ?? "basic_auth_users"],
          renamable: [
            {
              original: "basic_auth_users",
              name: named ?? "basic_auth_users",
              columns: [
                { key: "id", name: "id", type: "uuid" },
                { key: "email", name: "email", type: "text" },
              ],
            },
          ],
        });
      }),
      http.post("*/projects/:projectId/extensions/:id", async ({ request }) => {
        added.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(
          { branch: "ext/basic-auth", files: [], extensions: ["basic-auth"] },
          { status: 201 },
        );
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    // The tables have a step of their own, between where it goes and what it brings.
    await goOn(dialog);
    const name = dialog.getByRole("textbox", { name: "Nom de la table" });
    await expect.element(name).toHaveValue("basic_auth_users");
    await name.fill("members");
    // Each column says its key and its type in words, beside the name it can take.
    await expect.element(dialog.getByText("uuid", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("texte", { exact: true })).toBeVisible();
    await dialog.getByRole("textbox", { name: "email" }).fill("mail");
    await expect
      .poll(() => asked.at(-1)?.tables)
      .toEqual({ basic_auth_users: { name: "members", columns: { email: "mail" } } });

    await goOn(dialog, 1);
    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();
    await expect.poll(() => added.length).toBe(1);
    expect(added[0]?.tables).toEqual({
      basic_auth_users: { name: "members", columns: { email: "mail" } },
    });
  });

  it("folds the tables of an extension that brings several, the first open", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({
          ...preview,
          tables: ["basic_auth_users", "basic_auth_sessions"],
          renamable: [
            {
              original: "basic_auth_users",
              name: "basic_auth_users",
              columns: [{ key: "id", name: "id", type: "uuid" }],
            },
            {
              original: "basic_auth_sessions",
              name: "basic_auth_sessions",
              columns: [
                { key: "token", name: "token", type: "text" },
                { key: "expiresAt", name: "expires_at", type: "timestamp" },
              ],
            },
          ],
        }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    await goOn(dialog);
    await expect.element(dialog.getByText("1 colonne")).toBeVisible();
    await expect.element(dialog.getByText("2 colonnes")).toBeVisible();
    // Only the first table shows its form; the other opens on its chevron.
    await expect.element(dialog.getByRole("textbox", { name: "Nom de la table" })).toBeVisible();
    await expect.element(dialog.getByRole("textbox", { name: "token" })).not.toBeInTheDocument();
    await dialog.getByText("2 colonnes").click();
    await expect.element(dialog.getByRole("textbox", { name: "token" })).toBeVisible();
  });

  it("keeps the names on the screen when one is refused, so that it can be corrected", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        const body = (await request.json()) as {
          tables?: Record<string, { name?: string }>;
        };
        const named = body.tables?.["basic_auth_users"]?.name;
        if (named !== undefined && named !== "members") {
          return HttpResponse.json({
            ...preview,
            tables: [],
            renamable: [],
            problems: [`${named} is not a table name: lower-case letters, digits and _`],
          });
        }
        return HttpResponse.json({
          ...preview,
          tables: [named ?? "basic_auth_users"],
          renamable: [
            {
              original: "basic_auth_users",
              name: named ?? "basic_auth_users",
              columns: [{ key: "id", name: "id", type: "uuid" }],
            },
          ],
        });
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    await goOn(dialog);
    const name = dialog.getByRole("textbox", { name: "Nom de la table" });
    await name.fill("Members");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Members is not a table name: lower-case letters, digits and _");
    // The field is still there, with what was typed, and can be corrected.
    await expect.element(name).toHaveValue("Members");
    await name.fill("members");
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(name).toHaveValue("members");
  });

  it("lets a table be renamed when the project has one of its name already (#1969)", async () => {
    const path = "packages/db/src/tables/basic-auth-users.table.ts";
    const message: Message = { code: "tableInProject", table: "basic_auth_users", path };
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        const body = (await request.json()) as { tables?: Record<string, { name?: string }> };
        const name = body.tables?.["basic_auth_users"]?.name ?? "basic_auth_users";
        const isTaken = name === "basic_auth_users";
        const said = isTaken ? [{ text: messageText(message), message }] : [];
        return HttpResponse.json({
          ...preview,
          tables: [name],
          renamable: [{ original: "basic_auth_users", name, columns: [{ key: "id", name: "id" }] }],
          problems: said.map((each) => each.text),
          said,
        });
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    await goOn(dialog);
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        `Le projet a déjà une table basic_auth_users, dans ${path} : donnez un autre nom à celle de l'extension.`,
      );
    // The last step says it as well, and adds nothing until the table has another name.
    await goOn(dialog, 1);
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeDisabled();
    await dialog.getByRole("button", { name: "Retour" }).click();
    await dialog.getByRole("textbox", { name: "Nom de la table" }).fill("members");
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await goOn(dialog, 1);
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeEnabled();
  });

  it("does not add it while its plan has a problem, and says the problem", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({ ...preview, problems: ["packages/basic-auth is already taken"] }),
      ),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);
    await expect.element(dialog.getByText("packages/basic-auth is already taken")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeDisabled();
  });

  it("starts an update from the applications and settings on the branch, and names the conflicts", async () => {
    const asked: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "basic-auth",
              id: "neithly-com/basic-auth",
              version: "0.9.0",
              apps: ["api"],
              settings: { registration: false, session: "cookie" },
              tables: ["basic_auth_users"],
              routes: [],
            },
          ],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        asked.push(await request.json());
        return HttpResponse.json({
          ...preview,
          installed: "0.9.0",
          conflicts: ["packages/basic-auth/src/login.route.ts"],
        });
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", {
      name: "Mettre à jour Basic Auth de 0.9.0 à 1.0.0",
    });
    // Picked already: its chip is in the field.
    await expect
      .element(dialog.getByRole("button", { name: "Retirer API principale" }))
      .toBeVisible();
    await goOn(dialog);
    await expect
      .element(dialog.getByText(/La version 0.9.0 est sur main : ceci la met à jour en 1.0.0/))
      .toBeVisible();
    await expect
      .element(dialog.getByText("packages/basic-auth/src/login.route.ts", { exact: true }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Mettre à jour en brouillons" }))
      .toBeEnabled();
    expect(asked.at(-1)).toEqual({
      branch: "main",
      apps: ["api"],
      settings: { registration: false, session: "cookie" },
    });

    // No application left: nothing to add, and the sentence that asks for one is said once.
    await dialog.getByRole("button", { name: "Retour" }).click();
    await dialog.getByRole("button", { name: "Retour" }).click();
    await dialog.getByRole("button", { name: "Retirer API principale" }).click();
    await expect.element(dialog.getByRole("button", { name: "Continuer" })).toBeDisabled();
    expect(dialog.getByText(/Choisissez au moins une application/).elements()).toHaveLength(0);
  });

  describe("an update that loses names of the project (#1970)", () => {
    const long = Array.from({ length: 40 }, (_, line) => `- Change ${line + 1}.`).join("\n");
    const update = {
      key: "basic-auth",
      name: "Basic Auth",
      from: "0.9.0",
      to: "1.0.0",
      repository: "neithly-com/extensions",
      gone: [
        { kind: "table", table: null, name: "basic_auth_users" },
        { kind: "column", table: "basic_auth_sessions", name: "expires" },
        { kind: "variable", table: null, name: "BASIC_AUTH_TOKEN_TTL" },
      ],
      notes: [
        {
          version: "1.0.0",
          date: "2026-12-20",
          text: "- The table `users` is now `accounts`. Rename it, your rows are kept.\n- `BASIC_AUTH_TOKEN_TTL` is replaced by `BASIC_AUTH_SESSION_LENGTH`, same value in seconds.",
          names: ["basic_auth_users", "BASIC_AUTH_TOKEN_TTL"],
        },
        {
          version: "0.9.5",
          date: "2026-12-02",
          text: `- Column \`expires\` of \`sessions\` renamed to \`expires_at\`.\n${long}`,
          names: ["basic_auth_sessions.expires"],
        },
        { version: "0.9.2", date: null, text: "- Sign-in is faster.", names: [] },
      ],
      silent: [] as string[],
    };

    async function openStep(updates: object[]) {
      worker.use(
        http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
        http.get("*/projects/:projectId/extensions", () =>
          HttpResponse.json({
            branch: "main",
            extensions: [
              {
                slug: "basic-auth",
                id: "neithly-com/basic-auth",
                version: "0.9.0",
                apps: ["api"],
                settings: { registration: false, session: "cookie" },
                tables: ["basic_auth_users"],
                routes: [],
              },
            ],
          }),
        ),
        http.post("*/projects/:projectId/extensions/:id/preview", () =>
          HttpResponse.json({ ...preview, installed: "0.9.0", updates }),
        ),
        getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
      );
      const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");
      await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("button", { name: "Continuer" }).click();
      return dialog;
    }

    it("says each name with what is lost, then the notes, the newest version open", async () => {
      const dialog = await openStep([update]);
      await expect
        .element(dialog.getByRole("row", { name: /Table basic_auth_users/ }))
        .toMatchTextContent(/La table et toutes ses lignes, dans chaque environnement/);
      await expect
        .element(dialog.getByRole("row", { name: /Colonne basic_auth_sessions.expires/ }))
        .toMatchTextContent(/Ses valeurs, dans chaque environnement/);
      await expect
        .element(dialog.getByRole("row", { name: /Variable BASIC_AUTH_TOKEN_TTL/ }))
        .toMatchTextContent(/Sa valeur : elle n'est plus lue/);

      await expect.element(dialog.getByText(/Rename it, your rows are kept/)).toBeVisible();
      expect(dialog.getByText(/renamed to/).elements()).toHaveLength(0);
      // Closed, the version that speaks of a name says so; the others say nothing.
      const older = dialog.getByText("0.9.5", { exact: true });
      await expect
        .element(dialog.getByText(/parle de/))
        .toMatchTextContent(/parle de basic_auth_sessions.expires/);
      expect(dialog.getByText(/parle de/).elements()).toHaveLength(1);

      await older.click();
      await expect.element(dialog.getByText(/renamed to/)).toBeVisible();
      expect(dialog.getByText(/parle de/).elements()).toHaveLength(0);
      // A long note is cut; a short one is not.
      const more = dialog.getByRole("button", { name: "Afficher la suite" });
      expect(more.elements()).toHaveLength(1);
      await more.click();
      await expect.element(more).not.toBeInTheDocument();
      expect(dialog.getByRole("alert").elements()).toHaveLength(0);

      await dialog.getByRole("button", { name: "Continuer" }).click();
      await expect.element(dialog.getByRole("switch", { name: "Inscription" })).toBeVisible();
      await dialog.getByRole("button", { name: "Retour" }).click();
      await expect.element(dialog.getByText("Ce que l'outil constate")).toBeVisible();
    });

    it("names the versions with no note as long as a name is not explained", async () => {
      const dialog = await openStep([{ ...update, notes: [], silent: ["0.9.5", "1.0.0"] }]);
      await expect
        .element(
          dialog.getByText(/L'auteur n'a écrit aucune note pour les versions 0.9.5 et 1.0.0/),
        )
        .toBeVisible();
      await expect
        .element(dialog.getByRole("link", { name: "Signaler un problème" }))
        .toHaveAttribute("href", "https://github.com/neithly-com/extensions/issues");
    });

    it("says no version is silent once the others explain every name", async () => {
      const dialog = await openStep([{ ...update, silent: ["0.9.7"] }]);
      await expect.element(dialog.getByText("Notes de l'auteur")).toBeVisible();
      expect(dialog.getByText(/aucune note/).elements()).toHaveLength(0);
    });

    it("has no such step when nothing goes", async () => {
      const dialog = await openStep([]);
      await expect.element(dialog.getByRole("switch", { name: "Inscription" })).toBeVisible();
      expect(dialog.getByText("Noms qui disparaissent").elements()).toHaveLength(0);
    });
  });

  it("removes it from the branch, its tables kept unless its name is typed again", async () => {
    const removals: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "basic-auth",
              id: "neithly-com/basic-auth",
              version: "1.0.0",
              apps: ["api"],
              settings: { registration: true, session: "token" },
              tables: ["basic_auth_users"],
              routes: [],
            },
          ],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({ ...preview, installed: "1.0.0" }),
      ),
      http.post("*/projects/:projectId/extensions/:id/removal/preview", async ({ request }) => {
        const { deleteTables } = (await request.json()) as { deleteTables: boolean };
        return HttpResponse.json({
          files: [
            { path: "packages/basic-auth/src/login.route.ts", change: "removed" },
            { path: "packages/basic-auth/package.json", change: "removed" },
            { path: "neithly-studio.extensions.json", change: "changed" },
          ],
          tables: [{ name: "basic_auth_users", kept: !deleteTables }],
          neededBy: [],
          removes: ["basic-auth"],
          problems: [],
          warnings: [],
          notices: [
            {
              key: "basic-auth",
              name: "Basic Auth",
              title: { en: "Sign-ins stop", fr: "Les connexions s'arrêtent" },
              text: { en: "Nobody can sign in.", fr: "Plus personne ne peut se connecter." },
              list: {
                columns: [{ en: "Table" }, { en: "Effect" }],
                rows: [["clients", { en: "closed", fr: "fermé" }]],
              },
            },
          ],
        });
      }),
      http.post("*/projects/:projectId/extensions/:id/removal", async ({ request }) => {
        removals.push(await request.json());
        return HttpResponse.json(
          { branch: "ext/basic-auth-removal", files: [], extensions: ["basic-auth"] },
          { status: 201 },
        );
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    await screen.getByRole("button", { name: "Retirer de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Retirer Basic Auth de Boutique ?" });
    await expect.element(dialog.getByText(/Ses tables restent, avec leurs lignes/)).toBeVisible();
    await expect.element(dialog.getByText(/2 fichiers partent/)).toBeVisible();
    // What the extension says of its own removal, in the language of the console.
    await expect.element(dialog.getByText("Les connexions s'arrêtent")).toBeVisible();
    await expect.element(dialog.getByText("Plus personne ne peut se connecter.")).toBeVisible();
    await expect.element(dialog.getByRole("cell", { name: "clients" })).toBeVisible();
    await expect.element(dialog.getByRole("cell", { name: "fermé" })).toBeVisible();

    await dialog
      .getByRole("checkbox", { name: "Supprimer aussi ses tables et leurs lignes" })
      .click();
    await expect.element(dialog.getByText(/La prochaine migration les supprime/)).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Retirer en brouillons" });
    await expect.element(confirm).toBeDisabled();
    await dialog
      .getByRole("textbox", { name: "Tapez basic-auth pour supprimer ses tables." })
      .fill("basic-auth");
    await confirm.click();

    // Done, the dialog is titled by what happened, no longer by the question.
    await expect
      .element(
        screen
          .getByRole("dialog", { name: "Retirer Basic Auth de Boutique" })
          .getByText(/est retiré en brouillons sur ext\/basic-auth-removal/),
      )
      .toBeVisible();
    expect(removals).toEqual([
      { branch: "main", deleteTables: true, withDependants: false, confirm: "basic-auth" },
    ]);
  });

  it("shows what a module brings with it, asks which extension gives a capability, and sends the choice", async () => {
    const asked: Record<string, unknown>[] = [];
    const choice = {
      capability: "auth.user@1",
      options: [
        {
          id: "neithly-com/basic-auth",
          name: "Basic Auth",
          version: "1.2.0",
          verified: true,
          installed: false,
        },
        {
          id: "neithly-com/github-auth",
          name: "GitHub Auth",
          version: "1.0.0",
          verified: true,
          installed: false,
        },
      ],
    };
    const step = (key: string, name: string, reason: "chosen" | "dependency") => ({
      id: `neithly-com/${key}`,
      key,
      name,
      version: "1.0.0",
      action: "add",
      reason,
      requiredBy: reason === "dependency" ? ["permissions-scope"] : [],
      follows: [],
      verified: true,
      importFrom: null,
    });
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
        const body = (await request.json()) as { use?: Record<string, string> };
        asked.push(body);
        return HttpResponse.json(
          body.use?.["auth.user@1"] === undefined
            ? { ...preview, set: [], choices: [choice], files: [] }
            : {
                ...preview,
                set: [
                  step("permissions", "Permissions", "dependency"),
                  step("permissions-scope", "Permissions scope", "chosen"),
                ],
              },
        );
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);

    // Nothing is added while a capability has no giver chosen.
    await expect
      .element(
        dialog.getByText("Elle a besoin de quelque chose qui donne auth.user@1.", { exact: false }),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeDisabled();
    await dialog.getByRole("radio", { name: /GitHub Auth 1.0.0/ }).click();
    await expect.element(dialog.getByText("2 extensions sont ajoutées.")).toBeVisible();
    await expect
      .element(dialog.getByText(/Permissions 1.0.0 · demandée par Permissions scope/))
      .toBeVisible();
    await expect
      .poll(() => asked.at(-1)?.use)
      .toEqual({ "auth.user@1": "neithly-com/github-auth" });
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter 2 extensions en brouillons" }))
      .toBeEnabled();
  });

  it("shows what an update drags along before writing, and lets the person stay on the version", async () => {
    const step = (key: string, name: string, version: string, follows: string[]) => ({
      id: `neithly-com/${key}`,
      key,
      name,
      version,
      action: "update",
      reason: "chosen",
      requiredBy: [],
      follows,
      verified: true,
      importFrom: null,
    });
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({
          ...preview,
          installed: "1.2.0",
          set: [
            step("basic-auth", "Basic Auth", "2.0.0", []),
            step("permissions", "Permissions", "1.1.0", ["basic-auth"]),
          ],
        }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);

    await expect
      .element(dialog.getByText(/Cette version change ce que Permissions attend/))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Mettre à jour 2 extensions en brouillons" }))
      .toBeEnabled();
    await dialog.getByRole("radio", { name: /Rester sur la version 1.2.0/ }).click();
    await expect
      .element(dialog.getByRole("button", { name: "Mettre à jour 2 extensions en brouillons" }))
      .toBeDisabled();
  });

  it("says an update is refused and why, and writes nothing", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({
          ...preview,
          installed: "1.2.0",
          problems: [
            "No release of neithly-com/scope accepts the new one yet, so nothing is written",
          ],
        }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);

    await expect.element(dialog.getByText(/Mise à jour refusée/)).toBeVisible();
    await expect
      .element(dialog.getByText(/No release of neithly-com\/scope accepts/))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Mettre à jour en brouillons" }))
      .toBeDisabled();
  });

  it("says in the console's language why an add or a removal is refused (#1730)", async () => {
    const messages: Message[] = [
      { code: "neededBy", needers: ["basic-auth"], needed: "sessions" },
      { code: "noDatabase" },
      { code: "spellingDropped", kept: "admin", dropped: "Admin" },
      { code: "sameFunction", file: "a.node.ts", other: "src/b.node.ts", name: "posts.send" },
      { code: "missingExtension", name: "basic-auth", needed: "ada/unknown" },
      { code: "exclusive", names: "ada/one, ada/two", capability: "auth.user@1" },
      { code: "missingPackage", package: "drizzle-orm", extension: "Sessions" },
    ];
    const said = messages.map((message) => ({ text: messageText(message), message }));
    // A code this console does not know yet: the server's sentence is shown.
    const newer = { text: "A newer sentence of the server", message: { code: "newerCode" } };
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({
          ...preview,
          problems: [...said.map((each) => each.text), newer.text],
          said: [...said, newer],
        }),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);

    await expect
      .element(
        dialog.getByText(
          "Basic Auth a besoin de sessions : retirez Basic Auth d'abord, ou les deux ensemble.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          "Basic Auth a besoin d'une base de données : ajoutez-en une au projet d'abord.",
        ),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByText(/Le projet n'a pas le paquet drizzle-orm, dont Sessions/))
      .toBeVisible();
    await expect.element(dialog.getByText(/« Admin » ne l'est pas/)).toBeVisible();
    // What is no extension of the instance stays as the server wrote it.
    await expect.element(dialog.getByText(/a\.node\.ts et src\/b\.node\.ts/)).toBeVisible();
    await expect.element(dialog.getByText(/a besoin de ada\/unknown/)).toBeVisible();
    await expect.element(dialog.getByText(/ada\/one et ada\/two fournissent/)).toBeVisible();
    await expect.element(dialog.getByText(newer.text)).toBeVisible();
  });

  it("says that the extension is broken, its technical reason folded (#1730)", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "extension_not_added",
            message: "The plan of Basic Auth is not valid",
            problems: ["plans/default.json: unknown operation"],
            said: [
              {
                text: "The plan of Basic Auth is not valid",
                message: { code: "brokenPlan", extension: "Basic Auth" },
              },
            ],
          },
          { status: 409 },
        ),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");

    await expect
      .element(dialog.getByText(/Basic Auth ne peut pas être ajoutée avec ces réglages/))
      .toBeVisible();
    await expect
      .element(dialog.getByText("plans/default.json: unknown operation"))
      .not.toBeVisible();
    await dialog.getByText("Détails").click();
    await expect.element(dialog.getByText("plans/default.json: unknown operation")).toBeVisible();
  });

  it("says why in the console's language when the add itself is refused (#1730)", async () => {
    const message = { code: "noDatabase" as const };
    const text = messageText(message);
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      http.post("*/projects/:projectId/extensions/:id", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "extension_not_added",
            message: "Basic Auth cannot be added",
            problems: [text],
            said: [{ text, message }],
          },
          { status: 409 },
        ),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);
    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();

    await expect
      .element(dialog.getByText(/Basic Auth a besoin d'une base de données/))
      .toBeVisible();
  });

  it("says that the extension is broken when the add itself is refused (#1730)", async () => {
    const message = { code: "brokenPlan" as const, extension: "Basic Auth" };
    const text = messageText(message);
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({ branch: "main", extensions: [] }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () => HttpResponse.json(preview)),
      http.post("*/projects/:projectId/extensions/:id", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "extension_not_added",
            message: "Basic Auth cannot be added",
            problems: ["plans/default.json: Invalid input"],
            said: [{ text, message }],
          },
          { status: 409 },
        ),
      ),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter Basic Auth à Boutique" });
    await dialog.getByRole("combobox", { name: /^Applications/ }).click();
    await screen.getByRole("option", { name: /API principale/ }).click();
    await userEvent.keyboard("{Escape}");
    await goOn(dialog);
    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();

    await expect
      .element(dialog.getByText(/Basic Auth ne peut pas être ajoutée avec ces réglages/))
      .toBeVisible();
  });

  it("changes the routes of a module on the branch, keeping blank what the module says", async () => {
    const saved: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "basic-auth",
              id: "neithly-com/basic-auth",
              version: "1.0.0",
              apps: ["api"],
              settings: { registration: true, session: "token" },
              tables: ["basic_auth_users"],
              routes: [
                { method: "POST", path: "/auth/login" },
                { method: "GET", path: "/auth/me" },
              ],
              overrides: { "GET /auth/me": { access: "key" } },
            },
          ],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({ ...preview, installed: "1.0.0" }),
      ),
      http.put("*/projects/:projectId/extensions/:id/overrides", async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json(
          { branch: "ext/basic-auth-routes", files: [], extensions: ["basic-auth"] },
          { status: 201 },
        );
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    await screen.getByRole("button", { name: "Routes" }).click();
    const dialog = screen.getByRole("dialog", { name: "Routes de Basic Auth dans Boutique" });
    const paths = dialog.getByRole("textbox", { name: "Chemin" });
    await paths.first().fill("/login");
    await dialog
      .getByRole("textbox", { name: "Requêtes permises pour POST /auth/login" })
      .fill("3");
    await dialog
      .getByRole("textbox", { name: "Fenêtre en secondes pour POST /auth/login" })
      .fill("60");
    await dialog.getByRole("button", { name: "Enregistrer en brouillons" }).click();

    await expect
      .element(dialog.getByText(/sont changées en brouillons sur ext\/basic-auth-routes/))
      .toBeVisible();
    expect(saved).toEqual([
      {
        branch: "main",
        overrides: {
          "POST /auth/login": { path: "/login", rateLimit: { requests: 3, seconds: 60 } },
          "GET /auth/me": { access: "key" },
        },
      },
    ]);
  });

  it("says in the console's language why the routes are refused (#1730)", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/extensions", () =>
        HttpResponse.json({
          branch: "main",
          extensions: [
            {
              slug: "basic-auth",
              id: "neithly-com/basic-auth",
              version: "1.0.0",
              apps: ["api"],
              settings: { registration: true, session: "token" },
              tables: ["basic_auth_users"],
              routes: [
                { method: "POST", path: "/auth/login" },
                { method: "GET", path: "/auth/me" },
              ],
              overrides: { "GET /auth/me": { access: "key" } },
            },
          ],
        }),
      ),
      http.post("*/projects/:projectId/extensions/:id/preview", () =>
        HttpResponse.json({ ...preview, installed: "1.0.0" }),
      ),
      http.put("*/projects/:projectId/extensions/:id/overrides", () => {
        const message = {
          code: "routeTaken" as const,
          key: "basic-auth",
          other: "neithly-com--other",
          route: "POST /login",
        };
        const text = messageText(message);
        return HttpResponse.json(
          {
            statusCode: 409,
            problem: "routes_not_changed",
            message: "The routes of basic-auth cannot change so",
            problems: [text],
            said: [{ text, message }],
          },
          { status: 409 },
        );
      }),
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
    );
    const screen = await renderApp("/extensions?project=boutique&extension=basic-auth");

    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    await screen.getByRole("button", { name: "Routes" }).click();
    const dialog = screen.getByRole("dialog", { name: "Routes de Basic Auth dans Boutique" });
    await dialog.getByRole("textbox", { name: "Chemin" }).first().fill("/login");
    await dialog.getByRole("button", { name: "Enregistrer en brouillons" }).click();

    await expect
      .element(dialog.getByText(/changez d'abord le chemin de cette route/))
      .toBeVisible();
  });

  it("asks to open a project first when there is none, and a repository for the project", async () => {
    worker.use(
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
      getGetRepositoryMockHandler(noRepository),
    );
    // With no project at all: with one, the page is about the project of the sidebar (G21).
    worker.use(getListProjectsMockHandler({ projects: [] }));
    const outside = await renderApp("/extensions/basic-auth");
    await expect
      .element(outside.getByText("Ouvrez un projet pour ajouter ce module à ses applications."))
      .toBeVisible();
    await outside.unmount();

    worker.use(getListProjectsMockHandler({ projects: [project] }));
    const screen = await renderApp("/extensions/basic-auth?project=boutique");
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    await expect.element(screen.getByText(/Reliez d'abord un dépôt au projet/)).toBeVisible();
  });

  it("asks to open a project when its address names none, whatever was visited before (G21)", async () => {
    worker.use(
      getListExtensionsMockHandler({ extensions: [basicAuth], unread: 0 }),
      getGetRepositoryMockHandler(noRepository),
    );
    const screen = await renderApp("/extensions/basic-auth");
    // The sidebar is about no project there: the one to add to is chosen first.
    await expect
      .element(screen.getByText("Ouvrez un projet pour ajouter ce module à ses applications."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }))
      .not.toBeInTheDocument();
  });
});

it("reads the notes of a version when it is opened, not the address the registry gives", async () => {
  const changelog = "https://raw.githubusercontent.com/neithly-com/extensions/v1/CHANGELOG.md";
  const docs = { icon: null, banner: null, screenshots: [], readme: null, changelog, locales: {} };
  worker.use(
    http.get("*/marketplace", () =>
      HttpResponse.json({
        ...market,
        extensions: [{ ...market.extensions[0]!, versions: [listedVersion("1.0.0", { docs })] }],
      }),
    ),
    http.get("*/marketplace/:key/docs", () =>
      HttpResponse.json({
        readme: null,
        language: null,
        changelog: "## 1.0.0\n\nThe first one.\n\n## 0.9.0\n\nA try.\n",
      }),
    ),
  );
  const screen = await renderApp(`/extensions/${market.extensions[0]!.key}?tab=versions`);
  await screen
    .getByRole("button", { name: /1\.0\.0/ })
    .first()
    .click();
  await expect.element(screen.getByText("The first one.")).toBeVisible();
  expect(screen.getByText(changelog).elements()).toHaveLength(0);
  expect(screen.getByText("A try.").elements()).toHaveLength(0);
});

describe("the info column of an extension page", () => {
  it("tells what the tool knows beside the text, and names no project", async () => {
    worker.use(
      http.get("*/marketplace/:key/docs", () =>
        HttpResponse.json({ readme: "Le README de FastAPI.", language: "fr", changelog: null }),
      ),
    );
    const screen = await renderApp("/extensions/fastapi");
    const info = screen.getByRole("complementary", { name: "Informations" });
    // The README is asked after the column shows: left on its way, the next test received it.
    await expect.element(screen.getByText("Le README de FastAPI.")).toBeVisible();

    await expect.element(info.getByText("1.1.0 · dernière 1.2.0")).toBeVisible();
    await expect.element(info.getByText("neithly-com", { exact: true })).toBeVisible();
    await expect.element(info.getByText("MIT", { exact: true })).toBeVisible();
    await expect
      .element(info.getByRole("link", { name: "Signaler un problème" }))
      .toHaveAttribute("href", "https://github.com/neithly-com/neithly-studio-extensions/issues");
    await expect
      .element(info.getByRole("img", { name: /Versions publiées par mois/ }))
      .toBeVisible();
    // The projects that use it are the Applications tab's business, for those who reach them.
    await expect.element(info.getByText("Boutique")).not.toBeInTheDocument();
    // Beside the text, not under it, on a wide page.
    const aside = info.element().getBoundingClientRect();
    const tabs = screen.getByRole("tablist").element().getBoundingClientRect();
    expect(aside.left).toBeGreaterThanOrEqual(tabs.right);
  });
});

describe("the marketplace", () => {
  it("installs Basic Auth from its page, without typing its repository", async () => {
    const installed: unknown[] = [];
    const docs: string[] = [];
    worker.use(
      http.get("*/marketplace/:key/docs", ({ request, params }) => {
        const url = new URL(request.url);
        docs.push(
          `${String(params.key)} ${url.searchParams.get("version")} ${url.searchParams.get("language")}`,
        );
        return HttpResponse.json({
          readme: "# Basic Auth\n\nUne table d'utilisateurs et des routes de connexion.",
          language: "fr",
          changelog: null,
        });
      }),
      http.post("*/extensions", async ({ request }) => {
        installed.push(await request.json());
        return HttpResponse.json(basicAuth);
      }),
    );
    const screen = await renderApp("/extensions");
    await screen.getByRole("tab", { name: "Découvrir" }).click();

    const card = screen.getByRole("listitem").filter({ hasText: "Basic Auth" });
    await expect.element(card.getByText("Vérifiée", { exact: true })).toBeVisible();
    await expect.element(card.getByText("Par neithly-com")).toBeVisible();
    await card.getByRole("link", { name: "Basic Auth" }).click();

    // Its own page: the README first, in the language of the console.
    expect(screen.router.state.location.pathname).toBe("/extensions/neithly-com--basic-auth");
    const page = screen;
    await expect
      .element(page.getByText("Une table d'utilisateurs et des routes de connexion."))
      .toBeVisible();
    await page.getByRole("tab", { name: "Ce qu'elle apporte" }).click();
    await expect.element(page.getByText("basic_auth_users", { exact: true })).toBeVisible();
    // The newest needs a newer tool: the one this tool accepts is offered.
    await expect
      .element(
        page.getByText(
          "La version 1.2.0 demande un outil plus récent : cet outil installe la 1.1.0.",
        ),
      )
      .toBeVisible();
    expect(docs).toEqual(["neithly-com--basic-auth 1.1.0 fr"]);

    await page.getByRole("button", { name: "Installer la 1.1.0" }).click();
    await expect.poll(() => installed.length).toBe(1);
    expect(installed).toEqual([
      {
        repository: "neithly-com/neithly-studio-extensions",
        folder: "modules/basic-auth",
        ref: "v1.3.0",
      },
    ]);
  });

  it("shows an extension being installed on its page and on its card, and offers to try again", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    onTestFinished(() => release());
    let fail = true;
    worker.use(
      http.get("*/marketplace/:key/docs", () =>
        HttpResponse.json({ readme: "Basic Auth.", language: "fr", changelog: null }),
      ),
      http.post("*/extensions", async () => {
        if (fail) return HttpResponse.json({ message: "down" }, { status: 503 });
        await held;
        return HttpResponse.json(basicAuth);
      }),
    );
    const screen = await renderApp("/extensions/neithly-com--basic-auth");
    await screen.getByRole("button", { name: "Installer la 1.1.0" }).click();
    // A failure keeps the button, which now says it tries again.
    await expect.element(screen.getByRole("button", { name: "Réessayer" })).toBeVisible();
    fail = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Installation de 1.1.0…" }))
      .toBeDisabled();
    // The same install is said wherever the extension is shown.
    await expect.element(screen.getByText("Installation…", { exact: true })).toBeVisible();
    release();
  });

  it("finds an extension by its words and by who stands behind it", async () => {
    const screen = await renderApp("/extensions");
    await screen.getByRole("tab", { name: "Découvrir" }).click();
    await screen.getByRole("searchbox", { name: "Chercher dans la marketplace" }).fill("password");
    await expect.element(screen.getByRole("link", { name: "Basic Auth" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "FastAPI" })).not.toBeInTheDocument();
    await screen.getByRole("searchbox", { name: "Chercher dans la marketplace" }).fill("");
    await screen.getByRole("button", { name: "Rayon tous" }).click();
    await screen.getByRole("menuitemcheckbox", { name: "Communauté" }).click();
    await expect
      .element(screen.getByText("Aucune extension de la marketplace ne correspond."))
      .toBeVisible();
  });

  it("marks an extension imported by its address, and warns of a revoked version in use", async () => {
    const screen = await renderApp("/extensions");
    const django = screen.getByRole("listitem").filter({ hasText: "Django" });
    await expect.element(django.getByText("Non listée", { exact: true })).toBeVisible();
    const fastapi = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(fastapi.getByText("Version retirée", { exact: true })).toBeVisible();

    await screen.getByRole("link", { name: "FastAPI" }).click();
    await expect
      .element(screen.getByRole("alert").filter({ hasText: "a retiré la version" }))
      .toHaveTextContent(
        "La marketplace a retiré la version 1.1.0, qu'utilise 1 application : mettez-la à jour.",
      );
  });

  it("draws an extension that is not listed with a dashed outline and its tag on the line of its name", async () => {
    const screen = await renderApp("/extensions");
    const django = screen.getByRole("listitem").filter({ hasText: "Django" });
    const fastapi = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(django.getByText("Non listée", { exact: true })).toBeVisible();

    expect(getComputedStyle(django.element()).borderTopStyle).toBe("dashed");
    expect(getComputedStyle(fastapi.element()).borderTopStyle).toBe("solid");
    // The tag is in the header, at the right of the name and above the description, not among the tags below it.
    const name = django.getByRole("link", { name: "Django" }).element().getBoundingClientRect();
    const tag = django.getByText("Non listée", { exact: true }).element().getBoundingClientRect();
    const description = django
      .getByText(/A Python API with Django/)
      .element()
      .getBoundingClientRect();
    expect(tag.left).toBeGreaterThan(name.right);
    expect(tag.bottom).toBeLessThan(description.top);
    // Under the badge that says who stands behind it, at the right of the header.
    const badge = django
      .getByText("Communautaire", { exact: true })
      .element()
      .getBoundingClientRect();
    expect(tag.top).toBeGreaterThanOrEqual(badge.bottom);
    expect(tag.right).toBeCloseTo(badge.right, 0);
  });

  it("says on the page of an extension that is not listed what it means, as a hover and not a paragraph", async () => {
    const screen = await renderApp("/extensions/django");
    const heading = screen.getByRole("heading", { level: 1, name: "Django" });
    await expect.element(heading).toBeVisible();
    const header = heading.element().closest("header")!;
    await expect.element(screen.getByText("Non listée", { exact: true })).toBeVisible();
    expect(header.textContent).not.toContain("Importée depuis son dépôt");

    await screen.getByText("Non listée", { exact: true }).hover();
    await expect.element(screen.getByText(/Importée depuis son dépôt/)).toBeVisible();
  });

  it("knows an extension installed under the former name of the repository as the listed one", async () => {
    worker.use(
      getListExtensionsMockHandler({
        ...listed,
        extensions: listed.extensions.map((each) => ({
          ...each,
          source: {
            ...each.source,
            repository: each.source.repository.replace("neithly-studio-", "nocode-platform-"),
          },
        })),
      }),
    );
    const screen = await renderApp("/extensions");
    const fastapi = screen.getByRole("listitem").filter({ hasText: "FastAPI" });
    await expect.element(fastapi.getByText("Version retirée", { exact: true })).toBeVisible();
    await expect.element(fastapi.getByText("Non listée")).not.toBeInTheDocument();
  });

  it("keeps the import from a repository when the marketplace does not answer", async () => {
    worker.use(http.get("*/marketplace", () => new HttpResponse(null, { status: 502 })));
    const screen = await renderApp("/extensions");
    // The installed ones are shown as they are, with no mark.
    const django = screen.getByRole("listitem").filter({ hasText: "Django" });
    await expect.element(django.getByText("someone/extensions")).toBeVisible();
    await expect.element(django.getByText("Non listée")).not.toBeInTheDocument();
    await screen.getByRole("tab", { name: "Découvrir" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Le catalogue est injoignable" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await screen.getByRole("button", { name: "Importer depuis GitHub" }).click();
    await expect.element(screen.getByRole("dialog")).toBeVisible();
  });
});
