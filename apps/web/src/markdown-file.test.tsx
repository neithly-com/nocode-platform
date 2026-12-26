// A Markdown file in the editor (V3-fichier-ordinaire, crop 3): its source and its preview side by
// side, as a workflow's documentation, the preview under the source in a narrow pane; one of them
// alone a switch away, a choice that stays. The preview reads what is typed.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { getPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const README = "README.md";
const EMPTY = "docs/vide.md";

const files: Record<string, string> = {
  [README]: [
    "# Boutique",
    "",
    "Le monorepo de la boutique.",
    "",
    "## Vérifier",
    "",
    "| Commande | Ce qu'elle fait |",
    "| --- | --- |",
    "| `pnpm check` | Tout, comme la CI |",
    "",
  ].join("\n"),
  [EMPTY]: "",
  "docs/index.md": "# Accueil\n\nCommencez par [Installer](setup.md).\n",
  "docs/setup.md": "# Installer\n\nLancez `pnpm install`.\n",
};

/** The drafts the fake API keeps, by path. */
const drafts = new Map<string, string>();

const draftBody = (path: string, content: string) => ({
  branch: "main",
  path,
  content,
  base: HEAD,
  baseSha: SHA,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts.keys()].map((path) => ({
        path,
        kind: "modified",
        base: HEAD,
        baseSha: SHA,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = drafts.get(path);
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No draft" },
          { status: 404 },
        )
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    drafts.set(body.path, body.content);
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.get("*/projects/:projectId/repository/files", () =>
    HttpResponse.json({ branch: "main", paths: Object.keys(files).toSorted(), truncated: false }),
  ),
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: { path: string; content: string }[] };
    for (const draft of body.drafts) drafts.set(draft.path, draft.content);
    return HttpResponse.json({
      drafts: body.drafts.map((draft) => draftBody(draft.path, draft.content)),
    });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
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

const editor = "/projects/boutique/editor";

type Screen = Awaited<ReturnType<typeof renderApp>>;

const code = () => document.querySelector<HTMLElement>(".cm-editor");
const preview = (screen: Screen) => screen.getByRole("region", { name: "Aperçu" });
const view = (screen: Screen, name: string) =>
  screen.getByRole("group", { name: "Vue du Markdown" }).getByRole("button", { name });

describe("a Markdown file", () => {
  it("opens with its preview beside its source, its headings under « Aperçu », its tables drawn", async () => {
    const screen = await renderApp(`${editor}?path=${README}`);
    await expect.element(preview(screen), SOON).toBeVisible();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("# Boutique");
    await expect.element(view(screen, "Côte à côte")).toHaveAttribute("aria-pressed", "true");

    const shown = preview(screen);
    await expect.element(shown.getByRole("heading", { level: 3, name: "Boutique" })).toBeVisible();
    await expect.element(shown.getByRole("heading", { level: 4, name: "Vérifier" })).toBeVisible();
    await expect.element(shown.getByRole("cell", { name: "Tout, comme la CI" })).toBeVisible();

    // Beside it: the preview starts where the code ends, at the same height.
    const left = code()!.getBoundingClientRect();
    const right = shown.element().getBoundingClientRect();
    expect(right.left).toBeGreaterThanOrEqual(left.right - 1);
    expect(Math.abs(right.top - left.top)).toBeLessThan(2);
  });

  it("shows under its source in a narrow pane", async () => {
    // The narrowest screen the editor takes: the pane is under 42 rem there.
    await page.viewport(1024, 800);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await renderApp(`${editor}?path=${README}`);
    await expect.element(preview(screen), SOON).toBeVisible();
    await expect.poll(() => code()?.getBoundingClientRect().height ?? 0, SOON).toBeGreaterThan(0);
    const top = code()!.getBoundingClientRect();
    const under = preview(screen).element().getBoundingClientRect();
    expect(under.top).toBeGreaterThanOrEqual(top.bottom - 1);
    expect(Math.abs(under.left - top.left)).toBeLessThan(2);
  });

  it("shows in its preview what is typed in its source, saved as a draft", async () => {
    const screen = await renderApp(`${editor}?path=${README}`);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("Tout, comme la CI");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}- Un point **gras**");
    const item = preview(screen).getByRole("listitem");
    await expect.element(item, SOON).toHaveTextContent("Un point gras");
    expect(item.element().querySelector("strong")?.textContent).toBe("gras");
    await expect.element(screen.getByText("Brouillon enregistré"), SOON).toBeVisible();
    expect(drafts.get(README)).toContain("- Un point **gras**");
  });

  // A draft shows its status and its "Discard" button in the row of the file: nothing right of them
  // may move, or a click aimed at "Code" lands on "Discard the draft".
  it.each([1440, 1024])(
    "keeps the views of its row where they were when a draft appears, at %i px",
    async (width) => {
      await page.viewport(width, 800);
      onTestFinished(() => page.viewport(1280, 800));
      const screen = await renderApp(`${editor}?path=${README}`);
      await expect
        .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
        .toContain("Tout, comme la CI");
      const tabs = () => screen.getByRole("group", { name: "Vue du Markdown" }).element();
      const before = tabs().getBoundingClientRect().left;

      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("{Control>}{End}{/Control}- Un point");
      await expect.element(screen.getByText("Brouillon enregistré"), SOON).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Abandonner le brouillon" }))
        .toBeVisible();

      expect(tabs().getBoundingClientRect().left).toBe(before);
    },
  );

  it("shows its preview alone, or its source alone, a choice that stays for the next file", async () => {
    const screen = await renderApp(`${editor}?path=${README}`);
    await expect.element(preview(screen), SOON).toBeVisible();

    await view(screen, "Aperçu").click();
    await expect.element(view(screen, "Aperçu")).toHaveAttribute("aria-pressed", "true");
    // The code stays in the page, out of sight, with its caret and its history.
    expect(code()).not.toBeNull();
    expect(code()!.checkVisibility()).toBe(false);
    const alone = preview(screen).element().getBoundingClientRect();
    const pane = screen.getByRole("region", { name: "Éditeur" }).element().getBoundingClientRect();
    expect(alone.width).toBeGreaterThan(pane.width - 2);

    await view(screen, "Source").click();
    await expect.element(preview(screen)).not.toBeInTheDocument();
    await expect.poll(() => code()?.checkVisibility()).toBe(true);
    expect(getPreferences().markdownView).toBe("source");
    await screen.unmount();

    // As a reload reads it.
    const again = await renderApp(`${editor}?path=${EMPTY}`, { keepPreferences: true });
    await expect.element(view(again, "Source"), SOON).toHaveAttribute("aria-pressed", "true");
    expect(preview(again).query()).toBeNull();
  });

  it("says a Markdown file with nothing in it", async () => {
    const screen = await renderApp(`${editor}?path=${EMPTY}`);
    await expect.element(preview(screen).getByText("Ce fichier est vide."), SOON).toBeVisible();
  });
});

describe("the documentation of a project (#566)", () => {
  it("opens the page a link of the preview names, on the same branch", async () => {
    const screen = await renderApp(`${editor}?path=docs/index.md`);

    await preview(screen).getByRole("link", { name: "Installer" }).click();

    await expect
      .poll(() => screen.router.state.location.search, SOON)
      .toMatchObject({ path: "docs/setup.md", branch: "main" });
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("Lancez `pnpm install`.");
  });

  it("lists its pages on the home of the editor, the README first", async () => {
    const screen = await renderApp(editor);
    const pages = screen.getByRole("list", { name: "Pages de la documentation" });

    await expect.element(pages, SOON).toBeVisible();
    expect(
      pages
        .getByRole("link")
        .elements()
        .map((link) => link.getAttribute("title")),
    ).toEqual(["README.md", "docs/index.md", "docs/setup.md", "docs/vide.md"]);
  });

  it("makes a new page from its title, as a draft, and opens it", async () => {
    const screen = await renderApp(editor);

    await screen.getByRole("button", { name: "Nouvelle page" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle page de documentation" });
    await dialog.getByRole("textbox", { name: "Titre de la page" }).fill("Installer");
    await dialog.getByRole("textbox", { name: "Titre de la page" }).fill("Setup");
    await dialog.getByRole("button", { name: "Créer la page" }).click();

    // The name of a page the branch has is refused.
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("docs/setup.md existe déjà.");
    await dialog.getByRole("textbox", { name: "Titre de la page" }).fill("Premiers pas");
    await dialog.getByRole("button", { name: "Créer la page" }).click();

    await expect
      .poll(() => screen.router.state.location.search, SOON)
      .toMatchObject({ path: "docs/premiers-pas.md" });
    expect(drafts.get("docs/premiers-pas.md")).toBe("# Premiers pas\n");
  });
});
