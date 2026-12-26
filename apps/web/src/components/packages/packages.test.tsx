import { QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { expect, it, onTestFinished } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { getReadSessionQueryKey } from "#src/api/generated/api";
import { InstalledBlock } from "#src/components/packages/installed-block";
import { PackagePage } from "#src/components/packages/package-page";
import { PackagesPanel } from "#src/components/packages/packages-panel";
import type { InstalledDependency } from "#src/components/packages/use-installed";
import { createQueryClient } from "#src/query-client";
import { signedIn } from "#src/test-fixtures";
import { mockApi } from "#src/testing";

const PROJECT = "0198f0b2-0000-7000-8000-000000000001";
const sent: unknown[] = [];
/** The frameworks asked of npm, one entry per request. */
const asked: string[] = [];

const dep = (name: string, range: string, dev = false): InstalledDependency => ({
  name,
  range,
  dev,
  version: range.replace(/^[\^~]/, ""),
  origin: { kind: "manifest", range, file: "package.json", locked: false },
});
const discarded: string[] = [];

const details = {
  name: "necord",
  version: "7.1.2",
  description: "A Discord library",
  license: "MIT",
  deprecated: null as string | null,
  publishedAt: "2026-12-01T10:00:00.000Z",
  installScripts: { postinstall: "node setup.js" },
  types: "included",
  dependencies: { discord: "^1.0.0" },
  peerDependencies: {} as Record<string, string>,
  optionalPeers: [] as string[],
  repository: "https://github.com/necord/necord",
  homepage: "javascript:alert(1)",
  createdAt: "2021-03-14T10:00:00.000Z",
  lastPublishedAt: "2026-12-22T10:00:00.000Z",
  maintainers: [{ name: "ada" }, { name: "bo" }] as { name: string }[],
  readme: "# Necord\n\n![logo](https://example.com/logo.png)\n\nUse it.",
  versions: [{ version: "7.1.2", publishedAt: "2026-12-01T10:00:00.000Z" }],
  flags: ["copyleft"],
  weeklyDownloads: 1200,
  advisories: [] as { id: string; title: string; severity: string; url: string | null }[],
  fixedVersion: null as string | null,
};
let imports: string[] = [];
/** The dependencies a version of the package asks for, when it is not those of `details`. */
const dependenciesOf: Record<string, Record<string, string>> = {};

const worker = mockApi(
  http.get(`*/projects/${PROJECT}/repository/files`, () =>
    HttpResponse.json({
      branch: "main",
      paths: ["package.json", "apps/bot/package.json"],
      truncated: false,
    }),
  ),
  http.get(`*/projects/${PROJECT}/repository/file`, ({ request }) => {
    const path = new URL(request.url).searchParams.get("path");
    const content =
      path === "apps/bot/package.json"
        ? JSON.stringify({ dependencies: { necord: "^7.0.0" } })
        : JSON.stringify({ devDependencies: { prettier: "3.8.0" } });
    return HttpResponse.json({
      branch: "main",
      path,
      sha: "a",
      size: content.length,
      commit: "c",
      encoding: "utf8",
      content,
    });
  }),
  http.get(`*/projects/${PROJECT}/packages/downloads`, () =>
    HttpResponse.json({
      // 51 weeks of 100 and the latest of 900, the weeks of December 2026 counted back from the 20th.
      weeks: Array.from({ length: 52 }, (_, index) => ({
        from: new Date(Date.UTC(2026, 11, 14 - 7 * (51 - index))).toISOString().slice(0, 10),
        to: new Date(Date.UTC(2026, 11, 20 - 7 * (51 - index))).toISOString().slice(0, 10),
        downloads: index === 51 ? 900 : 100,
      })),
    }),
  ),
  // Ada has a picture, the others have none.
  http.get(`*/projects/${PROJECT}/packages/avatar`, ({ request }) => {
    const who = new URL(request.url).searchParams.get("maintainer");
    return HttpResponse.json({
      avatar: who === "ada" ? "data:image/png;base64,iVBORw0KGgo=" : null,
    });
  }),
  // Only zod has a logo (a GitHub repository); the others, like a failing answer, keep the box.
  http.get(`*/projects/${PROJECT}/packages/logo`, ({ request }) => {
    const name = new URL(request.url).searchParams.get("name");
    if (name === "helmet") return HttpResponse.json({ title: "down" }, { status: 503 });
    return HttpResponse.json({
      logo: name === "zod" ? "data:image/png;base64,iVBORw0KGgo=" : null,
    });
  }),
  http.get(`*/projects/${PROJECT}/packages/popular`, ({ request }) => {
    asked.push(new URL(request.url).searchParams.get("frameworks") ?? "");
    return HttpResponse.json({
      hits: [
        {
          name: "necord",
          version: "7.1.2",
          description: "Already here",
          publishedAt: null,
          weeklyDownloads: 1200,
        },
        {
          name: "zod",
          version: "4.0.0",
          description: "Validate data",
          publishedAt: null,
          weeklyDownloads: 61_000_000,
        },
        {
          name: "helmet",
          version: "8.0.0",
          description: null,
          publishedAt: null,
          weeklyDownloads: null,
        },
      ],
    });
  }),
  http.get(`*/projects/${PROJECT}/packages/details`, ({ request }) => {
    const version = new URL(request.url).searchParams.get("version") ?? undefined;
    return HttpResponse.json({
      ...details,
      ...(version ? { version } : {}),
      dependencies: (version && dependenciesOf[version]) || details.dependencies,
    });
  }),
  http.post(`*/projects/${PROJECT}/repository/search`, () =>
    HttpResponse.json({
      branch: "main",
      head: "c",
      files: imports.map((path) => ({
        path,
        draft: false,
        lines: [{ line: 3, text: 'import { x } from "necord";', offset: 0, ranges: [] }],
      })),
      total: imports.length,
      truncated: false,
      partial: false,
      timedOut: false,
    }),
  ),
  http.get(`*/projects/${PROJECT}/repository/drafts`, () =>
    HttpResponse.json({ branch: "main", head: "c", drafts: [] }),
  ),
  http.delete(`*/projects/${PROJECT}/repository/drafts`, ({ request }) => {
    discarded.push(new URL(request.url).searchParams.get("path") ?? "");
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(`*/projects/${PROJECT}/packages`, async ({ request }) => {
    sent.push(await request.json());
    return HttpResponse.json({
      drafts: [{ path: "package.json" }],
      installed: true,
      restored: false,
    });
  }),
);

function withClient(children: React.ReactNode) {
  const queryClient = createQueryClient();
  queryClient.setQueryData(getReadSessionQueryKey(), signedIn);
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const api = { applications: [{ type: "api" }] } as never;

it("lists the installed packages under the explorer and opens one", async () => {
  const chosen: unknown[] = [];
  const screen = await render(
    withClient(
      <InstalledBlock
        projectId={PROJECT}
        branch="main"
        chosen={undefined}
        onChoose={(choice) => chosen.push(choice)}
      />,
    ),
  );
  await expect.element(screen.getByText("necord")).toBeVisible();
  await expect.element(screen.getByText("prettier")).toBeVisible();
  await screen.getByRole("button", { name: /necord/ }).click();
  expect(chosen).toEqual([{ name: "necord" }]);
});

it("folds a group of the installed packages from the chevron at its right, and opens it again (24 Dec)", async () => {
  const screen = await render(
    withClient(
      <InstalledBlock projectId={PROJECT} branch="main" chosen={undefined} onChoose={() => {}} />,
    ),
  );
  await expect.element(screen.getByText("necord")).toBeVisible();
  const group = screen.getByRole("button", { name: /apps\/bot/ });
  await expect.element(group).toHaveAttribute("aria-expanded", "true");
  await group.click();
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
  // The other group stays open, and the folded one hides its packages.
  await expect.element(screen.getByText("necord")).not.toBeVisible();
  await expect.element(screen.getByText("prettier")).toBeVisible();
  await group.click();
  await expect.element(screen.getByText("necord")).toBeVisible();
});

it("offers npm's popular packages for the frameworks of the project, without the installed ones", async () => {
  asked.length = 0;
  const chosen: unknown[] = [];
  const screen = await render(
    withClient(
      <PackagesPanel
        projectId={PROJECT}
        branch="main"
        project={api}
        chosen={undefined}
        onChoose={(choice) => chosen.push(choice)}
      />,
    ),
  );
  await expect.element(screen.getByText("Populaires sur npm")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /zod/ })).toBeVisible();
  // The order is npm's, the figure is its count of the week, and what is installed is not offered.
  await expect.element(screen.getByText(/61\s?M/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Already here/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /helmet/ })).toBeVisible();
  // The logo the server gave is shown in the row of zod; the other rows (none, or a failed
  // request) keep their box, and the list is the same.
  const row = (name: RegExp) => screen.getByRole("button", { name }).element();
  await expect
    .poll(() => row(/zod/).querySelector("img")?.getAttribute("src"))
    .toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(row(/helmet/).querySelector("img")).toBeNull();
  expect(row(/helmet/).querySelector("svg")).not.toBeNull();
  // Only the name of a framework goes to npm.
  expect(asked).toEqual(["nestjs"]);
  await screen.getByRole("button", { name: /zod/ }).click();
  expect(chosen).toEqual([{ name: "zod", version: "4.0.0" }]);
});

it("shows the page of a package, with its scripts and flags, and removes it in one request", async () => {
  sent.length = 0;
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[
          { target: ".", dependencies: [] },
          {
            target: "apps/bot",
            dependencies: [dep("necord", "^7.0.0")],
          },
        ]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByRole("heading", { name: /necord/ })).toBeVisible();
  // The image of the readme is drawn, over https and without a Referer (#1625); an unsafe link is not.
  const logo = document.querySelector("img[alt=logo]") as HTMLImageElement;
  expect(logo.src).toBe("https://example.com/logo.png");
  expect(logo.referrerPolicy).toBe("no-referrer");
  expect(document.querySelector("a[href^='javascript']")).toBeNull();
  // The info column: the facts, and only the links that leave for the web.
  const info = screen.getByRole("complementary", { name: "Informations" });
  await expect.element(info.getByText("7.1.2", { exact: true })).toBeVisible();
  await expect.element(info.getByText("MIT", { exact: true })).toBeVisible();
  await expect
    .element(info.getByRole("link", { name: "Dépôt" }))
    .toHaveAttribute("href", "https://github.com/necord/necord");
  await expect.element(info.getByRole("link", { name: "Site" })).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Sécurité" }).click();
  await expect.element(screen.getByText(/lance un script à l'installation/)).toBeVisible();
  await expect.element(screen.getByText(/code qui l'utilise/)).toBeVisible();
  await screen.getByRole("button", { name: "Retirer" }).click();
  await expect
    .poll(() => sent)
    .toEqual([{ branch: "main", action: "remove", name: "necord", target: "apps/bot" }]);
});

it("draws the downloads of the last year by week, as npm does, and reads the week under the pointer (26 Dec)", async () => {
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  const info = screen.getByRole("complementary", { name: "Informations" });
  await expect.element(info.getByText("Téléchargements", { exact: true })).toBeVisible();
  // At rest: the latest week, its dates in the language of the page, and its total.
  await expect.element(info.getByText("14/12/2026 au 20/12/2026")).toBeVisible();
  await expect.element(info.getByText("900", { exact: true })).toBeVisible();
  await expect.element(info.getByRole("img", { name: /900 la dernière semaine/ })).toBeVisible();
  // One curve and its tinted surface, and a point of the curve is read on hover.
  expect(info.element().querySelectorAll("polyline")).toHaveLength(1);
  expect(info.element().querySelectorAll("polygon")).toHaveLength(1);
  const chart = info.getByRole("img", { name: /dernière semaine/ });
  const box = chart.element().getBoundingClientRect();
  await userEvent.hover(chart, { position: { x: 2, y: box.height / 2 } });
  await expect.element(info.getByText("100", { exact: true })).toBeVisible();
  await expect.element(info.getByText("900", { exact: true })).not.toBeInTheDocument();
});

it("shows the creation and the last publication, and the collaborators with a picture or their initials (26 Dec)", async () => {
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  const info = screen.getByRole("complementary", { name: "Informations" });
  await expect.element(info.getByText("14/03/2021")).toBeVisible();
  await expect.element(info.getByText("22/12/2026")).toBeVisible();
  await expect.element(info.getByText("Collaborateurs · 2")).toBeVisible();
  await expect.element(info.getByText("ada", { exact: true })).toBeVisible();
  // Ada's picture, and the initials of the one that has none.
  await expect.poll(() => info.element().querySelectorAll("img").length).toBe(1);
  await expect.element(info.getByText("BO", { exact: true })).toBeVisible();
  // The number of collaborators is no longer a line of facts.
  await expect.element(info.getByText("Mainteneurs")).not.toBeInTheDocument();
});

it("lists the first ten collaborators and says how many others there are (26 Dec)", async () => {
  worker.use(
    http.get(`*/projects/${PROJECT}/packages/details`, () =>
      HttpResponse.json({
        ...details,
        maintainers: Array.from({ length: 24 }, (_, index) => ({ name: `person-${index + 1}` })),
      }),
    ),
  );
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  const info = screen.getByRole("complementary", { name: "Informations" });
  await expect.element(info.getByText("Collaborateurs · 24")).toBeVisible();
  await expect.element(info.getByText("person-10", { exact: true })).toBeVisible();
  await expect.element(info.getByText("person-11", { exact: true })).not.toBeInTheDocument();
  await expect.element(info.getByText("et 14 autres")).toBeVisible();
});

it("says there is no data yet when npm gave no weeks, and draws no flat line (24 Dec)", async () => {
  worker.use(
    http.get(`*/projects/${PROJECT}/packages/downloads`, () => HttpResponse.json({ weeks: null })),
  );
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  const info = screen.getByRole("complementary", { name: "Informations" });
  await expect.element(info.getByText("Pas encore de données.")).toBeVisible();
  expect(info.element().querySelector("polyline")).toBeNull();
});

it("says the downloads could not be loaded, and keeps the rest of the page (24 Dec)", async () => {
  worker.use(
    http.get(`*/projects/${PROJECT}/packages/downloads`, () =>
      HttpResponse.json({ title: "down" }, { status: 503 }),
    ),
  );
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await expect
    .element(screen.getByText("Les téléchargements n'ont pas pu être chargés."))
    .toBeVisible();
  await expect.element(screen.getByRole("heading", { name: /necord/ })).toBeVisible();
});

it("opens an installed alias by the name of the registry, and removes it under its own name (24 Dec)", async () => {
  sent.length = 0;
  imports = [];
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        // `"native": "catalog:"` standing for `npm:necord@^7`: the page reads `necord`.
        choice={{ name: "necord", installedAs: "native" }}
        installed={[
          {
            target: "apps/bot",
            dependencies: [{ ...dep("native", "catalog:"), registryName: "necord" }],
          },
        ]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByRole("heading", { name: /necord/ })).toBeVisible();
  await expect.element(screen.getByText("Ce paquet n'existe pas.")).not.toBeInTheDocument();
  // The name the manifest gives it stays visible.
  await expect.element(screen.getByText(/Installé sous le nom native/)).toBeVisible();
  // The change is made under the alias, so it stays an alias of the registry's package (#1788).
  await screen.getByRole("button", { name: "Retirer" }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      { branch: "main", action: "remove", name: "necord", alias: "native", target: "apps/bot" },
    ]);
});

it("takes the package itself, not its alias, when both are installed (24 Dec)", async () => {
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[
          {
            target: "apps/bot",
            dependencies: [
              // The alias sorts first: it must not be taken for the package.
              { ...dep("a-native", "catalog:"), registryName: "necord" },
              dep("necord", "^7.0.0"),
            ],
          },
        ]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByRole("button", { name: "Retirer" })).toBeVisible();
  await expect.element(screen.getByText(/Installé sous le nom/)).not.toBeInTheDocument();
});

it("says a package that is not from npm has no page there, and asks the registry nothing (24 Dec)", async () => {
  const before = asked.length;
  let read = 0;
  worker.use(
    http.get(`*/projects/${PROJECT}/packages/details`, () => {
      read += 1;
      return HttpResponse.json({}, { status: 404 });
    }),
  );
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "@repo/tsconfig", source: "workspace:*" }}
        installed={[]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByText(/sa source est workspace:\*/)).toBeVisible();
  await expect.element(screen.getByText("Ce paquet n'existe pas.")).not.toBeInTheDocument();
  expect(read).toBe(0);
  expect(asked.length).toBe(before);
});

it("offers nothing to change for a role that only reads", async () => {
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[]}
        blocked="Votre rôle ne fait que lire : il ne peut pas modifier les paquets."
        onClose={() => {}}
      />,
    ),
  );
  await expect.element(screen.getByText(/ne fait que lire/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Retirer" }).elements()).toHaveLength(0);
});

const installed = [
  { target: ".", dependencies: [] },
  { target: "apps/bot", dependencies: [dep("necord", "^7.0.0")] },
];
const page = (installedIn = installed, more: Partial<ComponentProps<typeof PackagePage>> = {}) =>
  withClient(
    <PackagePage
      projectId={PROJECT}
      branch="main"
      choice={{ name: "necord" }}
      installed={installedIn}
      blocked={undefined}
      onClose={() => {}}
      {...more}
    />,
  );

it("lists the dependencies in columns, opens one, and adds a missing peer", async () => {
  sent.length = 0;
  const before = { peers: details.peerDependencies, optional: details.optionalPeers };
  onTestFinished(() => {
    details.peerDependencies = before.peers;
    details.optionalPeers = before.optional;
  });
  details.peerDependencies = { rxjs: "^7", "reflect-metadata": "^0.2", zod: "^3" };
  details.optionalPeers = ["zod"];
  const opened: string[] = [];
  const screen = await render(
    page(
      [
        {
          target: "apps/bot",
          dependencies: [dep("necord", "^7.0.0"), dep("rxjs", "^7.8.0")],
        },
      ],
      { onOpenPackage: (name) => opened.push(name), from: "nestjs", onBack: () => {} },
    ),
  );
  await screen.getByRole("tab", { name: "Dépendances" }).click();
  // What the package asks of the project, the optional ones apart.
  const peers = screen.getByRole("list", { name: "Dépendances attendues" });
  await expect
    .poll(() => peers.getByRole("listitem").filter({ hasText: "rxjs" }).element().textContent)
    .toMatch(/Présente/);
  await expect
    .poll(
      () =>
        peers.getByRole("listitem").filter({ hasText: "reflect-metadata" }).element().textContent,
    )
    .toMatch(/Manque/);
  const optional = screen.getByRole("list", { name: "Facultatives" });
  await expect.poll(() => optional.getByRole("listitem").element().textContent).toMatch(/zod/);
  await expect
    .poll(() => optional.getByRole("listitem").element().textContent)
    .toMatch(/Facultative/);
  // A dependency opens its own page.
  await screen.getByRole("button", { name: "discord" }).click();
  expect(opened).toEqual(["discord"]);
  await expect.element(screen.getByRole("button", { name: "Retour à nestjs" })).toBeVisible();
  // A peer the project lacks is added from the row.
  await peers
    .getByRole("listitem")
    .filter({ hasText: "reflect-metadata" })
    .getByRole("button", { name: "Ajouter" })
    .click();
  await expect.poll(() => sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ action: "add", name: "reflect-metadata", target: "apps/bot" });
});

it("goes from one tab of the package page to the next with the arrows", async () => {
  const screen = await render(page());
  await screen.getByRole("tab", { name: "Lisez-moi" }).click();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect
    .element(screen.getByRole("tab", { name: "Versions" }))
    .toHaveAttribute("aria-selected", "true");
});

it("asks first when files still import the package being removed", async () => {
  sent.length = 0;
  imports = ["apps/bot/src/a.ts", "apps/bot/src/b.ts"];
  const screen = await render(page());
  await expect.element(screen.getByText(/Utilisé dans 2 fichiers/)).toBeVisible();
  await screen.getByRole("button", { name: "Retirer" }).click();
  await expect.element(screen.getByText(/2 fichiers importent encore necord/)).toBeVisible();
  expect(sent).toEqual([]);
  await screen.getByRole("button", { name: "Retirer quand même" }).click();
  await expect.poll(() => sent).toHaveLength(1);
  imports = [];
});

it("lists the versions of the package, and updates or goes back from the list", async () => {
  sent.length = 0;
  const before = details.versions;
  details.versions = [
    { version: "7.1.2", publishedAt: "2026-12-01T10:00:00.000Z" },
    { version: "7.0.0", publishedAt: "2026-11-01T10:00:00.000Z" },
    { version: "6.9.0", publishedAt: "2026-10-01T10:00:00.000Z" },
  ];
  const screen = await render(
    page([{ target: "apps/bot", dependencies: [dep("necord", "^7.0.0")] }]),
  );
  await screen.getByRole("tab", { name: "Versions" }).click();
  await expect.element(screen.getByText("Installée", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Passer à 7.1.2" }).click();
  await expect.poll(() => sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ action: "update", name: "necord", version: "7.1.2" });
  details.versions = before;
});

it("opens a version to see what it changes in the dependencies, and where its notes are", async () => {
  const before = { versions: details.versions, deprecated: details.deprecated };
  onTestFinished(() => {
    details.versions = before.versions;
    details.deprecated = before.deprecated;
    details.repository = "https://github.com/necord/necord";
    delete dependenciesOf["7.0.0"];
    delete dependenciesOf["7.1.2"];
  });
  details.deprecated = "Use another library.";
  details.versions = [
    { version: "7.1.2", publishedAt: "2026-12-01T10:00:00.000Z" },
    { version: "7.0.0", publishedAt: "2026-11-01T10:00:00.000Z" },
  ];
  dependenciesOf["7.0.0"] = { discord: "^1.0.0", old: "^2.0.0" };
  dependenciesOf["7.1.2"] = { discord: "^1.2.0", fresh: "^3.0.0" };
  details.repository = "https://github.com/necord/necord";
  const screen = await render(
    page([{ target: "apps/bot", dependencies: [dep("necord", "^7.0.0")] }]),
  );
  await screen.getByRole("tab", { name: "Versions" }).click();
  await screen.getByRole("button", { name: "Détail de 7.1.2" }).click();
  await expect
    .element(screen.getByText(/Dépréciée par son auteur : Use another library/))
    .toBeVisible();
  await expect.element(screen.getByText("ajoute fresh ^3.0.0")).toBeVisible();
  await expect.element(screen.getByText("retire old (était ^2.0.0)")).toBeVisible();
  await expect.element(screen.getByText("discord ^1.0.0 → ^1.2.0")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /releases sur GitHub/ }))
    .toHaveAttribute("href", "https://github.com/necord/necord/releases");
  await expect.element(screen.getByText("Lance postinstall à l'installation.")).toBeVisible();
});

it("says npm gives no notes for a version of a package with no GitHub repository", async () => {
  const before = { versions: details.versions, repository: details.repository };
  onTestFinished(() => {
    details.versions = before.versions;
    details.repository = before.repository;
  });
  details.versions = [
    { version: "7.1.2", publishedAt: "2026-12-01T10:00:00.000Z" },
    { version: "7.0.0", publishedAt: "2026-11-01T10:00:00.000Z" },
  ];
  details.repository = "https://example.com/necord.git";
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("tab", { name: "Versions" }).click();
  await screen.getByRole("button", { name: "Détail de 7.0.0" }).click();
  await expect.element(screen.getByText("npm n'en donne pas pour cette version.")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /releases/ })).not.toBeInTheDocument();
});

it("asks first for a version with a critical flaw, and only then adds it", async () => {
  sent.length = 0;
  details.advisories = [{ id: "1", title: "Prototype pollution", severity: "critical", url: null }];
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  await expect.element(screen.getByText(/faille critique connue/)).toBeVisible();
  expect(sent).toEqual([]);
  await screen.getByRole("button", { name: "Ajouter quand même" }).click();
  await expect.poll(() => sent).toHaveLength(1);
  details.advisories = [];
});

it("offers the version without the flaw first, and adds that one", async () => {
  sent.length = 0;
  details.advisories = [{ id: "1", title: "Prototype pollution", severity: "critical", url: null }];
  details.fixedVersion = "7.1.3";
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  await screen.getByRole("button", { name: "Ajouter 7.1.3 à la place" }).click();
  await expect
    .poll(() => sent)
    .toEqual([expect.objectContaining({ action: "add", version: "7.1.3" })]);
  details.advisories = [];
  details.fixedVersion = null;
});

it("sums up the flaws of the security tab, and never calls an unchecked version safe", async () => {
  details.advisories = [
    { id: "1", title: "Prototype pollution", severity: "critical", url: "https://example.com/a" },
    { id: "2", title: "Slow regex", severity: "low", url: null },
  ];
  details.fixedVersion = "7.1.3";
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("tab", { name: "Sécurité" }).click();
  await expect.element(screen.getByText("2 failles connues dans la 7.1.2.")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Prototype pollution" }))
    .toHaveAttribute("href", "https://example.com/a");
  await expect.element(screen.getByRole("button", { name: "Passer à la 7.1.3" })).toBeVisible();
  details.advisories = [];
  details.fixedVersion = null;
});

it("says the security of a version is not checked when the registry did not answer", async () => {
  details.advisories = null as never;
  const unchecked = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await unchecked.getByRole("tab", { name: "Sécurité" }).click();
  await expect.element(unchecked.getByText(/^Non vérifié/)).toBeVisible();
  details.advisories = [];
});

it("lets an admin allow the install script of the package", async () => {
  sent.length = 0;
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("checkbox", { name: "Autoriser son script d'installation" }).click();
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  await expect
    .poll(() => sent)
    .toEqual([expect.objectContaining({ action: "add", allowScripts: ["necord"] })]);
});

it("lets an admin allow later the script of a package already at this version", async () => {
  sent.length = 0;
  const same = [{ target: "apps/bot", dependencies: [dep("necord", details.version)] }];
  const screen = await render(page(same));
  const update = screen.getByRole("button", { name: /Déjà à cette version/ });
  await expect.element(update).toBeDisabled();
  await screen.getByRole("checkbox", { name: "Autoriser son script d'installation" }).click();
  await screen.getByRole("button", { name: /Mettre à jour/ }).click();
  await expect
    .poll(() => sent)
    .toEqual([expect.objectContaining({ action: "update", allowScripts: ["necord"] })]);
});

it("says the package is in the changes, committed by no one, and gives the change up in one click", async () => {
  sent.length = 0;
  discarded.length = 0;
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  await expect.element(screen.getByText(/Ajouté à vos changements/)).toBeVisible();
  await screen.getByRole("button", { name: "Annuler ce changement" }).click();
  await expect.poll(() => discarded).toEqual(["package.json"]);
});

it("shows a package being added: ring and tag on its page, a row in the list, until it is done", async () => {
  sent.length = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  onTestFinished(() => release());
  worker.use(
    http.post(`*/projects/${PROJECT}/packages`, async () => {
      await held;
      return HttpResponse.json({
        drafts: [{ path: "package.json" }],
        installed: true,
        restored: false,
      });
    }),
  );
  const screen = await render(
    withClient(
      <>
        <InstalledBlock projectId={PROJECT} branch="main" chosen={undefined} onChoose={() => {}} />
        <PackagePage
          projectId={PROJECT}
          branch="main"
          choice={{ name: "necord" }}
          installed={[{ target: "apps/bot", dependencies: [] }]}
          blocked={undefined}
          onClose={() => {}}
        />
      </>,
    ),
  );
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  // The button says what it does and cannot be pressed again; the page and the list both say it.
  await expect.element(screen.getByRole("button", { name: "Ajout dans apps/bot…" })).toBeDisabled();
  await expect.element(screen.getByText("installation en cours")).toBeVisible();
  const row = screen.getByRole("region", { name: "apps/bot" });
  await expect.element(row.getByText("necord")).toBeVisible();
  await expect.element(row.getByText("Installation…")).toBeVisible();
  release();
  await expect.element(screen.getByText(/Ajouté à vos changements/)).toBeVisible();
  await expect.element(screen.getByText("installation en cours")).not.toBeInTheDocument();
});

it("offers to try again when the change failed, and sends the same request", async () => {
  sent.length = 0;
  worker.use(
    http.post(`*/projects/${PROJECT}/packages`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ message: "down" }, { status: 503 });
    }),
  );
  const screen = await render(page([{ target: "apps/bot", dependencies: [] }]));
  await screen.getByRole("button", { name: /Ajouter à apps\/bot/ }).click();
  await expect.element(screen.getByText(/La modification a échoué/)).toBeVisible();
  await screen.getByRole("button", { name: "Réessayer" }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual(sent[0]);
});

it("says the files are back as committed when a package added then removed leaves nothing (#2036)", async () => {
  worker.use(
    http.post(`*/projects/${PROJECT}/packages`, () =>
      HttpResponse.json({ drafts: [], installed: true, restored: true }),
    ),
  );
  const screen = await render(
    withClient(
      <PackagePage
        projectId={PROJECT}
        branch="main"
        choice={{ name: "necord" }}
        installed={[{ target: "apps/bot", dependencies: [dep("necord", "^7.0.0")] }]}
        blocked={undefined}
        onClose={() => {}}
      />,
    ),
  );
  await screen.getByRole("button", { name: "Retirer" }).click();
  await expect
    .element(
      screen.getByText("De retour comme à la dernière validation : il ne reste rien à valider."),
    )
    .toBeVisible();
});
