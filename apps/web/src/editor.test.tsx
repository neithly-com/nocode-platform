import "./styles.css";
import { readFile } from "@repo/element-index";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { getListDraftsQueryKey } from "#src/api/generated/api";
import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository, RepositoryTree } from "#src/api/generated/api.schemas";
import { showLanguage } from "#src/i18n/i18n";
import { sizeOf } from "#src/lib/format";
import { setPreferences } from "#src/lib/preferences";
import { TAB_ID } from "#src/lib/ui/tab-id";
import { linkedRepository, project } from "#src/test-fixtures";
import { giveUpDraft, mockApi, openProblems, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

const repository: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "feature/notify", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
      { name: "main", head: HEAD },
    ],
  },
};

const folder = (type: "folder", path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type,
  size: null,
});
const file = (path: string, size = 10) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size,
});

/** The folders of the branch, by path. */
const trees: Record<string, RepositoryTree["entries"]> = {
  "": [
    folder("folder", "apps"),
    file("package.json"),
    file("pnpm-lock.yaml"),
    file("logo.png"),
    file("huge.json"),
  ],
  apps: [folder("folder", "apps/api")],
  "apps/api": [file("apps/api/app.module.ts"), file("apps/api/missing.ts")],
};

const MODULE =
  'import { Module } from "@nestjs/common";\n\n@Module({})\nexport class AppModule {}\n';
const files: Record<string, string> = {
  "apps/api/app.module.ts": MODULE,
  "package.json": '{\n  "name": "boutique"\n}\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
};

/** What the explorer asked for: the branch and folder of each read. */
const asked: string[] = [];

const SHA = "a".repeat(40);

/** The drafts the fake API keeps, by path, and what it was asked. */
interface FakeDraft {
  content: string | null;
  /** `base64`: the bytes of a binary file. */
  encoding?: "utf-8" | "base64";
  /** `added`: a file the branch does not have. */
  kind?: "added";
  stale?: boolean;
  /** When it was saved, by default the same for all: another tab saving it gives another one. */
  updatedAt?: string;
  /** The tab whose typing saved it last; none by default. */
  savedBy?: string;
  savedByName?: string;
  savedByMe?: boolean;
  /** The columns the tool renamed in it; none by default. */
  renames?: { table: string; from: string; to: string }[];
}

const SAVED_AT = "2026-11-15T10:00:00.000Z";
const serverDrafts = new Map<string, FakeDraft>();
const saves: unknown[] = [];
const discards: string[] = [];
const merges: string[] = [];
const commits: unknown[] = [];
/** The saves and discards, in the order the fake API answered them. */
const writes: string[] = [];
/** While true, each save waits until the test lets it go: `heldSaves.shift()!()`. */
let holdSaves = false;
const heldSaves: (() => void)[] = [];
let mergeAnswer = { conflicts: 0, deleted: false, content: "" };
let commitAnswer: { status: number; problem?: string } = { status: 201 };

function resetDrafts() {
  serverDrafts.clear();
  saves.length = 0;
  discards.length = 0;
  merges.length = 0;
  commits.length = 0;
  writes.length = 0;
  holdSaves = false;
  for (const release of heldSaves.splice(0)) release();
  commitAnswer = { status: 201 };
}

const draftBody = (path: string, draft: FakeDraft) => ({
  branch: "main",
  path,
  content: draft.content,
  encoding: draft.encoding ?? "utf-8",
  base: HEAD,
  baseSha: draft.kind === "added" ? null : SHA,
  updatedAt: draft.updatedAt ?? SAVED_AT,
  savedBy: draft.savedBy ?? null,
  savedByName: draft.savedByName ?? null,
  savedByMe: draft.savedByMe ?? false,
  renames: draft.renames ?? [],
});

/** The list of the drafts, as the fake API keeps them. */
const draftsList = () =>
  HttpResponse.json({
    branch: "main",
    head: HEAD,
    drafts: [...serverDrafts]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, draft]) => ({
        path,
        kind: draft.kind ?? (draft.content === null ? "deleted" : "modified"),
        encoding: draft.encoding ?? "utf-8",
        base: HEAD,
        baseSha: draft.kind === "added" ? null : SHA,
        updatedAt: draft.updatedAt ?? SAVED_AT,
        savedBy: draft.savedBy ?? null,
        stale: draft.stale ?? false,
        conflicted: draft.content?.includes("<<<<<<< Your draft") ?? false,
      })),
  });

/** The texts the page said it typed over, in the saves the fake API merged. */
const mergedOver: string[] = [];
/** Whether the fake API merges a stale save that says its ancestor, as the real one; else it refuses. */
let mergeStaleSaves = false;
/** The merge of the fake API: theirs, then what was typed here after the module. */
const mergeOnSave = (theirs: string, typed: string) => `${theirs}${typed.slice(MODULE.length)}`;

const draftHandlers = [
  http.get("*/projects/:projectId/repository/drafts", draftsList),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const draft = serverDrafts.get(path);
    return draft
      ? HttpResponse.json(draftBody(path, draft))
      : HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No draft" },
          { status: 404 },
        );
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as FakeDraft & {
      path: string;
      previous?: string | null;
      ancestor?: string;
    };
    if (holdSaves) await new Promise<void>((resolve) => heldSaves.push(resolve));
    // As the API: a text typed over a draft saved since is refused, or merged when it says the text
    // it was typed over (ADR 0034).
    const there = serverDrafts.get(body.path);
    if (
      body.previous !== undefined &&
      there !== undefined &&
      body.previous !== (there.updatedAt ?? SAVED_AT)
    ) {
      if (mergeStaleSaves && body.ancestor !== undefined) {
        mergedOver.push(body.ancestor);
        const merged = { content: mergeOnSave(there.content ?? "", body.content ?? "") };
        saves.push(body);
        serverDrafts.set(body.path, merged);
        return HttpResponse.json(draftBody(body.path, merged));
      }
      return HttpResponse.json(
        { statusCode: 409, problem: "draft_changed", message: "Saved since" },
        { status: 409 },
      );
    }
    saves.push(body);
    writes.push(`PUT ${body.path}`);
    const draft = {
      content: body.content,
      ...(body.encoding && { encoding: body.encoding }),
      ...(body.savedBy && { savedBy: body.savedBy }),
    };
    serverDrafts.set(body.path, draft);
    return HttpResponse.json(draftBody(body.path, draft));
  }),
  http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    discards.push(path);
    writes.push(`DELETE ${path}`);
    serverDrafts.delete(path);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("*/projects/:projectId/repository/drafts/merge", async ({ request }) => {
    const { path } = (await request.json()) as { path: string };
    merges.push(path);
    // Bytes are kept as they are, over the branch's: the merge moves their base only.
    const before = serverDrafts.get(path);
    const draft =
      before?.encoding === "base64"
        ? { ...before, stale: false }
        : { content: mergeAnswer.content };
    serverDrafts.set(path, draft);
    return HttpResponse.json({
      conflicts: mergeAnswer.conflicts,
      deleted: mergeAnswer.deleted,
      draft: draftBody(path, draft),
    });
  }),
  http.post("*/projects/:projectId/repository/commits", async ({ request }) => {
    if (commitAnswer.status !== 201) {
      return HttpResponse.json(
        { statusCode: commitAnswer.status, problem: commitAnswer.problem, message: "Refused" },
        { status: commitAnswer.status },
      );
    }
    const body = (await request.json()) as { paths: string[] };
    commits.push(body);
    for (const path of body.paths) serverDrafts.delete(path);
    return HttpResponse.json(
      { branch: "main", commit: "b".repeat(40), parent: HEAD, pushed: true, committed: body.paths },
      { status: 201 },
    );
  }),
];

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  ...draftHandlers,
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/files", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      paths: Object.keys(files).toSorted(),
      truncated: false,
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const url = new URL(request.url);
    const path = url.searchParams.get("path") ?? "";
    asked.push(`${url.searchParams.get("branch")}:${path}`);
    const entries = trees[path];
    return entries
      ? HttpResponse.json({ branch: url.searchParams.get("branch"), path, entries })
      : HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No folder" },
          { status: 404 },
        );
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const url = new URL(request.url);
    const path = url.searchParams.get("path")!;
    const base = {
      branch: url.searchParams.get("branch"),
      path,
      sha: "a".repeat(40),
      commit: HEAD,
    };
    if (/\.(png|zip)$/.test(path)) {
      return HttpResponse.json({ ...base, size: 2048, encoding: "binary", content: null });
    }
    if (path === "huge.json") {
      return HttpResponse.json(
        { statusCode: 413, problem: "too_large", message: "Too large" },
        { status: 413 },
      );
    }
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({ ...base, size: content.length, encoding: "utf-8", content });
  }),
);

const editor = "/projects/boutique/editor";

const editorText = () => document.querySelector(".cm-content")?.textContent ?? "";

describe("the editor of a project", () => {
  it("shows the setup alone, centred and with no title, while the project has no repository", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ ...repository, createdAt: null, workspace: null }),
      ),
    );
    const screen = await renderApp("/projects/boutique/editor");
    await expect
      .element(
        screen.getByText(
          "Ce projet n'a pas encore de dépôt : le code s'ouvre ici une fois qu'il en a un.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Créer le dépôt" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 }).query()).toBeNull();
  });

  it("opens a file from the tree, reading each folder as it opens", async () => {
    asked.length = 0;
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree", { name: "Fichiers de la branche main" });
    await expect.element(tree.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    // `apps` is open from the start (lot 6 of the big test), read with the root.
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toBeVisible();
    expect(asked).toEqual(["main:", "main:apps"]);

    await tree.getByRole("treeitem", { name: "api" }).click();
    await tree.getByRole("treeitem", { name: "app.module.ts" }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        path: "apps/api/app.module.ts",
      });
    await expect.poll(editorText).toContain("export class AppModule {}");
    await expect
      .element(screen.getByRole("heading", { name: "app.module.ts", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText("TypeScript", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    await expect
      .element(tree.getByRole("treeitem", { name: "app.module.ts" }))
      .toHaveAttribute("aria-selected", "true");
    expect(asked).toEqual(["main:", "main:apps", "main:apps/api"]);
    // Each file says what it is by its icon (V3-explorateur): a module, a file of code, a file a
    // tool knows by its name, the lock of the packages, a JSON file, an image.
    const iconOf = (name: string) =>
      tree.getByRole("treeitem", { name }).element().querySelectorAll("svg")[1]?.classList;
    expect(iconOf("app.module.ts")).toContain("lucide-blocks");
    expect(iconOf("missing.ts")).toContain("lucide-file-code");
    expect(iconOf("package.json")).toContain("lucide-package");
    expect(iconOf("pnpm-lock.yaml, lecture seule")).toContain("lucide-file-lock");
    expect(iconOf("huge.json")).toContain("lucide-file-braces");
    expect(iconOf("logo.png")).toContain("lucide-image");
  });

  // Scrolled sideways, the code passed under the line numbers and showed through them: they had
  // no background (test of 2026-12-13).
  it("hides under the line numbers the code scrolled sideways", async () => {
    files["wide.ts"] = `export const words = "${"mot ".repeat(200)}";\n`;
    onTestFinished(() => {
      delete files["wide.ts"];
    });
    await renderApp(`${editor}?path=wide.ts`);
    await expect.poll(editorText).toContain("mot mot");
    const scroller = document.querySelector<HTMLElement>(".cm-scroller")!;
    scroller.scrollLeft = 400;
    expect(scroller.scrollLeft).toBeGreaterThan(0);

    const transparent = "rgba(0, 0, 0, 0)";
    const gutters = getComputedStyle(document.querySelector(".cm-gutters")!).backgroundColor;
    expect(gutters).not.toBe(transparent);
    // The background around the code: the first one under the editor that is not transparent.
    let surface: HTMLElement = scroller;
    while (surface.parentElement && getComputedStyle(surface).backgroundColor === transparent) {
      surface = surface.parentElement;
    }
    expect(gutters).toBe(getComputedStyle(surface).backgroundColor);
  });

  it("draws a folder by what it holds: an application by its type, the folders of the monorepo, a database package", async () => {
    const tree: Record<string, RepositoryTree["entries"]> = {
      "": [
        folder("folder", "apps"),
        folder("folder", "docker"),
        folder("folder", "docs"),
        folder("folder", "notes"),
        folder("folder", "packages"),
        folder("folder", "scripts"),
        folder("folder", "tooling"),
      ],
      apps: [
        folder("folder", "apps/api"),
        folder("folder", "apps/legacy"),
        folder("folder", "apps/site"),
      ],
      "apps/api": [folder("folder", "apps/api/docs")],
      packages: [folder("folder", "packages/db")],
    };
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            applications: [
              ...project.applications,
              {
                id: "0198f0b2-0000-7000-8000-0000000000aa",
                slug: "site",
                name: "Site",
                type: "web",
                group: null,
                missingSince: null,
                upcoming: false,
              },
            ],
          },
        ],
      }),
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        return HttpResponse.json({ branch: "main", path, entries: tree[path] ?? [] });
      }),
    );
    const screen = await renderApp(editor);
    const explorer = screen.getByRole("tree");
    const iconOf = (name: string) =>
      explorer.getByRole("treeitem", { name, exact: true }).element().querySelectorAll("svg")[1]
        ?.classList;
    await expect.element(explorer.getByRole("treeitem", { name: "site" })).toBeVisible();
    expect(iconOf("apps")).toContain("lucide-layout-grid");
    expect(iconOf("api")).toContain("lucide-server");
    expect(iconOf("site")).toContain("lucide-app-window");
    // A folder of `apps` that no application of the project has: a folder like any other.
    expect(iconOf("legacy")).toContain("lucide-folder");
    expect(iconOf("docker")).toContain("lucide-container");
    expect(iconOf("docs")).toContain("lucide-book-open");
    expect(iconOf("packages")).toContain("lucide-boxes");
    expect(iconOf("scripts")).toContain("lucide-square-terminal");
    expect(iconOf("tooling")).toContain("lucide-wrench");
    expect(iconOf("notes")).toContain("lucide-folder");

    // A folder known by its place only there: `docs` of an app is a folder like any other.
    await explorer.getByRole("treeitem", { name: "api", exact: true }).click();
    const iconAt = (path: string) =>
      explorer.element().querySelector(`[data-path="${path}"]`)?.querySelectorAll("svg")[1]
        ?.classList;
    await expect.poll(() => iconAt("apps/api/docs")).toContain("lucide-folder");
    await explorer.getByRole("treeitem", { name: "packages", exact: true }).click();
    await expect.element(explorer.getByRole("treeitem", { name: "db" })).toBeVisible();
    expect(iconOf("db")).toContain("lucide-database");
  });

  it("opens the folders of the file in its address", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    const tree = screen.getByRole("tree");
    await expect
      .element(tree.getByRole("treeitem", { name: "app.module.ts" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(tree.getByRole("treeitem", { name: "apps", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    // Closed by the viewer, a folder of the open file stays closed.
    await tree.getByRole("treeitem", { name: "apps", exact: true }).click();
    await expect
      .element(tree.getByRole("treeitem", { name: "apps", exact: true }))
      .toHaveAttribute("aria-expanded", "false");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).not.toBeInTheDocument();
  });

  it("moves in the tree with the keyboard", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    const apps = tree.getByRole("treeitem", { name: "apps", exact: true });
    await expect.element(apps).toHaveAttribute("tabindex", "0");
    // Open from the start: left closes it, right opens it again.
    await expect.element(apps).toHaveAttribute("aria-expanded", "true");
    (apps.element() as HTMLElement).focus();

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(apps).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(apps).toHaveAttribute("aria-expanded", "true");
    // Once the folder is read, right goes into it.
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "app.module.ts" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(editorText).toContain("AppModule");

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(tree.getByRole("treeitem", { name: "api" }))
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{End}");
    await expect.element(tree.getByRole("treeitem", { name: "huge.json" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect.element(apps).toHaveFocus();
  });

  it("leaves the tree where it was scrolled when a folder opens", async () => {
    const notes = Array.from({ length: 60 }, (_, index) =>
      file(`notes-${String(index).padStart(2, "0")}.md`),
    );
    const long: Record<string, RepositoryTree["entries"]> = {
      ...trees,
      "": [folder("folder", "apps"), ...notes, folder("folder", "zz")],
      zz: [file("zz/end.ts")],
    };
    worker.use(
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        return HttpResponse.json({ branch: "main", path, entries: long[path] ?? [] });
      }),
    );
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    const tree = screen.getByRole("tree");
    await expect
      .element(tree.getByRole("treeitem", { name: "app.module.ts" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(tree.getByRole("treeitem", { name: "zz" })).toBeInTheDocument();

    const scroller = tree.element().parentElement!;
    scroller.scrollTop = scroller.scrollHeight;
    const top = scroller.scrollTop;
    expect(top).toBeGreaterThan(0);
    await tree.getByRole("treeitem", { name: "zz" }).click();
    await expect.element(tree.getByRole("treeitem", { name: "end.ts" })).toBeInTheDocument();
    // The effects of that render have run.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(scroller.scrollTop).toBe(top);
  });

  it("says why a file is read only in the language of the console", async () => {
    const screen = await renderApp(`${editor}?path=pnpm-lock.yaml`);
    setPreferences({ language: "en" });
    await showLanguage("en");
    onTestFinished(async () => {
      setPreferences({ language: "fr" });
      await showLanguage("fr");
    });
    await expect
      .element(screen.getByText("Read-only: this file is written by pnpm."))
      .toBeVisible();
  });

  it("opens a file a tool writes read only", async () => {
    const screen = await renderApp(`${editor}?path=pnpm-lock.yaml`);
    await expect.poll(editorText).toContain("lockfileVersion");
    await expect
      .element(screen.getByText("Lecture seule : ce fichier est écrit par pnpm."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "pnpm-lock.yaml, lecture seule" }))
      .toBeVisible();
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("changed");
    expect(editorText()).not.toContain("changed");
    await expect.element(screen.getByRole("button", { name: "Rétablir" })).not.toBeInTheDocument();
  });

  it("greys the secondary files, hides them but the open one, those with a draft and their folders, or shows them as the others (P14)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    serverDrafts.set("turbo.json", { content: "{}\n" });
    const tree: Record<string, RepositoryTree["entries"]> = {
      "": [
        folder("folder", "apps"),
        folder("folder", "docker"),
        folder("folder", "scripts"),
        file("package.json"),
        file("pnpm-lock.yaml"),
        file("turbo.json"),
      ],
      scripts: [file("scripts/bootstrap.ts"), file("scripts/seed.ts")],
    };
    worker.use(
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        return HttpResponse.json({ branch: "main", path, entries: tree[path] ?? [] });
      }),
      http.get("*/projects/:projectId/repository/file", ({ request }) =>
        HttpResponse.json({
          branch: "main",
          path: new URL(request.url).searchParams.get("path"),
          sha: SHA,
          commit: HEAD,
          size: 12,
          encoding: "utf-8",
          content: "export {};\n",
        }),
      ),
    );
    const screen = await renderApp(`${editor}?path=scripts/seed.ts`);
    const explorer = screen.getByRole("tree");
    const row = (name: string) => explorer.getByRole("treeitem", { name, exact: true });
    const greyed = (name: string) =>
      row(name).element().classList.contains("text-muted-foreground");

    // Greyed at first, and said so; the open file is not greyed, chosen.
    await expect.element(row("docker")).toBeVisible();
    expect(greyed("docker")).toBe(true);
    await expect.element(row("docker")).toHaveAccessibleDescription("Fichier secondaire");
    await expect.element(row("package.json")).not.toHaveAccessibleDescription("Fichier secondaire");
    expect(greyed("pnpm-lock.yaml, lecture seule")).toBe(true);
    // The folder of the open file, read after the root.
    await expect.element(row("bootstrap.ts")).toBeVisible();
    expect(greyed("bootstrap.ts")).toBe(true);
    expect(greyed("package.json")).toBe(false);
    expect(greyed("apps")).toBe(false);
    await expect.element(row("seed.ts")).toHaveAttribute("aria-selected", "true");
    expect(greyed("seed.ts")).toBe(false);

    // Hidden: the open file and its folder stay, and a file with a draft; the rest goes, and the
    // rows count again.
    await expect.element(row("turbo.json, modifié")).toBeVisible();
    setPreferences({ secondaryFiles: "hidden" });
    await expect.element(row("turbo.json, modifié")).toHaveAttribute("aria-setsize", "4");
    expect(greyed("turbo.json, modifié")).toBe(true);
    await expect.element(row("docker")).not.toBeInTheDocument();
    await expect.element(row("pnpm-lock.yaml, lecture seule")).not.toBeInTheDocument();
    await expect.element(row("bootstrap.ts")).not.toBeInTheDocument();
    await expect.element(row("seed.ts")).toHaveAttribute("aria-posinset", "1");
    await expect.element(row("seed.ts")).toHaveAttribute("aria-setsize", "1");
    expect(greyed("scripts")).toBe(true);
    await expect.element(row("package.json")).toHaveAttribute("aria-setsize", "4");
    await expect.element(row("package.json")).toHaveAttribute("aria-posinset", "3");

    // As the others: no grey, nothing said.
    setPreferences({ secondaryFiles: "normal" });
    await expect.element(row("docker")).toBeVisible();
    expect(greyed("docker")).toBe(false);
    await expect.element(row("docker")).not.toHaveAccessibleDescription("Fichier secondaire");
    expect(greyed("turbo.json, modifié")).toBe(false);
    await expect.element(row("pnpm-lock.yaml, lecture seule")).toBeVisible();
  });

  it("lists the elements of the branch under the files, each one opening its file (#495)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    const workflow = "apps/orders/ship.workflow.ts";
    const tree: Record<string, RepositoryTree["entries"]> = {
      "": [folder("folder", "apps")],
      apps: [folder("folder", "apps/orders")],
      "apps/orders": [file(workflow)],
    };
    const { elements } = readFile(
      workflow,
      '@Workflow({ slug: "ship", trigger: { type: "manual" } })\nexport class ShipWorkflow {}\n',
    );
    worker.use(
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        return HttpResponse.json({ branch: "main", path, entries: tree[path] ?? [] });
      }),
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({ branch: "main", head: HEAD, truncated: false, problems: [], elements }),
      ),
    );
    const screen = await renderApp(editor);

    const list = screen.getByRole("region", { name: "Workflows" });
    await expect.element(list.getByRole("button", { name: "ship" })).toBeVisible();

    await list.getByRole("button", { name: "ship" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "ship.workflow.ts" }))
      .toBeVisible();
  });

  it("warns of a clock read in a file the workflow imports (#1218)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    const path = "apps/orders/src/book.workflow.ts";
    const time: Record<string, string> = {
      [path]:
        'import { clinicDay } from "#src/clinic-time";\n\nexport class BookWorkflow {\n  async run() {\n    clinicDay();\n  }\n}\n',
      "apps/orders/src/clinic-time.ts": "export const clinicDay = () => new Date();\n",
    };
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        const asked = new URL(request.url).searchParams.get("path")!;
        const content = time[asked]!;
        return HttpResponse.json({
          branch: "main",
          path: asked,
          sha: "a".repeat(40),
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
      }),
    );
    const screen = await renderApp(`${editor}?path=${encodeURIComponent(path)}`);

    await expect.element(screen.getByText(/clinicDay\(\)/).last()).toBeVisible();
    const list = await openProblems(screen);
    await expect.element(list.getByText(/dans run|à chaque reprise/).first()).toBeVisible();
  });

  it("keeps the tools of the files in a row under the tabs, and the elements for the files alone (24 Dec)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    const screen = await renderApp(editor);
    const tabs = screen.getByRole("tablist", { name: "Volets de l'explorateur" });
    const collapse = screen.getByRole("button", { name: "Tout replier" });
    await expect.element(collapse).toBeVisible();
    const block = () => document.querySelector("nav[aria-label=Explorateur] details");
    expect(block()?.textContent).toContain("Éléments");
    // Under the tabs, never beside them: three words and three buttons did not fit in 224 px.
    expect(collapse.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      tabs.element().getBoundingClientRect().bottom,
    );
    // The three tabs are all in view, none cut or scrolled.
    const list = tabs.element();
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);

    await screen.getByRole("tab", { name: "Rechercher" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Tout replier" }))
      .not.toBeInTheDocument();
    expect(block()).toBeNull();
  });

  it("reads the manifests and the lockfile of the project only once the Packages side is open (24 Dec)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    const read: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        read.push(new URL(request.url).searchParams.get("path") ?? "");
        // Nothing answered here: the handler of the page goes on.
        return undefined;
      }),
    );
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("button", { name: "Tout replier" })).toBeVisible();
    // The editor open reads no manifest and no lockfile: only the files it shows. The reads of a
    // page start as it renders: they are given the time to show, as they did before.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(read).not.toContain("pnpm-lock.yaml");
    expect(read).not.toContain("package.json");

    await screen.getByRole("tab", { name: "Paquets" }).click();
    await vi.waitFor(() => expect(read).toContain("pnpm-lock.yaml"));
    expect(read).toContain("package.json");
  });

  it("sizes the height of the list of elements by its top edge, and keeps it (#495)", async () => {
    resetDrafts();
    onTestFinished(resetDrafts);
    const workflow = "apps/orders/ship.workflow.ts";
    const { elements } = readFile(
      workflow,
      '@Workflow({ slug: "ship", trigger: { type: "manual" } })\nexport class ShipWorkflow {}\n',
    );
    worker.use(
      http.get("*/projects/:projectId/repository/tree", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path") ?? "";
        return HttpResponse.json({ branch: "main", path, entries: [] });
      }),
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({ branch: "main", head: HEAD, truncated: false, problems: [], elements }),
      ),
    );
    const screen = await renderApp(editor);
    const list = screen.getByRole("region", { name: "Workflows" });
    await expect.element(list.getByRole("button", { name: "ship" })).toBeVisible();
    const edge = screen.getByRole("separator", { name: "Hauteur de la liste des éléments" });
    const before = Number(edge.element().getAttribute("aria-valuenow"));

    edge.element().focus();
    await userEvent.keyboard("{ArrowUp}");

    await expect.element(edge).toHaveAttribute("aria-valuenow", String(before + 16));
  });

  it("finds the elements of the project in Ctrl K, and opens one's file (ADR 0020)", async () => {
    const path = "apps/orders/ship.workflow.ts";
    const [element] = readFile(
      path,
      '@Workflow({ slug: "ship-order", trigger: { type: "manual" } })\nexport class ShipWorkflow {}\n',
    ).elements;
    const branches: (string | null)[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/index", ({ request }) => {
        branches.push(new URL(request.url).searchParams.get("branch"));
        return HttpResponse.json({
          branch: "main",
          head: HEAD,
          truncated: false,
          problems: [],
          elements: [element],
        });
      }),
    );
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("tree")).toBeVisible();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    const palette = screen.getByRole("dialog", { name: "Palette de commandes" });
    await palette.getByRole("combobox").fill("ship");

    const option = palette.getByText("ship-order", { exact: true });
    await expect.element(option).toBeVisible();
    await expect.element(palette.getByText("Workflow", { exact: true })).toBeVisible();
    await option.click();

    await expect.element(palette).not.toBeInTheDocument();
    await expect.poll(() => screen.router.state.location.search).toMatchObject({ path });
    // The branch the editor shows: the index of another would list other elements.
    expect(branches.at(-1)).toBe(screen.router.state.location.search.branch ?? "main");
  });

  it("finds a file of the project in Ctrl K by part of its path, and opens it (ADR 0020)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/files", () =>
        HttpResponse.json({
          branch: "main",
          paths: ["README.md", "apps/api/src/app.module.ts", "docs/notes.md"],
          truncated: false,
        }),
      ),
    );
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("tree")).toBeVisible();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    const palette = screen.getByRole("dialog", { name: "Palette de commandes" });
    // Nothing typed: no file, thousands of them would bury the pages.
    await expect.element(palette.getByText("Aller à", { exact: true })).toBeVisible();
    expect(palette.getByText("Fichiers", { exact: true }).elements()).toEqual([]);

    await palette.getByRole("combobox").fill("app.mod");

    const option = palette.getByText("apps/api/src/app.module.ts", { exact: true });
    await expect.element(option).toBeVisible();
    await expect.element(palette.getByText("Fichier", { exact: true })).toBeVisible();
    expect(palette.getByText("docs/notes.md").elements()).toEqual([]);
    await option.click();

    await expect.element(palette).not.toBeInTheDocument();
    await expect
      .poll(() => screen.router.state.location.search)
      .toMatchObject({ path: "apps/api/src/app.module.ts" });
  });

  it("says a binary file does not open, and downloads it", async () => {
    const screen = await renderApp(`${editor}?path=images.zip`);
    await expect
      .element(screen.getByText("Fichier binaire (2 ko) : il ne s'ouvre pas dans l'éditeur."))
      .toBeVisible();
    await expect.element(screen.getByTitle("Format du fichier")).toHaveTextContent("ZIP");
    const download = screen.getByRole("link", { name: "Télécharger" });
    await expect.element(download).toHaveAttribute("title", "Télécharger images.zip");
    await expect.element(download).toHaveAttribute("download", "images.zip");
    expect(download.element().getAttribute("href")).toMatch(
      /\/projects\/[^/]+\/repository\/raw\?branch=main&path=images\.zip&download=1$/,
    );
  });

  it("says why a file does not open in the middle of its pane, under an icon", async () => {
    const screen = await renderApp(`${editor}?path=images.zip`);
    const words = screen.getByText("Fichier binaire (2 ko) : il ne s'ouvre pas dans l'éditeur.");
    await expect.element(words).toBeVisible();
    const pane = screen.getByRole("region", { name: "Éditeur" }).element();
    // The room under the bar of the file.
    const bar = pane.firstElementChild!.getBoundingClientRect();
    const room = pane.getBoundingClientRect();
    const text = words.element().getBoundingClientRect();
    expect((text.left + text.right) / 2).toBeCloseTo((room.left + room.right) / 2, 0);
    const icon = words.element().closest("[data-state-block]")!.querySelector("svg")!;
    const block = icon.closest("[data-state-block]")!.getBoundingClientRect();
    expect((block.top + block.bottom) / 2).toBeCloseTo((bar.bottom + room.bottom) / 2, 0);
    expect(icon.getBoundingClientRect().bottom).toBeLessThanOrEqual(text.top);
  });

  it("says a file is too large for the editor, and downloads it", async () => {
    const screen = await renderApp(`${editor}?path=huge.json`);
    await expect
      .element(screen.getByText("Ce fichier est trop gros pour l'éditeur : plus de 2 Mo."))
      .toBeVisible();
    const download = screen.getByRole("link", { name: "Télécharger" });
    await expect.element(download).toHaveAttribute("download", "huge.json");
    expect(download.element().getAttribute("href")).toMatch(
      /\/repository\/raw\?branch=main&path=huge\.json&download=1$/,
    );
  });

  describe("an image of the branch", () => {
    /** What the fake API served of the bytes, by query. */
    const raws: string[] = [];
    /** The bytes of the route, by path: a PNG of 3 × 2 unless a test gives others. */
    async function serveRaw(bytes?: BodyInit) {
      raws.length = 0;
      const canvas = new OffscreenCanvas(3, 2);
      canvas.getContext("2d")!.fillRect(0, 0, 3, 2);
      const png = bytes ?? (await canvas.convertToBlob({ type: "image/png" }));
      worker.use(
        http.get("*/projects/:projectId/repository/raw", ({ request }) => {
          raws.push(new URL(request.url).search);
          return new HttpResponse(png, { headers: { "Content-Type": "image/png" } });
        }),
      );
    }

    it("is drawn in its pane, with its format, its size in pixels and in bytes", async () => {
      await serveRaw();
      const screen = await renderApp(`${editor}?path=logo.png`);
      const preview = screen.getByRole("img", { name: "Aperçu de logo.png" });
      await expect.element(preview).toBeVisible();
      await expect.element(screen.getByText("3 × 2 · 2 ko")).toBeVisible();
      expect((preview.element() as HTMLImageElement).naturalWidth).toBe(3);
      await expect.element(screen.getByTitle("Format du fichier")).toHaveTextContent("PNG");
      // Its bytes as the branch has them, to show: never the download.
      expect(raws).toEqual([`?branch=main&path=logo.png&sha=${SHA}`]);
      await expect.element(screen.getByText(/Fichier binaire/)).not.toBeInTheDocument();
      // Downloaded as any other file.
      const download = screen.getByRole("link", { name: "Télécharger" });
      await expect.element(download).toHaveAttribute("title", "Télécharger logo.png");
      expect(download.element().getAttribute("href")).toMatch(
        /\/repository\/raw\?branch=main&path=logo\.png&download=1$/,
      );
    });

    it("that does not draw says so, and still downloads", async () => {
      await serveRaw("not a png");
      const screen = await renderApp(`${editor}?path=broken.png`);
      await expect
        .element(
          screen.getByText(
            "Cette image ne s'affiche pas (2 ko) : il ne s'ouvre pas dans l'éditeur.",
          ),
        )
        .toBeVisible();
      await expect
        .element(screen.getByRole("img", { name: "Aperçu de broken.png" }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByRole("link", { name: "Télécharger" })).toBeVisible();
    });

    it("deleted by its draft says it goes with the next commit, and keeps it when asked", async () => {
      resetDrafts();
      await serveRaw();
      serverDrafts.set("logo.png", { content: null });
      const screen = await renderApp(`${editor}?path=logo.png`);
      await expect
        .element(screen.getByText("Ce fichier sera supprimé au prochain commit."))
        .toBeVisible();
      await screen.getByRole("button", { name: "Garder le fichier" }).click();
      await expect.poll(() => discards).toEqual(["logo.png"]);
      await expect.element(screen.getByRole("img", { name: "Aperçu de logo.png" })).toBeVisible();
    });

    /** A PNG of `width` × `height`, as a file chosen in the browser. */
    async function pngFile(width: number, height: number, name = "nouveau.png") {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.fillRect(0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      return new File([blob], name, { type: "image/png" });
    }
    const base64Of = async (file: Blob) =>
      btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
    /** The field « Remplacer » opens, hidden as a file field is. */
    const chooser = () => browser.elementLocator(document.querySelector('input[type="file"]')!);

    it("is replaced by another image of its type, drawn from its draft, and goes back to the branch's", async () => {
      resetDrafts();
      await serveRaw();
      const screen = await renderApp(`${editor}?path=logo.png`);
      const replace = screen.getByRole("button", { name: "Remplacer" });
      await expect
        .element(replace)
        .toHaveAttribute("title", "Remplacer logo.png par une autre image");
      expect(document.querySelector('input[type="file"]')!.getAttribute("accept")).toBe(
        "image/png,.png",
      );
      const chosen = await pngFile(5, 4);
      await userEvent.upload(chooser(), chosen);

      // Saved as a draft of its bytes, from the file as read.
      await expect
        .poll(() => saves)
        .toEqual([
          {
            branch: "main",
            path: "logo.png",
            content: await base64Of(chosen),
            encoding: "base64",
            base: HEAD,
            baseSha: SHA,
            // Over no draft: refused if another tab saved one since.
            previous: null,
          },
        ]);
      await expect.element(screen.getByText(`5 × 4 · ${sizeOf(chosen.size)}`)).toBeVisible();
      await expect
        .element(screen.getByText("Remplacée dans un brouillon : le prochain commit l'enregistre."))
        .toBeVisible();
      const preview = screen.getByRole("img", { name: "Aperçu de logo.png" });
      expect(preview.element().getAttribute("src")).toMatch(/^data:image.png;base64,/);
      // Its download is the draft's.
      expect(
        screen.getByRole("link", { name: "Télécharger" }).element().getAttribute("href"),
      ).toMatch(/^data:image.(png|webp);base64,/);
      await expect
        .element(screen.getByRole("treeitem", { name: "logo.png, modifié" }))
        .toBeVisible();

      await screen.getByRole("button", { name: "Revenir à celle de la branche" }).click();
      await expect.poll(() => discards).toEqual(["logo.png"]);
      await expect.element(screen.getByText("3 × 2 · 2 ko")).toBeVisible();
      expect(preview.element().getAttribute("src")).toContain("/repository/raw?");
      await expect
        .element(screen.getByText(/^Remplacée dans un brouillon/))
        .not.toBeInTheDocument();
    });

    it("takes only an image of its type, of 2 MB at most, and saves nothing else", async () => {
      resetDrafts();
      await serveRaw();
      const screen = await renderApp(`${editor}?path=logo.png`);
      await expect.element(screen.getByRole("button", { name: "Remplacer" })).toBeVisible();

      await userEvent.upload(chooser(), new File(["jpeg"], "photo.jpg", { type: "image/jpeg" }));
      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent("Choisissez une image PNG : le fichier garde son nom, logo.png.");
      const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "grand.png", {
        type: "image/png",
      });
      await userEvent.upload(chooser(), big);
      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent(
          `Cette image fait ${sizeOf(big.size).replace(/\s/g, " ")} : un brouillon en tient 2 Mo au plus.`,
        );
      expect(saves).toEqual([]);
      await expect.element(screen.getByText("3 × 2 · 2 ko")).toBeVisible();
    });

    it("its draft the branch went past is kept over the branch's, or given up for it", async () => {
      resetDrafts();
      await serveRaw();
      const mine = await base64Of(await pngFile(5, 4));
      serverDrafts.set("logo.png", { content: mine, encoding: "base64", stale: true });
      const screen = await renderApp(`${editor}?path=logo.png`);
      const told = screen.getByText("La branche a changé cette image depuis votre brouillon.");
      await expect.element(told).toBeVisible();
      await expect.element(screen.getByText(/^5 × 4 · /)).toBeVisible();
      await screen.getByRole("button", { name: "Garder la vôtre" }).click();
      await expect.poll(() => merges).toEqual(["logo.png"]);
      await expect.element(told).not.toBeInTheDocument();
      await expect
        .element(screen.getByText("Remplacée dans un brouillon : le prochain commit l'enregistre."))
        .toBeVisible();

      serverDrafts.set("logo.png", { content: mine, encoding: "base64", stale: true });
      const again = await renderApp(`${editor}?path=logo.png`);
      await again.getByRole("button", { name: "Prendre celle de la branche" }).click();
      await expect.poll(() => discards).toEqual(["logo.png"]);
      await expect.element(again.getByText("3 × 2 · 2 ko")).toBeVisible();
    });

    it("only a draft adds (moved here) is drawn from its draft, and downloads it", async () => {
      resetDrafts();
      await serveRaw();
      const chosen = await pngFile(5, 4);
      serverDrafts.set("public/logo.webp", {
        content: await base64Of(chosen),
        encoding: "base64",
        kind: "added",
      });
      const screen = await renderApp(`${editor}?path=public/logo.webp`);
      await expect.element(screen.getByRole("img", { name: "Aperçu de logo.webp" })).toBeVisible();
      await expect.element(screen.getByText(`5 × 4 · ${sizeOf(chosen.size)}`)).toBeVisible();
      await expect.element(screen.getByTitle("Format du fichier")).toHaveTextContent("WEBP");
      expect(
        screen.getByRole("link", { name: "Télécharger" }).element().getAttribute("href"),
      ).toMatch(/^data:image.(png|webp);base64,/);
      // Nothing of the branch: no way back to it, and its bytes are never asked for.
      await expect.element(screen.getByText(/^Remplacée/)).not.toBeInTheDocument();
      expect(raws).toEqual([]);

      // In Changements: binary, its size, no lines.
      await screen.getByRole("button", { name: "Changements · 1" }).click();
      await expect
        .element(
          screen
            .getByRole("dialog")
            .getByText(
              `Fichier binaire (${sizeOf(chosen.size)}) : ses changements ne se montrent pas ici.`,
            ),
        )
        .toBeVisible();
    });
  });

  it("says a file is not on the branch", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/missing.ts`);
    await expect
      .element(screen.getByText("Ce fichier n'existe pas sur la branche main, ou plus."))
      .toBeVisible();
  });

  it("reads another branch", async () => {
    asked.length = 0;
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    // In the menu of the branch (F-branches), its folder closed at first.
    await screen.getByRole("button", { name: "Branche : main" }).click();
    await screen.getByRole("option", { name: "Dossier feature/, 1 branche" }).click();
    await screen.getByRole("option", { name: "feature/notify" }).click();

    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche feature/notify" }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({ branch: "feature/notify" });
    await expect.poll(() => asked).toContain("feature/notify:");
  });

  it("says a branch that is gone, and the way back", async () => {
    const screen = await renderApp(`${editor}?branch=old`);
    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable" }))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Ouvrir main" })).toBeVisible();
  });

  it("sends a project without a repository to its settings", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ createdAt: null, remote: null, fetchedAt: null, workspace: null }),
      ),
    );
    const screen = await renderApp(editor);
    await expect
      .element(screen.getByRole("link", { name: "Créer le dépôt" }))
      .toHaveAttribute("href", "/projects/boutique/settings?tab=repository");
  });

  it("says the executor does not answer", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ ...repository, workspace: null }),
      ),
    );
    const screen = await renderApp(editor);
    await expect
      .element(
        screen.getByText(
          "Le serveur d'exécution ne répond pas : les fichiers ne se lisent pas pour l'instant.",
        ),
      )
      .toBeVisible();
  });

  it("asks for a wider screen", async () => {
    await browser.viewport(900, 800);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(editor);
    await expect.element(screen.getByText(/À faire sur un écran plus large/)).toBeVisible();
    await expect.element(screen.getByRole("tree")).not.toBeInTheDocument();
  });
});

describe("the width of the explorer", () => {
  it("follows its edge, with the arrows or the pointer, within its bounds, and keeps it (F-deplacer)", async () => {
    resetDrafts();
    await browser.viewport(1440, 900);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(editor);
    const explorer = screen.getByRole("navigation", { name: "Explorateur" });
    await expect.element(explorer).toBeVisible();
    const width = () => explorer.element().getBoundingClientRect().width;
    const own = width();
    const edge = screen.getByRole("separator", { name: "Largeur de l'explorateur" });
    await expect
      .element(edge)
      .toHaveAttribute(
        "title",
        "Glisser pour changer la largeur, double-clic pour la largeur d'origine",
      );

    // Its right edge: to the right widens it.
    edge.element().focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    // Within a pixel: the width it starts from is rounded.
    await expect.poll(() => Math.abs(width() - own - 32)).toBeLessThanOrEqual(1);
    await userEvent.keyboard("{ArrowLeft}".repeat(40));
    await expect.poll(() => Math.round(width())).toBe(224);
    await expect.element(edge).toHaveAttribute("aria-valuemin", "224");

    // Dragged with the pointer, to the right: as wide as the pointer went.
    const point = (type: string, clientX: number) =>
      edge
        .element()
        .dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }));
    const x = edge.element().getBoundingClientRect().x;
    point("pointerdown", x);
    point("pointermove", x + 100);
    point("pointerup", x + 100);
    await expect.poll(() => Math.round(width())).toBe(324);
    await screen.unmount();

    // As a reload reads it.
    const again = await renderApp(editor, { keepPreferences: true });
    const explorerAgain = again.getByRole("navigation", { name: "Explorateur" });
    await expect.element(explorerAgain).toBeVisible();
    expect(Math.round(explorerAgain.element().getBoundingClientRect().width)).toBe(324);
    // A double click gives it its own width back.
    await again.getByRole("separator", { name: "Largeur de l'explorateur" }).dblClick();
    await expect
      .poll(() => Math.abs(explorerAgain.element().getBoundingClientRect().width - own))
      .toBeLessThanOrEqual(1);
  });
});

describe("the drafts of the editor", () => {
  it("saves what is typed as a draft of the branch, marks the file, and gives it up", async () => {
    resetDrafts();
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("// essai");
    // Closing the browser tab while the save waits asks first; once it is saved, no longer.
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await expect.poll(leaving, { timeout: 300 }).toBe(true);

    await expect.poll(() => saves.length).toBeGreaterThan(0);
    await expect.poll(leaving).toBe(false);
    expect(saves.at(-1)).toMatchObject({
      branch: "main",
      path: "apps/api/app.module.ts",
      base: HEAD,
      baseSha: SHA,
    });
    expect((saves.at(-1) as { content: string }).content).toContain("// essai");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "app.module.ts, modifié" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Changements · 1" })).toBeEnabled();

    await giveUpDraft(screen);
    await expect.poll(() => discards).toEqual(["apps/api/app.module.ts"]);
    await expect.poll(editorText).not.toContain("// essai");
    await expect.element(screen.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();
    // The text given up starts the history afresh: Ctrl Z, once, brings back nothing, nor saves it.
    const before = saves.length;
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(editorText()).not.toContain("// essai");
    expect(saves.length).toBe(before);
  });

  // Two tabs on one file: the second wrote over the first, which never knew (test of 2026-12-13).
  it("says a draft saved elsewhere since, refuses to write over it, and keeps either text when asked", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    // Typed over no draft: it said so.
    expect(saves.at(-1)).toMatchObject({ path, previous: null });

    // Another tab saves the draft: the next text typed here is refused, and nothing is lost.
    const theirs = `${MODULE}// ailleurs\n`;
    serverDrafts.set(path, { content: theirs, updatedAt: "2026-11-15T10:05:00.000Z" });
    await userEvent.keyboard(" encore");
    const told = screen.getByText(
      /^Brouillon non enregistré : ce fichier a été enregistré ailleurs/,
    );
    await expect.element(told).toBeVisible();
    expect(serverDrafts.get(path)?.content).toBe(theirs);
    expect(editorText()).toContain("// ici encore");

    // « Garder mon texte » says what theirs loses, and writes over it once that is asked again.
    await screen.getByRole("button", { name: "Garder mon texte…" }).click();
    const asked = screen.getByRole("alertdialog", { name: "Remplacer l'autre brouillon ?" });
    await expect
      .element(asked.getByRole("list", { name: "Lignes de l'autre brouillon" }))
      .toMatchTextContent(/\+ \/\/ ailleurs/);
    expect(serverDrafts.get(path)?.content).toBe(theirs);
    await asked.getByRole("button", { name: "Remplacer ce brouillon" }).click();
    await expect.poll(() => serverDrafts.get(path)?.content).toContain("// ici encore");
    expect(saves.at(-1)).not.toHaveProperty("previous");
    await expect.element(told).not.toBeInTheDocument();

    // Saved elsewhere again, said as the list tells it, before anything is typed here.
    serverDrafts.set(path, { content: theirs, updatedAt: "2026-11-15T10:10:00.000Z" });
    await screen.queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch: "main" }),
    });
    await expect.element(screen.getByText(/^Ce fichier a été enregistré ailleurs/)).toBeVisible();
    // « Reprendre l'autre brouillon » shows theirs, and drops what was typed here.
    const before = saves.length;
    await screen.getByRole("button", { name: "Reprendre l'autre brouillon" }).click();
    await expect.poll(editorText).toContain("// ailleurs");
    expect(editorText()).not.toContain("// ici");
    await expect
      .element(screen.getByText(/ce fichier a été enregistré ailleurs/i))
      .not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(saves.length).toBe(before);
    // What is typed next goes over theirs, said so.
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// repris");
    await expect.poll(() => serverDrafts.get(path)?.content).toContain("// repris");
    expect(saves.at(-1)).toMatchObject({ previous: "2026-11-15T10:10:00.000Z" });
  });

  it("merges a save over a draft saved elsewhere since, and shows the merged text (ADR 0034)", async () => {
    resetDrafts();
    mergedOver.length = 0;
    mergeStaleSaves = true;
    onTestFinished(() => {
      mergeStaleSaves = false;
    });
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    // Another person saves the draft; the next text typed here is merged with it, not refused.
    const theirs = `${MODULE}// ailleurs\n`;
    serverDrafts.set(path, { content: theirs, updatedAt: "2026-11-15T10:05:00.000Z" });
    await userEvent.keyboard(" encore");
    await expect
      .element(screen.getByText(/^Enregistré, fusionné avec ce qu'une autre personne/))
      .toBeVisible();
    // The page said the text it was typed over: the draft it saved before.
    expect(mergedOver).toHaveLength(1);
    expect(mergedOver[0]).toContain("// ici");
    await expect.poll(editorText).toContain("// ailleurs");
    expect(editorText()).toContain("// ici encore");
  });

  // « Garder ce texte » was the only way to keep one's lines, and dropped theirs (G3).
  it.each([
    ["written over this one, merged from this one", `${MODULE}// ici\n// ailleurs\n`, "// ici"],
    ["written without this one, merged from the committed file", `// ailleurs\n${MODULE}`, ""],
  ])("puts the two drafts together when asked: theirs %s", async (_, theirs, added) => {
    resetDrafts();
    mergedOver.length = 0;
    mergeStaleSaves = true;
    onTestFinished(() => {
      mergeStaleSaves = false;
    });
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    serverDrafts.set(path, { content: theirs, updatedAt: "2026-11-15T10:05:00.000Z" });
    await screen.queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch: "main" }),
    });
    await screen.getByRole("button", { name: "Fusionner les deux" }).click();
    await expect.poll(() => mergedOver).toEqual([`${MODULE}${added}`]);
    await expect.poll(editorText).toContain("// ailleurs");
    await expect
      .element(screen.getByText(/ce fichier a été enregistré ailleurs/i))
      .not.toBeInTheDocument();
  });

  it("names who saved the draft elsewhere, in the notice and in what it asks", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    serverDrafts.set(path, {
      content: `${MODULE}// ailleurs\n`,
      updatedAt: "2026-11-15T10:05:00.000Z",
      savedByName: "Camille",
    });
    await screen.queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch: "main" }),
    });
    await expect.element(screen.getByText(/^Camille a enregistré ce fichier/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Reprendre son brouillon" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Garder mon texte…" }).click();
    await expect
      .element(screen.getByRole("alertdialog", { name: "Remplacer le brouillon de Camille ?" }))
      .toBeVisible();
  });

  it("says a draft saved from another tab of the same account is the reader's own", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    serverDrafts.set(path, {
      content: `${MODULE}// ailleurs\n`,
      updatedAt: "2026-11-15T10:05:00.000Z",
      savedByName: "Camille",
      savedByMe: true,
    });
    await screen.queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch: "main" }),
    });
    await expect
      .element(screen.getByText(/^Vous avez enregistré ce fichier dans un autre onglet/))
      .toBeVisible();
  });

  it("replaces nothing while the other draft is not read, and reads it again when asked", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    let answers = false;
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        answers ? undefined : new HttpResponse(null, { status: 500 }),
      ),
    );
    serverDrafts.set(path, {
      content: `${MODULE}// ailleurs\n`,
      updatedAt: "2026-11-15T10:05:00.000Z",
    });
    await screen.queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch: "main" }),
    });
    await screen.getByRole("button", { name: "Garder mon texte…" }).click();
    const asked = screen.getByRole("alertdialog", { name: "Remplacer l'autre brouillon ?" });
    await expect.element(asked.getByRole("alert")).toMatchTextContent(/n'a pas pu être lu/);
    await expect
      .element(asked.getByRole("button", { name: "Remplacer ce brouillon" }))
      .toBeDisabled();

    answers = true;
    await asked.getByRole("button", { name: "Réessayer" }).click();
    // Theirs added one line to the committed file: what was typed here is no loss of theirs.
    await expect.element(asked.getByText(/^1 ligne ajoutée, 0 ligne supprimée/)).toBeVisible();
    await expect
      .element(asked.getByRole("button", { name: "Remplacer ce brouillon" }))
      .toBeEnabled();
  });

  it("says a file is being edited elsewhere before anything is typed here, not one this tab or long ago saved (ADR 0019)", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const editing = /^Ce fichier est modifié ailleurs en ce moment/;
    const lately = new Date(Date.now() - 60_000).toISOString();
    serverDrafts.set(path, {
      content: `${MODULE}// ailleurs\n`,
      updatedAt: lately,
      savedBy: "tab-b",
    });
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("// ailleurs");
    await expect.element(screen.getByText(editing)).toBeVisible();

    // Typed here: saved as this tab's, and the notice goes with it.
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// ici");
    await expect.poll(() => saves.at(-1)).toMatchObject({ path, savedBy: TAB_ID });
    await expect.element(screen.getByText(editing)).not.toBeInTheDocument();
    await screen.unmount();

    // This tab's own save, read again after a reload: nothing to say.
    serverDrafts.set(path, { content: `${MODULE}// mien\n`, updatedAt: lately, savedBy: TAB_ID });
    const mine = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("// mien");
    await expect.element(mine.getByText(editing)).not.toBeInTheDocument();
    await mine.unmount();

    // Another tab's, ten minutes ago: done, or gone.
    serverDrafts.set(path, {
      content: `${MODULE}// ancien\n`,
      updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      savedBy: "tab-b",
    });
    const old = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("// ancien");
    await expect.element(old.getByText(editing)).not.toBeInTheDocument();
  });

  it("asks once before it gives the draft up, and keeps it when told", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    serverDrafts.set(path, { content: `${MODULE}// mien\n` });
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("// mien");
    await screen.getByRole("button", { name: "Abandonner le brouillon" }).click();
    const dialog = screen.getByRole("alertdialog", {
      name: "Abandonner le brouillon de app.module.ts ?",
    });
    await expect.element(dialog).toBeVisible();
    // The safe answer takes the focus: Entrée keeps the draft.
    await expect.element(dialog.getByRole("button", { name: "Garder le brouillon" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(discards).toEqual([]);
    expect(editorText()).toContain("// mien");

    await giveUpDraft(screen);
    await expect.poll(() => discards).toEqual([path]);
    await expect.poll(editorText).not.toContain("// mien");
  });

  it("brings back nothing of a file read again with Ctrl Z: its history starts at the new text", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("AppModule");
    files[path] = `${MODULE}// changé sur la branche\n`;
    onTestFinished(() => {
      files[path] = MODULE;
    });
    await screen.getByRole("button", { name: "Relire" }).click();
    await expect.poll(editorText).toContain("// changé sur la branche");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}z{/Control}");
    // Past the pause before a save.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(editorText()).toContain("// changé sur la branche");
    expect(saves).toEqual([]);
  });

  it("keeps the caret on its line when a text set from outside changes another one", async () => {
    resetDrafts();
    const path = "apps/api/app.module.ts";
    serverDrafts.set(path, { content: MODULE.replace("@nestjs/common", "@nestjs/core") });
    const screen = await renderApp(`${editor}?path=${path}`);
    await expect.poll(editorText).toContain("@nestjs/core");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    // On the line of the class: the draft differs on the first.
    await userEvent.keyboard("{Control>}{End}{/Control}{ArrowUp}");
    await expect.element(screen.getByText("Ln 4, Col 1")).toBeVisible();
    await giveUpDraft(screen);
    await expect.poll(editorText).toContain("@nestjs/common");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect.element(screen.getByText("Ln 4, Col 1")).toBeVisible();
  });

  it("opens a file written with CRLF without saving it as a draft", async () => {
    resetDrafts();
    files["notes.txt"] = "première\r\nseconde\r\n";
    onTestFinished(() => {
      delete files["notes.txt"];
    });
    const screen = await renderApp(`${editor}?path=notes.txt`);
    await expect.poll(editorText).toContain("seconde");
    await expect.element(screen.getByText("UTF-8 · CRLF")).toBeVisible();
    // Past the pause before a save.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(saves).toEqual([]);
  });

  it("keeps the CRLF of a file in what it saves, not only in what it shows", async () => {
    resetDrafts();
    files["notes.txt"] = "première\r\nseconde\r\n";
    onTestFinished(() => {
      delete files["notes.txt"];
    });
    const screen = await renderApp(`${editor}?path=notes.txt`);
    await expect.poll(editorText).toContain("seconde");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}troisième");

    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    expect((saves.at(-1) as { content: string }).content).toBe("première\r\nseconde\r\ntroisième");
  });

  it("reads the file again once what is typed is the file as read: given up, or committed", async () => {
    const path = "apps/api/app.module.ts";
    for (const way of ["given up", "committed"]) {
      resetDrafts();
      // The file on the branch: ours once committed, then a teammate's.
      let read = { content: MODULE, sha: SHA, commit: HEAD };
      worker.use(
        http.get("*/projects/:projectId/repository/file", ({ request }) =>
          new URL(request.url).searchParams.get("path") === path
            ? HttpResponse.json({
                branch: "main",
                path,
                ...read,
                size: read.content.length,
                encoding: "utf-8",
              })
            : undefined,
        ),
        http.post("*/projects/:projectId/repository/commits", () => {
          read = {
            content: serverDrafts.get(path)!.content!,
            sha: "c".repeat(40),
            commit: "d".repeat(40),
          };
          serverDrafts.delete(path);
          return HttpResponse.json(
            { branch: "main", commit: read.commit, parent: HEAD, pushed: true, committed: [path] },
            { status: 201 },
          );
        }),
      );
      const screen = await renderApp(`${editor}?path=${path}`);
      await expect.poll(editorText).toContain("AppModule");
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("// essai");
      await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
      if (way === "given up") {
        await userEvent.keyboard("{Backspace}".repeat(8));
        await expect.poll(() => discards).toEqual([path]);
      } else {
        await screen.getByRole("button", { name: "Changements · 1" }).click();
        const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
        await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("chore: essai");
        await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();
        await expect.element(dialog).not.toBeInTheDocument();
      }
      await expect.element(screen.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();

      // A teammate commits to the file: read again, it is in the code, and what is typed then is
      // saved on it, not on the file of before.
      read = {
        content: `// collègue\n${read.content}`,
        sha: "e".repeat(40),
        commit: "f".repeat(40),
      };
      await screen.getByRole("button", { name: "Relire" }).click();
      await expect.poll(editorText, { message: way }).toContain("// collègue");
      const before = saves.length;
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("z");
      await expect.poll(() => saves.length, { message: way }).toBeGreaterThan(before);
      expect(saves.at(-1), way).toMatchObject({ base: "f".repeat(40), baseSha: "e".repeat(40) });
      expect((saves.at(-1) as { content: string }).content, way).toContain("// collègue");
      await screen.unmount();
    }
  });

  it("gives the draft up after the save on its way, when the text is back to the file", async () => {
    resetDrafts();
    holdSaves = true;
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("x");
    await expect.poll(() => heldSaves.length).toBe(1);

    await userEvent.keyboard("{Backspace}");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(discards).toEqual([]);
    heldSaves.shift()!();

    // The discard waits for the save, then goes, though the list never had the draft.
    await expect
      .poll(() => writes)
      .toEqual(["PUT apps/api/app.module.ts", "DELETE apps/api/app.module.ts"]);
    expect(serverDrafts.size).toBe(0);
    await expect.element(screen.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();
  });

  it("says it saves until the last text is saved", async () => {
    resetDrafts();
    holdSaves = true;
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("a");
    await expect.poll(() => heldSaves.length).toBe(1);
    await expect.element(screen.getByText("Enregistrement…")).toBeVisible();
    await userEvent.keyboard("b");
    await new Promise((resolve) => setTimeout(resolve, 900));

    // The first save is done, the second on its way: it still saves.
    heldSaves.shift()!();
    await expect
      .element(screen.getByRole("treeitem", { name: "app.module.ts, modifié" }))
      .toBeVisible();
    await expect.element(screen.getByText("Enregistrement…")).toBeVisible();
    await expect.element(screen.getByText("Brouillon enregistré")).not.toBeInTheDocument();

    await expect.poll(() => heldSaves.length).toBe(1);
    heldSaves.shift()!();
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    expect(saves).toHaveLength(2);
    expect((saves.at(-1) as { content: string }).content).toMatch(/^ab/);
  });

  it("says a save the tool did not answer, keeps what was typed, and tries it again by itself (F-editeur-etats)", async () => {
    resetDrafts();
    let down = 1;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () =>
        down-- > 0
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Down" },
              { status: 503 },
            )
          : undefined,
      ),
    );
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("// essai");

    const state = screen.getByText("Non enregistré", { exact: true });
    await expect.element(state).toBeVisible();
    await expect
      .element(state)
      .toHaveAttribute(
        "title",
        "Le brouillon est gardé dans cette page : il s'enregistre dès que l'outil répond",
      );
    const countdown = screen.getByText(/^· nouvel essai dans [12] s$/);
    await expect.element(countdown).toBeVisible();
    // Said once in the live region; the countdown beside it is not read out each second.
    expect(state.element().closest('[role="status"]')).not.toBeNull();
    expect(countdown.element().closest('[role="status"]')).toBeNull();
    await expect
      .element(
        screen.getByText(
          "Brouillon non enregistré : Le serveur d'exécution ne répond pas : réessayez dans un instant.",
        ),
      )
      .toBeVisible();
    expect(editorText()).toContain("// essai");
    // What is typed is only in the page: closing the tab asks first.
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(true);

    // 2 s later, tried again: it lands.
    await expect.element(screen.getByText("Brouillon enregistré"), { timeout: 5000 }).toBeVisible();
    expect(saves).toHaveLength(1);
    expect((saves[0] as { content: string }).content).toContain("// essai");
    expect(state.query()).toBeNull();
    expect(screen.getByRole("button", { name: "Réessayer" }).query()).toBeNull();
    expect(screen.getByText(/Brouillon non enregistré/).query()).toBeNull();
    await expect.poll(leaving).toBe(false);
  });

  it("shows what waits to be tried again in a file opened again, and keeps it with what is typed next", async () => {
    resetDrafts();
    let down = true;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () =>
        down
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Down" },
              { status: 503 },
            )
          : undefined,
      ),
    );
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("// premier");
    await expect.element(screen.getByText(/^· nouvel essai dans [12] s$/)).toBeVisible();

    // Another file, then back, while the save waits to be tried again.
    const tree = screen.getByRole("tree");
    await tree.getByRole("treeitem", { name: "package.json" }).click();
    await expect.poll(editorText).not.toContain("AppModule");
    // Leaving the file while its save waits: closing the tab still asks first.
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(true);
    await tree.getByRole("treeitem", { name: /^app\.module\.ts/ }).click();
    await expect.poll(editorText).toContain("// premier");

    down = false;
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{End} // second");
    // The first text may be tried again, and saved, while the second is typed.
    const saved = () => (saves.at(-1) as { content: string } | undefined)?.content ?? "";
    await expect.poll(saved, { timeout: 5000 }).toContain("// second");
    expect(saved()).toContain("// premier");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
  });

  it("tries a save again at once with « Réessayer » or Ctrl S, each try that fails waiting longer", async () => {
    resetDrafts();
    let tries = 0;
    let down = 2;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () => {
        tries += 1;
        return down-- > 0
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Down" },
              { status: 503 },
            )
          : undefined;
      }),
    );
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("x");
    await expect.element(screen.getByText(/^· nouvel essai dans [12] s$/)).toBeVisible();

    const retry = screen.getByRole("button", { name: "Réessayer" });
    await expect.element(retry).toHaveAttribute("title", "Enregistrer le brouillon maintenant");
    await retry.click();
    await expect.element(screen.getByText(/^· nouvel essai dans [45] s$/)).toBeVisible();
    expect(tries).toBe(2);

    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}s{/Control}");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    expect(tries).toBe(3);
    expect((saves.at(-1) as { content: string }).content).toMatch(/^x/);
  });

  it("says a save the server refused, and does not try it again", async () => {
    resetDrafts();
    let tries = 0;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () => {
        tries += 1;
        return HttpResponse.json(
          { statusCode: 409, problem: "branch_moved", message: "Moved" },
          { status: 409 },
        );
      }),
    );
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("x");
    await expect
      .element(
        screen.getByText(
          "Brouillon non enregistré : La branche a changé entre-temps : rechargez la page.",
        ),
      )
      .toBeVisible();
    expect(screen.getByText("Non enregistré", { exact: true }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Réessayer" }).query()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(tries).toBe(1);
  });

  it("keeps the editor and its history when the text goes back to the file", async () => {
    resetDrafts();
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    content.focus();
    await userEvent.keyboard("// essai");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "app.module.ts, modifié" }))
      .toBeVisible();

    // What the page shows meanwhile: never the file read again.
    let reread = false;
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes("Lecture du fichier…")) reread = true;
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    onTestFinished(() => watch.disconnect());
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(editorText).not.toContain("// essai");
    await expect.poll(() => discards).toEqual(["apps/api/app.module.ts"]);
    await expect.element(screen.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();
    expect(reread).toBe(false);
    expect(content.isConnected).toBe(true);

    await userEvent.keyboard("{Control>}y{/Control}");
    await expect.poll(editorText).toContain("// essai");
  });

  it("opens no file while the drafts of the branch cannot be read", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Unavailable" },
          { status: 503 },
        ),
      ),
    );
    const screen = await renderApp(`${editor}?path=package.json`);
    const pane = screen.getByRole("region", { name: "Éditeur" });
    await expect.element(pane.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await expect
      .element(pane.getByText(/^Les brouillons de la branche n'ont pas pu se lire/))
      .toBeVisible();
    expect(document.querySelector(".cm-content")).toBeNull();
  });

  it("tells in the explorer that the drafts cannot be read under an empty path", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Unavailable" },
          { status: 503 },
        ),
      ),
    );
    const screen = await renderApp(`${editor}?path=`);
    const explorer = screen.getByRole("navigation", { name: "Explorateur" });
    await expect
      .element(explorer.getByText(/^Les brouillons de la branche n'ont pas pu se lire/))
      .toBeVisible();
  });

  it("opens a file once its drafts are read, not over a draft it does not know yet", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    let release = () => {};
    const listed = new Promise<void>((resolve) => {
      release = resolve;
    });
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", async () => {
        await listed;
        return draftsList();
      }),
    );
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect.element(screen.getByText("Lecture des brouillons…")).toBeVisible();
    // Time for the file to be read: the editor does not open on it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(document.querySelector(".cm-content")).toBeNull();

    release();
    await expect.poll(editorText).toContain('"name": "brouillon"');
    expect(saves).toEqual([]);
  });

  it("opens the draft of a file the branch deleted, to merge it", async () => {
    resetDrafts();
    serverDrafts.set("apps/api/missing.ts", { content: "export const kept = 1;\n", stale: true });
    mergeAnswer = { conflicts: 0, deleted: true, content: "export const kept = 1;\n" };
    const screen = await renderApp(`${editor}?path=apps/api/missing.ts`);
    await expect.poll(editorText).toContain("export const kept = 1;");
    await screen.getByRole("button", { name: "Fusionner" }).click();

    await expect
      .element(
        screen.getByText(
          "Le fichier avait été supprimé sur la branche : votre brouillon le recrée.",
        ),
      )
      .toBeVisible();
    expect(merges).toEqual(["apps/api/missing.ts"]);
  });

  it("says the draft could not be read rather than open the file over it", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Unavailable" },
          { status: 503 },
        ),
      ),
    );
    const screen = await renderApp(`${editor}?path=package.json`);
    const pane = screen.getByRole("region", { name: "Éditeur" });
    await expect.element(pane.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await expect.element(pane.getByText(/^Le brouillon n'a pas pu se lire/)).toBeVisible();
    expect(document.querySelector(".cm-content")).toBeNull();
  });

  it("shows the file as read once its draft is given up in Changements", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect.poll(editorText).toContain('"name": "brouillon"');
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("x");
    await expect.element(screen.getByText("Brouillon enregistré")).toBeVisible();

    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    // No TypeScript has looked (a JSON file): the row never says there is no error.
    await expect
      .element(dialog.getByText("Aucun fichier TypeScript dans ce commit."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Abandonner ce changement" }).click();
    // Asked once, as beside the tabs: nothing brings the change back.
    expect(discards).toEqual([]);
    await screen
      .getByRole("alertdialog", { name: "Abandonner le brouillon de package.json ?" })
      .getByRole("button", { name: "Abandonner le brouillon" })
      .click();
    await expect.poll(() => discards).toEqual(["package.json"]);
    // The last change given up, nothing is left to show: the dialog closes by itself.
    await expect.element(dialog).not.toBeInTheDocument();

    await expect.poll(editorText).toContain('"name": "boutique"');
    expect(editorText()).not.toContain("brouillon");
    await expect.element(screen.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(serverDrafts.size).toBe(0);
  });

  it("says nothing more of a merge that failed once its draft is given up in Changements", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n', stale: true });
    worker.use(
      http.post(
        "*/projects/:projectId/repository/drafts/merge",
        () =>
          HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "Down" },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect.poll(editorText).toContain('"name": "brouillon"');
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.element(screen.getByText(/^Fusion impossible/)).toBeVisible();

    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await dialog.getByRole("button", { name: "Abandonner ce changement" }).click();
    await screen
      .getByRole("alertdialog", { name: "Abandonner le brouillon de package.json ?" })
      .getByRole("button", { name: "Abandonner le brouillon" })
      .click();
    await expect.poll(() => discards).toEqual(["package.json"]);
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(editorText).toContain('"name": "boutique"');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(screen.getByText(/Fusion impossible/).query()).toBeNull();
  });

  it("says in Changements a file the branch deleted, and a binary file", async () => {
    resetDrafts();
    serverDrafts.set("apps/api/missing.ts", { content: "export const kept = 1;\n", stale: true });
    serverDrafts.set("logo.png", { content: null });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(dialog.getByText(/^Ce fichier n'est plus sur la branche main/))
      .toBeVisible();
    // The files of the root are folded: nothing in them needs a look.
    await dialog.getByRole("button", { name: "racine du dépôt, 1 fichier" }).click();
    await dialog.getByRole("button", { name: /logo\.png/ }).click();
    await expect
      .element(dialog.getByText("Fichier binaire (2 ko) : ses changements ne se montrent pas ici."))
      .toBeVisible();
  });

  it("folds the folders of Changements by a chevron alone, with no scrollbar on a short list (#1893)", async () => {
    resetDrafts();
    serverDrafts.set("apps/api/a.ts", { content: "export const a = 1;\n" });
    serverDrafts.set("logo.png", { content: null });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    const folder = dialog.getByRole("button", {
      name: "racine du dépôt, 1 fichier",
    });
    await expect.element(folder).toBeVisible();
    // The chevron says it: no word beside it, the row is still the button.
    expect(folder.element().textContent).not.toMatch(/replier|déplier/i);
    // The touch area of a row (24 px) must not push the list past its own height.
    const list = dialog.getByRole("list", { name: "Fichiers" }).first().element();
    expect(list.scrollHeight).toBeLessThanOrEqual(list.clientHeight);
  });

  it("moves from one change to the next in Changements, and opens the file with an icon", async () => {
    resetDrafts();
    serverDrafts.set("apps/api/a.ts", { content: "export const a = 1;\n" });
    serverDrafts.set("logo.png", { content: null });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    const bar = dialog.getByRole("region", { name: "Différences" });

    await expect.element(bar.getByText("1 sur 2")).toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Changement précédent" })).toBeDisabled();
    await bar.getByRole("button", { name: "Changement suivant" }).click();
    await expect.element(bar.getByText("2 sur 2")).toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Changement suivant" })).toBeDisabled();
    await expect
      .element(dialog.getByText("Fichier binaire (2 ko) : ses changements ne se montrent pas ici."))
      .toBeVisible();
    await bar.getByRole("button", { name: "Ouvrir dans l'éditeur" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });

  // The window grew and shrank with the file shown (24 Dec): it keeps one height, and the list and
  // the difference scroll in it.
  it("keeps the height of Changements whichever file is shown", async () => {
    resetDrafts();
    serverDrafts.set("a-short.ts", { kind: "added", content: "export const a = 1;\n" });
    serverDrafts.set("b-long.ts", {
      kind: "added",
      content: Array.from({ length: 120 }, (_, line) => `export const b${line} = ${line};`).join(
        "\n",
      ),
    });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    const bar = dialog.getByRole("region", { name: "Différences" });
    await expect.element(bar.getByText("1 sur 2")).toBeVisible();
    await expect.poll(() => dialog.element().textContent).toContain("export const a = 1;");
    const height = () => dialog.element().getBoundingClientRect().height;
    const short = height();
    await bar.getByRole("button", { name: "Changement suivant" }).click();
    await expect.element(bar.getByText("2 sur 2")).toBeVisible();
    await expect.poll(() => dialog.element().textContent).toContain("export const b119 = 119;");
    expect(height()).toBe(short);
    await bar.getByRole("button", { name: "Changement précédent" }).click();
    await expect.element(bar.getByText("1 sur 2")).toBeVisible();
    await expect.poll(() => dialog.element().textContent).toContain("export const a = 1;");
    expect(height()).toBe(short);
  });

  // Three new tables, one left out: the checks and the migration of the commit failed, and nothing
  // had said it (test of 2026-12-15, K8).
  it("says in Changements the file left out that the others need, and adds it (K8)", async () => {
    resetDrafts();
    const tables = "packages/db/src/tables";
    serverDrafts.set(`${tables}/chantiers.table.ts`, {
      kind: "added",
      content: "export const chantiers = 1;\n",
    });
    serverDrafts.set(`${tables}/reservations.table.ts`, {
      kind: "added",
      content: 'import { chantiers } from "./chantiers.table";\nexport const rows = chantiers;\n',
    });
    serverDrafts.set("packages/db/src/schema.ts", {
      kind: "added",
      content: 'export * from "./tables/chantiers.table";\nexport * from "./tables/other.table";\n',
    });
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 4" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(dialog.getByRole("button", { name: "Valider 4 fichiers", exact: true }))
      .toBeVisible();

    // The root, folded, and the folder of the tables, shown open, then the root opened.
    await dialog.getByRole("button", { name: "racine du dépôt, 1 fichier" }).click();
    // A file nothing imports is left out without a word.
    await dialog.getByRole("checkbox", { name: "Valider package.json" }).click();
    await expect
      .element(dialog.getByRole("button", { name: "Valider 3 fichiers", exact: true }))
      .toBeVisible();
    const missing = dialog.getByRole("list", { name: "Fichiers qui manquent" });
    expect(missing.query()).toBeNull();

    const left = dialog.getByRole("checkbox", { name: `Valider ${tables}/chantiers.table.ts` });
    await left.click();
    await expect
      .element(
        missing.getByText(
          "chantiers.table.ts n'est pas coché : schema.ts et reservations.table.ts en ont besoin.",
        ),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Valider 2 fichiers quand même" }))
      .toBeEnabled();
    await missing.getByRole("button", { name: `L'ajouter : ${tables}/chantiers.table.ts` }).click();
    await expect.element(left).toBeChecked();
    await expect.element(left).toHaveFocus();
    await expect.element(missing).not.toBeInTheDocument();
  });

  it("says in Changements a file left out that still imports one deleted, and forgets the choice once committed (K8)", async () => {
    resetDrafts();
    serverDrafts.set("apps/api/app.module.ts", { content: "export class AppModule {}\n" });
    serverDrafts.set("apps/api/clock.ts", { content: null });
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path");
        return path === "apps/api/app.module.ts"
          ? HttpResponse.json({
              branch: "main",
              path,
              sha: SHA,
              commit: HEAD,
              size: 20,
              encoding: "utf-8",
              content: 'import { clock } from "./clock";\nexport class AppModule {}\n',
            })
          : undefined;
      }),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    const left = dialog.getByRole("checkbox", { name: "Valider apps/api/app.module.ts" });
    await left.click();
    await expect
      .element(
        dialog.getByText(
          "app.module.ts n'est pas coché : il importe encore clock.ts, que ce commit supprime.",
        ),
      )
      .toBeVisible();

    await dialog
      .getByRole("textbox", { name: "Ce que vous avez changé" })
      .fill("chore: sans horloge");
    await dialog.getByRole("button", { name: "Valider 1 fichier quand même" }).click();
    await expect.element(dialog).not.toBeInTheDocument();

    // The file left waits for the next commit, checked: it said « Commiter 0 fichier ».
    await screen.getByRole("button", { name: /^Changements · / }).click();
    await expect.element(left).toBeChecked();
  });

  // « No TypeScript error in the 2 files of the commit » was said while books.table.ts, which the
  // commit does not list, still pointed at the table deleted (scenario 13, R4).
  it("says before the commit a table that still points at one it deletes (R4)", async () => {
    resetDrafts();
    const AUTHORS = "packages/db/src/tables/authors.table.ts";
    const BOOKS = "packages/db/src/tables/books.table.ts";
    const IMPORT = 'import { snakeCase, text, uuid } from "drizzle-orm/pg-core";\n';
    const authors = `${IMPORT}export const authorsTable = snakeCase.table("authors", { id: uuid().primaryKey() });\n`;
    const books = `${IMPORT}export const booksTable = snakeCase.table("books", {\n  id: uuid().primaryKey(),\n  author_id: uuid().references(() => authorsTable.id),\n  title: text(),\n});\n`;
    serverDrafts.set(AUTHORS, { content: null });
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) =>
        new URL(request.url).searchParams.get("path") === AUTHORS
          ? HttpResponse.json({
              branch: "main",
              path: AUTHORS,
              sha: SHA,
              commit: HEAD,
              size: authors.length,
              encoding: "utf-8",
              content: authors,
            })
          : undefined,
      ),
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          truncated: false,
          problems: [],
          elements: readFile(BOOKS, books).elements,
        }),
      ),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(
        dialog.getByText(
          "La colonne books.author_id pointe encore vers la table authors, que ce commit supprime : aucune migration ne peut être écrite. Retirez la colonne, ou gardez authors.",
        ),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Valider 1 fichier quand même" }))
      .toBeVisible();
  });

  // The warning came once Dev had dropped the column: its values were gone (test of 2026-12-15, L5).
  describe("what a commit does to the rows already there (L5)", () => {
    const TABLE = "packages/db/src/tables/fournisseurs.table.ts";
    const column = (name: string, type = "text") => ({
      name,
      type,
      notNull: false,
      hasDefault: false,
      primaryKey: false,
    });
    const code = (columns: string, rayons = '"frais"') =>
      `import { pgEnum, snakeCase, text, uuid } from "drizzle-orm/pg-core";\n\nexport const rayonEnum = pgEnum("rayon", [${rayons}]);\n\nexport const fournisseursTable = snakeCase.table("fournisseurs", {\n  id: uuid().primaryKey(),\n${columns}});\n`;

    /** Opens « Changements » with the table changed, on the branch Dev runs unless told otherwise. */
    async function openChanges({
      before,
      after,
      renames = [],
      rows = {},
      branch = "main",
      tables = () =>
        HttpResponse.json({
          writes: true,
          tables: [
            {
              name: "fournisseurs",
              columns: [
                column("id", "uuid"),
                ...["telephone", "nom", "rayon", "prix", "ville", "vide"].map((name) =>
                  column(name),
                ),
              ],
              primaryKey: ["id"],
              foreignKeys: [],
            },
          ],
        }),
    }: {
      before: string;
      after: string | null;
      renames?: { table: string; from: string; to: string }[];
      /** How many rows of Dev each filter keeps, by its JSON; "" for no filter. */
      rows?: Record<string, number>;
      branch?: string;
      tables?: () => Response;
    }) {
      resetDrafts();
      serverDrafts.set(TABLE, { content: after, renames });
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...project,
              environments: project.environments.map((environment, index) =>
                index === 0
                  ? { ...environment, name: "Dev", slug: "dev", branch, deployedByTool: true }
                  : environment,
              ),
            },
          ],
        }),
        http.get("*/projects/:projectId/repository/file", ({ request }) =>
          new URL(request.url).searchParams.get("path") === TABLE
            ? HttpResponse.json({
                branch: "main",
                path: TABLE,
                sha: SHA,
                commit: HEAD,
                size: before.length,
                encoding: "utf-8",
                content: before,
              })
            : undefined,
        ),
        http.get("*/projects/:projectId/environments/:environmentId/tables", () => tables()),
        http.get(
          "*/projects/:projectId/environments/:environmentId/tables/fournisseurs/rows",
          ({ request }) => {
            const filter = new URL(request.url).searchParams.get("filter") ?? "";
            return HttpResponse.json({ rows: [], total: rows[filter] ?? 0 });
          },
        ),
      );
      const screen = await renderApp(editor);
      await screen.getByRole("button", { name: "Changements · 1" }).click();
      const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
      await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("feat: tables");
      return dialog;
    }

    const NOT_NULL = (name: string) => JSON.stringify([{ column: name, op: "notNull" }]);
    const inDev = "Ce que ce commit fait aux données de Dev :";
    const agree = "J'ai compris : ces données seront effacées de Dev dès ce commit.";

    it("says the values a column dropped loses in Dev, and commits once that is agreed to", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n  nom: text(),\n"),
        after: code("  nom: text(),\n"),
        rows: { [NOT_NULL("telephone")]: 1 },
      });
      const said = dialog.getByRole("list", { name: inDev });
      await expect
        .element(
          said.getByText("fournisseurs.telephone est supprimée : 1 ligne de Dev y perd sa valeur."),
        )
        .toBeVisible();

      const submit = dialog.getByRole("button", { name: "Valider 1 fichier quand même" });
      await submit.click();
      await expect
        .element(
          dialog.getByText(
            "Cochez cette case pour confirmer, ou abandonnez le changement de la table.",
          ),
        )
        .toBeVisible();
      expect(commits).toEqual([]);

      await dialog.getByRole("checkbox", { name: agree }).click();
      await submit.click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(commits).toEqual([expect.objectContaining({ paths: [TABLE] })]);
    });

    // Rounded and cut for good, where the tool said the migration might fail (test of 2026-12-16,
    // N2).
    it("says the values a new type rounds or cuts, and asks for the same agreement (N2)", async () => {
      const dialog = await openChanges({
        before: code(
          "  prix: numeric({ precision: 12, scale: 2 }),\n  ville: text(),\n  vide: text(),\n",
        ),
        after: code(
          "  prix: integer(),\n  ville: varchar({ length: 3 }),\n  vide: varchar({ length: 3 }),\n",
        ),
        rows: { [NOT_NULL("prix")]: 5, [NOT_NULL("ville")]: 1 },
      });
      const said = dialog.getByRole("list", { name: inDev });
      await expect
        .element(
          said.getByText(
            "fournisseurs.prix devient un nombre entier : 5 lignes de Dev ont une valeur, qui sera arrondie à l'unité.",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          said.getByText(
            "fournisseurs.ville est plus courte (caractères gardés : 3) : 1 ligne de Dev a une valeur, qui sera coupée si elle est plus longue.",
          ),
        )
        .toBeVisible();
      // No row of Dev has a value there.
      expect(said.getByText("fournisseurs.vide", { exact: false }).query()).toBeNull();

      const submit = dialog.getByRole("button", { name: "Valider 1 fichier quand même" });
      await submit.click();
      await expect.element(dialog.getByText("Cochez cette case", { exact: false })).toBeVisible();
      expect(commits).toEqual([]);
      await dialog
        .getByRole("checkbox", {
          name: "J'ai compris : ces valeurs seront changées pour de bon dans Dev dès ce commit.",
        })
        .click();
      await submit.click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(commits).toEqual([expect.objectContaining({ paths: [TABLE] })]);
    });

    it("says both when a column goes too, and that a text may stop the migration (N2)", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n  prix: text(),\n"),
        after: code("  prix: numeric({ precision: 12, scale: 2 }),\n"),
        rows: { [NOT_NULL("telephone")]: 1, [NOT_NULL("prix")]: 2 },
      });
      await expect
        .element(
          dialog.getByText(
            "fournisseurs.prix garde moins de chiffres après la virgule (2) : 2 lignes de Dev ont une valeur, qui sera arrondie si elle en a plus. La migration échoue si une valeur ne se convertit pas.",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          dialog.getByRole("checkbox", {
            name: "J'ai compris : ces données seront effacées ou changées pour de bon dans Dev dès ce commit.",
          }),
        )
        .toBeVisible();
    });

    it("asks nothing when no row of Dev has a value there", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n"),
        after: code(""),
      });
      await expect
        .element(
          dialog.getByText(
            "fournisseurs.telephone est supprimée : aucune ligne de Dev n'y a de valeur.",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByRole("checkbox", { name: agree })).not.toBeInTheDocument();
      await expect
        .element(dialog.getByRole("button", { name: "Valider 1 fichier", exact: true }))
        .toBeEnabled();
    });

    it("says a table dropped with its rows, and asks when Dev cannot be read", async () => {
      const dialog = await openChanges({
        before: code(""),
        after: null,
        tables: () =>
          HttpResponse.json(
            { statusCode: 424, problem: "environment_unreachable", message: "Down" },
            { status: 424 },
          ),
      });
      await expect
        .element(dialog.getByText("La table fournisseurs est supprimée, avec ses lignes."))
        .toBeVisible();
      await expect.element(dialog.getByRole("checkbox", { name: agree })).toBeVisible();
    });

    it("says the tool will ask whether it is a rename, and loses nothing yet", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n"),
        after: code("  mobile: text().notNull(),\n"),
        rows: { [NOT_NULL("telephone")]: 4, "": 4 },
      });
      await expect
        .element(
          dialog.getByText(
            "fournisseurs.telephone disparaît, et ce commit ajoute mobile : l'outil vous demandera si c'est un renommage. Sinon, ses valeurs seront effacées.",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByRole("checkbox", { name: agree })).not.toBeInTheDocument();
    });

    it("loses nothing of a column the tool renamed, and says what else changes (L4)", async () => {
      const renames = [{ table: "fournisseurs", from: "telephone", to: "mobile" }];
      const dialog = await openChanges({
        before: code("  telephone: text(),\n  ville: text(),\n"),
        after: code("  mobile: text(),\n"),
        renames,
        rows: { [NOT_NULL("telephone")]: 4, [NOT_NULL("ville")]: 2, "": 4 },
      });
      await expect.element(dialog.getByRole("checkbox", { name: agree })).toBeVisible();
      await expect.element(dialog.getByText(/^fournisseurs\.ville/)).toBeVisible();
      await expect
        .element(dialog.getByText(/^fournisseurs\.(telephone|mobile)/))
        .not.toBeInTheDocument();
    });

    it("says what the migration will fail on in Dev, and only that", async () => {
      const dialog = await openChanges({
        before: code(
          "  nom: text(),\n  telephone: text(),\n  rayon: rayonEnum(),\n",
          '"frais", "boisson"',
        ),
        after: code(
          "  nom: text().notNull(),\n  telephone: text().notNull(),\n  rayon: rayonEnum(),\n",
        ),
        rows: {
          [JSON.stringify([{ column: "nom", op: "null" }])]: 2,
          [JSON.stringify([{ column: "rayon", op: "eq", value: "boisson" }])]: 1,
        },
      });
      const said = dialog.getByRole("list", { name: inDev });
      await expect
        .element(
          said.getByText(
            "fournisseurs.nom devient obligatoire : 2 lignes de Dev n'en ont pas, la migration échouera.",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          said.getByText(
            "fournisseurs.rayon n'accepte plus « boisson » : 1 ligne de Dev l'utilise, la migration échouera.",
          ),
        )
        .toBeVisible();
      // Every row has a phone: nothing fails there.
      expect(said.getByRole("listitem").elements()).toHaveLength(2);
      await expect.element(dialog.getByRole("checkbox", { name: agree })).not.toBeInTheDocument();
    });

    it("says it for later on a branch Dev does not run, where nothing is lost yet", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n"),
        after: code(""),
        branch: "dev",
      });
      await expect
        .element(
          dialog
            .getByRole("list", {
              name: "Ce que la migration de ce commit fera aux données, une fois appliquée :",
            })
            .getByText("fournisseurs.telephone est supprimée, avec ses valeurs."),
        )
        .toBeVisible();
      await expect.element(dialog.getByRole("checkbox", { name: agree })).not.toBeInTheDocument();
    });

    it("says nothing of a table left out of the commit", async () => {
      const dialog = await openChanges({
        before: code("  telephone: text(),\n"),
        after: code(""),
        rows: { [NOT_NULL("telephone")]: 1 },
      });
      const said = dialog.getByRole("list", { name: inDev });
      await expect.element(said).toBeVisible();
      await dialog.getByRole("checkbox", { name: `Valider ${TABLE}` }).click();
      await expect.element(said).not.toBeInTheDocument();
    });
  });

  it("says in Changements a draft that could not be read, and reads it again", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    let failing = true;
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        failing
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Unavailable" },
              { status: 503 },
            )
          : undefined,
      ),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect
      .element(dialog.getByText(/^Les changements de ce fichier n'ont pas pu se lire/))
      .toBeVisible();
    expect(dialog.element().textContent).not.toContain("Lecture des changements…");

    failing = false;
    await dialog.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(dialog.getByRole("table", { name: "Différences de package.json" }))
      .toBeVisible();
    await expect.element(dialog.getByText('"name": "brouillon"')).toBeVisible();
  });

  it("colours the code of a diff in Changements as the editor does", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const table = screen.getByRole("table", { name: "Différences de package.json" });
    await expect.element(table).toBeVisible();

    /** The piece of the diff with this text, once coloured. */
    const token = (text: string) =>
      [...table.element().querySelectorAll("span")].find((span) => span.textContent === text);
    const colour = (value: string) => {
      const probe = document.createElement("div");
      probe.style.color = value;
      document.body.append(probe);
      const computed = getComputedStyle(probe).color;
      probe.remove();
      return computed;
    };
    // The line added, from the draft, and the line removed, from the branch: each coloured.
    await expect.poll(() => token('"brouillon"')).toBeTruthy();
    expect(getComputedStyle(token('"brouillon"')!).color).toBe(colour("var(--code-string)"));
    expect(getComputedStyle(token('"boutique"')!).color).toBe(colour("var(--code-string)"));
    const keys = [...table.element().querySelectorAll("span")].filter(
      (span) => span.textContent === '"name"',
    );
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(getComputedStyle(key).color).toBe(colour("var(--code-key)"));
    }
  });

  it("opens a file with its draft", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "brouillon"\n}\n' });
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect.poll(editorText).toContain('"name": "brouillon"');
    await expect
      .element(screen.getByRole("treeitem", { name: "package.json, modifié" }))
      .toBeVisible();
  });

  it("merges a draft the branch went past, and says the conflicts it leaves", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "mine"\n}\n', stale: true });
    mergeAnswer = {
      conflicts: 1,
      deleted: false,
      content: "<<<<<<< Your draft\nmine\n=======\ntheirs\n>>>>>>> The repository\n",
    };
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect
      .element(screen.getByRole("treeitem", { name: "package.json, modifié, à fusionner" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Fusionner" }).click();

    await expect.poll(editorText).toContain("<<<<<<< Your draft");
    await expect.element(screen.getByText(/^1 conflit à résoudre/)).toBeVisible();
    expect(merges).toEqual(["package.json"]);
  });

  it("shows a deletion, and keeps the file when asked", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: null });
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect
      .element(screen.getByText("Ce fichier sera supprimé au prochain commit."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Garder le fichier" }).click();
    await expect.poll(() => discards).toEqual(["package.json"]);
    await expect.poll(editorText).toContain('"name": "boutique"');
  });

  // It waited for the next read, half a minute later at best, and Dev with it (test of
  // 2026-12-16, N3).
  it("reads the applications again at once after a commit that brings one (N3)", async () => {
    resetDrafts();
    serverDrafts.set("apps/livraisons/package.json", { content: "{}\n" });
    let reads = 0;
    worker.use(
      http.get("*/projects/:projectId/applications", () => {
        reads += 1;
        return HttpResponse.json({
          branch: "main",
          devBranch: null,
          problem: null,
          changed: false,
          applications: project.applications,
          kinds: {},
          unrecognised: [],
        });
      }),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("feat: livraisons");
    expect(reads).toBe(1);
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(() => reads).toBe(2);
  });

  it("commits the drafts checked, with a message, and never asks who signs", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: '{\n  "name": "commité"\n}\n' });
    serverDrafts.set("apps/api/app.module.ts", { content: "behind\n", stale: true });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect.element(dialog).toBeVisible();

    await expect
      .element(dialog.getByRole("checkbox", { name: "Valider apps/api/app.module.ts" }))
      .toBeDisabled();
    await expect.element(dialog.getByText("À fusionner dans l'éditeur")).toBeVisible();
    await dialog.getByRole("button", { name: "racine du dépôt, 1 fichier" }).click();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Valider package.json" }))
      .toBeChecked();
    await dialog.getByRole("button", { name: /^M.*package\.json/ }).click();
    await expect.element(dialog.getByText('  "name": "commité"')).toBeVisible();

    // Nothing is sent without a message.
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();
    await expect.element(dialog.getByText("Écrivez un message de commit")).toBeVisible();
    expect(commits).toEqual([]);

    await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("chore: le nom");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(commits).toEqual([
      {
        branch: "main",
        message: "chore: le nom",
        paths: ["package.json"],
      },
    ]);
    // The account signs the commit: the dialog has no field for a name or an address.
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const next = screen.getByRole("dialog");
    await expect
      .element(next.getByRole("textbox", { name: "Ce que vous avez changé" }))
      .toBeVisible();
    expect(next.getByRole("textbox", { name: "Auteur" }).elements()).toHaveLength(0);
    expect(next.getByRole("textbox", { name: "E-mail de l'auteur" }).elements()).toHaveLength(0);
  });

  it("keeps the old code of a workflow whose change breaks its runs, and says so (ADR 0022)", async () => {
    resetDrafts();
    const path = "apps/api/src/orders/workflows/ship-order.workflow.ts";
    const modulePath = "apps/api/src/orders/orders.module.ts";
    const workflow = (steps: string[]) => `import { step, Workflow } from "@repo/workflow";

@Workflow({
  slug: "ship-order",
  version: 1,
  trigger: { type: "event", event: "order.paid" },
})
export class ShipOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;
    const head: Record<string, string> = {
      [path]: workflow(["reserve", "label"]),
      [modulePath]: `import { Module } from "@nestjs/common";

import { ShipOrderWorkflow } from "#src/orders/workflows/ship-order.workflow";

@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}
`,
    };
    const [element] = readFile(path, head[path]!).elements;
    const batches: { path: string; content: string }[][] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        const asked = new URL(request.url).searchParams.get("path")!;
        return head[asked] === undefined
          ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
          : HttpResponse.json({
              branch: "main",
              path: asked,
              sha: SHA,
              commit: HEAD,
              size: head[asked]!.length,
              encoding: "utf-8",
              content: head[asked],
            });
      }),
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          truncated: false,
          problems: [],
          elements: [{ ...element, modules: [modulePath] }],
        }),
      ),
      http.post("*/projects/:projectId/repository/format", async ({ request }) =>
        HttpResponse.json({ content: ((await request.json()) as { content: string }).content }),
      ),
      http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
        const body = (await request.json()) as { drafts: { path: string; content: string }[] };
        batches.push(body.drafts);
        for (const draft of body.drafts) serverDrafts.set(draft.path, { content: draft.content });
        return HttpResponse.json({
          drafts: body.drafts.map((draft) => draftBody(draft.path, { content: draft.content })),
        });
      }),
    );
    serverDrafts.set(path, { content: workflow(["reserve"]) });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });

    const raised = dialog.getByRole("list", { name: "Nouvelles versions" });
    // A short sentence, then what changed as a list in plain words, then where the old code is.
    await expect.element(raised).toMatchTextContent("ship-order passe en version 2.");
    await expect.element(raised).toMatchTextContent("étape label supprimée");
    await expect
      .element(raised)
      .toMatchTextContent(
        "Les exécutions en cours finissent avec l'ancien code, gardé dans ship-order.v1.workflow.ts.",
      );
    // How the versions work, in a tab of its own: the dialog stays.
    await expect
      .element(dialog.getByRole("link", { name: "Comment marchent les versions" }))
      .toHaveAttribute("target", "_blank");

    await expect
      .element(dialog.getByRole("textbox", { name: "Ce que vous avez changé" }))
      .toHaveAttribute("placeholder", "Prévenir le client à l'expédition");
    await dialog
      .getByRole("textbox", { name: "Ce que vous avez changé" })
      .fill("feat: sans étiquette");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    const keptPath = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";
    expect(commits).toEqual([expect.objectContaining({ paths: [path, keptPath, modulePath] })]);
    const written = new Map(batches.flat().map((draft) => [draft.path, draft.content]));
    expect(written.get(keptPath)).toContain("export class ShipOrderWorkflowV1 {");
    expect(written.get(path)).toContain("  version: 2,");
    expect(written.get(modulePath)).toContain(
      "providers: [ShipOrderWorkflow, ShipOrderWorkflowV1]",
    );
  });

  it("holds the title of a commit to the convention of the project before sending it (ADR 0020)", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: "x\n" });
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ ...repository, commitConvention: { kind: "conventional" } }),
      ),
    );
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog");
    const message = dialog.getByRole("textbox", { name: "Ce que vous avez changé" });
    await expect
      .element(message)
      .toHaveAccessibleDescription(
        "Le titre commence par un type : feat (nouveauté), fix (correction), docs…",
      );
    // The example carries the type only where the project asks for one.
    await expect
      .element(message)
      .toHaveAttribute("placeholder", "feat: prévenir le client à l'expédition");
    await message.fill("Met à jour le nom");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();

    await expect.element(dialog.getByText(/^Le titre suit Conventional Commits/)).toBeVisible();
    expect(commits).toEqual([]);

    await message.fill("chore: met à jour le nom");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(commits).toEqual([expect.objectContaining({ message: "chore: met à jour le nom" })]);
  });

  it("warns of a possible secret, and commits it only once told to", async () => {
    resetDrafts();
    serverDrafts.set(".env", { content: "PORT=3000\nAPI_KEY=abc123\n" });
    serverDrafts.set("package.json", { content: '{\n  "name": "x"\n}\n' });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("chore: env");
    await expect
      .element(dialog.getByText("Ce commit contient peut-être des secrets"))
      .toBeVisible();
    // The warning says where, and the button waits for the box.
    await expect.element(dialog.getByText(/la ligne 2 donne une valeur/)).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Valider 2 fichiers" })).toBeDisabled();

    await dialog
      .getByRole("checkbox", { name: "Valider quand même : ce ne sont pas des secrets" })
      .click();
    await dialog.getByRole("button", { name: "Valider 2 fichiers" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(commits).toMatchObject([{ acceptSecrets: true, paths: [".env", "package.json"] }]);
  });

  it("lets the file with a secret be unticked, which settles the warning", async () => {
    resetDrafts();
    serverDrafts.set(".env", { content: "API_KEY=abc123\n" });
    serverDrafts.set("package.json", { content: '{\n  "name": "x"\n}\n' });
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 2" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("button", { name: "Décocher .env" }).click();
    await expect
      .element(dialog.getByText("Ce commit contient peut-être des secrets"))
      .not.toBeInTheDocument();
    await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("chore: x");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(commits).toEqual([{ branch: "main", message: "chore: x", paths: ["package.json"] }]);
  });

  it("says why a commit is refused", async () => {
    resetDrafts();
    serverDrafts.set("package.json", { content: "x\n" });
    commitAnswer = { status: 409, problem: "draft_stale" };
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Ce que vous avez changé" }).fill("m");
    await dialog.getByRole("button", { name: "Valider 1 fichier" }).click();
    await expect
      .element(dialog.getByText(/^La branche a changé un de ces fichiers depuis votre brouillon/))
      .toBeVisible();
  });
});

describe("a protected branch", () => {
  it("opens read only, and takes neither a draft nor a commit", async () => {
    resetDrafts();
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(`${editor}?path=package.json`);
    await expect.poll(editorText).toContain('"name": "boutique"');
    await expect.element(screen.getByText("Lecture seule : branche protégée.")).toBeVisible();
    await expect
      .element(screen.getByText("Lecture seule : branche protégée (Production)."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: /^Changements/ })).toBeDisabled();
    // Nothing is created on it either (V3-nouvel-element).
    await expect.element(screen.getByRole("button", { name: "Créer un élément" })).toBeDisabled();
    // The menu of the branch says it too (F-branches).
    await screen.getByRole("button", { name: "Branche : main" }).click();
    await expect
      .element(
        screen
          .getByRole("option", {
            name: "main, branche de travail, par défaut, Production, protégée : elle s'ouvre en lecture seule",
          })
          .first(),
      )
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("listbox", { name: "Branches" })).not.toBeInTheDocument();

    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("changed");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(editorText()).not.toContain("changed");
    expect(saves).toEqual([]);
  });
});

type Screen = Awaited<ReturnType<typeof renderApp>>;
/** The state of the branch, in the header of the page beside that of the project. */
const branchState = (screen: Screen) =>
  screen.getByRole("group", { name: "État de la branche main" });
/** Opens a badge of the state of the branch, by its name, and gives what opens under it. */
async function openBadge(screen: Screen, name: string | RegExp, popup: string) {
  const badge = branchState(screen).getByRole("button", { name });
  await expect.element(badge, { timeout: 5000 }).toBeVisible();
  await badge.click();
  const opened = screen.getByRole("dialog", { name: popup });
  await expect.element(opened).toBeVisible();
  return opened;
}
/**
 * Opens the menu of the activity, then the row of a status that asks nothing, by the name of its
 * popup; `name` is what the row says.
 */
async function openRow(screen: Screen, name: string | RegExp, popup: string) {
  await branchState(screen)
    .getByRole("button", { name: /^Activité/ })
    .click();
  const row = screen.getByRole("group", { name: popup });
  const header = row.getByRole("button").first();
  await expect.element(header, SOON).toHaveAccessibleName(name);
  await header.click();
  return row;
}
const SOON = { timeout: 5000 };
const CHECKS = "Vérifications de la branche main";
const MIGRATION = "Migration de la branche main";

describe("the activity of the branch", () => {
  const ended = (kind: string, status: string) => ({
    id: "0198f0b2-0000-7000-8000-0000000000cc",
    kind,
    branch: "main",
    commit: HEAD,
    status,
    createdAt: "2026-11-15T10:00:00.000Z",
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-11-15T10:01:00.000Z",
    steps: [],
  });
  const serve = (statuses: Record<string, string>) =>
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", ({ request }) => {
        const kind = new URL(request.url).searchParams.get("kind") ?? "checks";
        const status = statuses[kind];
        return HttpResponse.json({ jobs: status ? [ended(kind, status)] : [] });
      }),
    );

  it("folds what asks nothing into one badge that counts what runs", async () => {
    resetDrafts();
    serve({ checks: "running", lockfile: "running" });
    const screen = await renderApp(editor);
    const badge = branchState(screen).getByRole("button", { name: "Activité · 2" });
    await expect.element(badge, SOON).toBeVisible();
    expect(branchState(screen).getByRole("button").all()).toHaveLength(1);
    await badge.click();
    const menu = screen.getByRole("dialog", { name: "Ce que fait l'outil sur cette branche" });
    await expect.element(menu.getByRole("group", { name: CHECKS })).toBeVisible();
    await expect
      .element(menu.getByRole("group", { name: "Tests de la branche main" }))
      .toBeVisible();
    await expect
      .element(menu.getByRole("group", { name: "Paquets de la branche main" }))
      .toBeVisible();
  });

  it("keeps the menu open when the row that a red badge became is folded", async () => {
    resetDrafts();
    let status = "failed";
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", ({ request }) => {
        const kind = new URL(request.url).searchParams.get("kind") ?? "checks";
        return HttpResponse.json({ jobs: kind === "checks" ? [ended(kind, status)] : [] });
      }),
      http.post("*/projects/:projectId/repository/checks", () => {
        status = "running";
        return HttpResponse.json(ended("checks", status), { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const failed = await openBadge(screen, /^Vérifications en échec/, CHECKS);
    await failed.getByRole("button", { name: "Relancer" }).click();
    const row = screen.getByRole("group", { name: CHECKS });
    const header = row.getByRole("button").first();
    await expect.element(header, SOON).toHaveAttribute("aria-expanded", "true");
    await header.click();
    await expect.element(header).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps each failure apart, as an icon once two would push the breadcrumb out", async () => {
    await browser.viewport(1024, 768);
    onTestFinished(() => browser.viewport(1280, 720));
    resetDrafts();
    serve({ checks: "failed", tests: "failed" });
    const screen = await renderApp(editor);
    const checks = branchState(screen).getByRole("button", { name: /^Vérifications en échec/ });
    const tests = branchState(screen).getByRole("button", { name: /^Tests en échec/ });
    await expect.element(checks, SOON).toBeVisible();
    await expect.element(tests, SOON).toBeVisible();
    await expect.poll(() => checks.element().getBoundingClientRect().width).toBeLessThan(40);
    // The breadcrumb keeps its page whole, not squeezed to nothing.
    const crumb = document.querySelector<HTMLElement>('header [aria-current="page"]')!;
    expect(crumb.clientWidth).toBeGreaterThan(0);
    expect(crumb.scrollWidth).toBeLessThanOrEqual(crumb.clientWidth);
    const header = document.querySelector("header")!;
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  });
});

describe("the tests of the branch", () => {
  const testJob = (status: string, output = "") => ({
    id: "0198f0b2-0000-7000-8000-0000000000bb",
    kind: "tests",
    branch: "main",
    commit: HEAD,
    status,
    createdAt: "2026-11-15T10:00:00.000Z",
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-11-15T10:01:00.000Z",
    steps: ["checkout", "install", "tests"].map((name) => ({
      name,
      status: name === "tests" ? status : "passed",
      startedAt: "2026-11-15T10:00:00.000Z",
      endedAt: name === "tests" && status === "running" ? null : "2026-11-15T10:01:00.000Z",
      exitCode: name === "tests" ? (status === "failed" ? 1 : status === "passed" ? 0 : null) : 0,
      output: name === "tests" ? output : "",
    })),
  });

  it("says none ran, runs them on what is committed, and shows how they ended", async () => {
    resetDrafts();
    const started: unknown[] = [];
    const queries: (string | null)[] = [];
    let jobs: ReturnType<typeof testJob>[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", ({ request }) => {
        queries.push(new URL(request.url).searchParams.get("kind"));
        return HttpResponse.json({ jobs });
      }),
      http.post("*/projects/:projectId/repository/tests", async ({ request }) => {
        started.push(await request.json());
        jobs = [testJob("failed", "1 test en échec : refuse un corps invalide")];
        return HttpResponse.json(jobs[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openRow(screen, /^Tests non lancés/, "Tests de la branche main");
    await expect
      .element(popup.getByText(/ce qui est commité, pas sur les brouillons/))
      .toBeVisible();
    await popup.getByRole("button", { name: "Lancer les tests" }).click();

    // On the commit alone: no drafts are sent.
    await expect.poll(() => started).toEqual([{ branch: "main" }]);
    // Failed, it leaves the menu for a badge of its own.
    await expect
      .element(branchState(screen).getByRole("button", { name: "Tests en échec : tests" }), SOON)
      .toBeVisible();
    await expect.element(popup).not.toBeInTheDocument();
    expect(queries).toContain("tests");
    await userEvent.keyboard("{Escape}");
    const failed = await openBadge(screen, "Tests en échec : tests", "Tests de la branche main");
    await failed.getByRole("button", { name: "Voir le détail" }).click();
    await expect
      .element(screen.getByText(/1 test en échec : refuse un corps invalide/))
      .toBeVisible();
  });

  it("opens its details on the step that failed, its errors first, the steps that passed folded", async () => {
    resetDrafts();
    const noise = Array.from({ length: 80 }, (_, line) => `progress line ${line}`).join("\n");
    const job = testJob("failed");
    job.steps = [
      { ...job.steps[0]!, output: "" },
      { ...job.steps[1]!, output: "Packages: +412 from the install" },
      {
        ...job.steps[2]!,
        output: `${noise}\nsrc/app.module.ts(4,10): error TS2307: Cannot find module 'x'.\nDone in 3s`,
      },
    ];
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [job] })),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(screen, /^Tests en échec/, "Tests de la branche main");
    await popup.getByRole("button", { name: "Voir le détail" }).click();
    const dialog = screen.getByRole("dialog", { name: "Tests de main" });
    await expect.element(dialog.getByText("échec : Tests")).toBeVisible();
    // The error is shown at the top, with no scrolling through the log.
    const errors = dialog.getByRole("group", { name: /^Erreurs de l’étape/ });
    await expect.element(errors).toBeVisible();
    expect(errors.element().textContent).toContain("error TS2307: Cannot find module 'x'.");
    expect(errors.element().textContent).not.toContain("progress line 5");
    // The step that passed is a line, its log one click away.
    await expect.element(dialog.getByText("Packages: +412 from the install")).not.toBeVisible();
    await dialog.getByText(/Installation/).click();
    await expect.element(dialog.getByText("Packages: +412 from the install")).toBeVisible();
  });

  // « Tests en échec » on a project whose code was fine (demo apps): the tool gives no database.
  it("says tests stopped for want of a database, not that they failed", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () =>
        HttpResponse.json({
          jobs: [testJob("failed", "❌ Invalid environment variables: path: [ 'DATABASE_URL' ]")],
        }),
      ),
    );
    const screen = await renderApp(editor);

    const popup = await openRow(screen, /^Tests sans base/, "Tests de la branche main");
    await expect.element(popup.getByRole("button", { name: "Relancer" })).toBeEnabled();
    expect(screen.getByText("Tests en échec").query()).toBeNull();
  });

  it("does not take the checks for the tests when the list is not filtered", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () =>
        HttpResponse.json({ jobs: [{ ...testJob("passed"), kind: "checks" }] }),
      ),
    );
    const screen = await renderApp(editor);
    const popup = await openRow(screen, /^Tests non lancés/, "Tests de la branche main");
    await expect.element(popup.getByRole("button", { name: "Lancer les tests" })).toBeVisible();
  });
});

describe("the checks of the branch", () => {
  const step = (name: "checkout" | "install" | "checks", status: string, output = "") => ({
    name,
    status,
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" || status === "pending" ? null : "2026-11-15T10:01:00.000Z",
    exitCode: status === "failed" ? 1 : status === "passed" ? 0 : null,
    output,
  });
  const job = (status: string, steps: ReturnType<typeof step>[]) => ({
    id: "0198f0b2-0000-7000-8000-0000000000aa",
    kind: "checks",
    branch: "main",
    commit: HEAD,
    status,
    createdAt: "2026-11-15T10:00:00.000Z",
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-11-15T10:01:00.000Z",
    steps,
  });

  it("says there are none yet, runs them, and follows them", async () => {
    resetDrafts();
    const started: unknown[] = [];
    let jobs: ReturnType<typeof job>[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs })),
      http.post("*/projects/:projectId/repository/checks", async ({ request }) => {
        started.push(await request.json());
        jobs = [
          job("running", [
            step("checkout", "passed"),
            step("install", "running"),
            step("checks", "pending"),
          ]),
        ];
        return HttpResponse.json(jobs[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openRow(screen, /^Branche non vérifiée/, CHECKS);
    await expect.element(popup.getByText("Aucune vérification sur cette branche.")).toBeVisible();
    await popup.getByRole("button", { name: "Vérifier" }).click();

    await expect
      .element(popup.getByRole("button").first())
      .toHaveAccessibleName("Vérifications en cours Installation (pnpm install)");
    // With the drafts of the branch, over its head (the owner, 2026-12-13).
    expect(started).toEqual([{ branch: "main", drafts: true }]);
    await expect.element(popup.getByRole("button", { name: "Relancer" })).toBeDisabled();
    // The badge of the menu counts it, and a screen reader hears it, the popover closed too.
    await expect
      .element(branchState(screen).getByRole("button", { name: /^Activité · \d/ }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Vérifications en cours" }))
      .toHaveTextContent("Vérifications en cours : installation (pnpm install)");
  });

  // The owner, 2026-12-13: « Vérifier » checks the drafts, not only the commit (first pass of the
  // staging test of that day).
  it("checks the drafts with the commit, says how many it checked, and when they changed since", async () => {
    resetDrafts();
    serverDrafts.set("README.md", { content: "# Boutique modifiée\n" });
    serverDrafts.set("notes.md", { content: "nouveau\n", kind: "added" });
    const started: unknown[] = [];
    const drafted = (savedAt: string) => ({
      ...job("passed", [
        step("checkout", "passed"),
        step("install", "passed"),
        step("checks", "passed"),
      ]),
      drafts: { count: 2, savedAt },
    });
    let jobs: object[] = [
      job("passed", [
        step("checkout", "passed"),
        step("install", "passed"),
        step("checks", "passed"),
      ]),
    ];
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs })),
      http.post("*/projects/:projectId/repository/checks", async ({ request }) => {
        started.push(await request.json());
        jobs = [drafted(SAVED_AT)];
        return HttpResponse.json(jobs[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    let popup = await openRow(screen, /^Vérifications réussies/, CHECKS);
    await expect
      .element(
        popup.getByText(
          "Ce résultat est celui du commit seul : « Relancer » prend le commit et 2 brouillons.",
        ),
        SOON,
      )
      .toBeVisible();
    await popup.getByRole("button", { name: "Relancer" }).click();

    await expect
      .element(popup.getByText(/^Vérifications réussies avec 2 brouillons/))
      .toBeVisible();
    expect(started).toEqual([{ branch: "main", drafts: true }]);
    expect(popup.getByText(/« Relancer » prend/).query()).toBeNull();
    await popup.getByRole("button", { name: "Voir le détail" }).click();
    const dialog = screen.getByRole("dialog", { name: "Vérifications de main" });
    await expect
      .element(dialog.getByText(new RegExp(`^Commit ${HEAD.slice(0, 7)} avec 2 brouillons, lancé`)))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();

    // Drafts saved after the ones it checked.
    jobs = [drafted("2026-11-15T09:00:00.000Z")];
    await screen.unmount();
    const again = await renderApp(editor);
    popup = await openRow(again, /^Vérifications réussies avec 2 brouillons/, CHECKS);
    await expect
      .element(
        popup.getByText(
          "Les brouillons ont changé depuis : « Relancer » prend le commit et 2 brouillons.",
        ),
        SOON,
      )
      .toBeVisible();
  });

  it("keeps nothing under « Changements » in the explorer: the state of the branch is in the header", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
    );
    const screen = await renderApp(editor);
    await expect.element(branchState(screen), SOON).toBeVisible();
    const explorer = screen.getByRole("navigation", { name: "Explorateur" });
    await expect.element(explorer.getByRole("button", { name: /^Changements/ })).toBeVisible();
    expect(explorer.getByText(/vérification|migration/i).query()).toBeNull();
    expect(explorer.getByRole("button", { name: /^(Vérifier|Relancer)/ }).query()).toBeNull();
    // In the header, beside the state of the project, before « Ouvrir le mode test ».
    const header = document.querySelector("header")!;
    expect(header.contains(branchState(screen).element())).toBe(true);
    const order = [...header.querySelectorAll('[role="group"], a, button')]
      .map((element) => element.getAttribute("aria-label") ?? element.textContent)
      .filter((name) => name === "État de la branche main" || name === "Ouvrir le mode test");
    expect(order).toEqual(["État de la branche main", "Ouvrir le mode test"]);
  });

  // The owner, 2026-12-13: a separator between the badges and « Ouvrir le mode test ».
  it("sets the badges apart from « Ouvrir le mode test » with a separator", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
    );
    const screen = await renderApp(editor);
    await expect.element(branchState(screen), SOON).toBeVisible();
    const header = document.querySelector("header")!;
    const separators = [...header.querySelectorAll('[role="separator"]')];
    expect(separators).toHaveLength(1);
    expect(separators[0]!.getAttribute("aria-orientation")).toBe("vertical");
    // A link, or a button that says why it cannot test: named « Ouvrir le mode test » either way.
    const tester = [...header.querySelectorAll("a, button")].find(
      (element) =>
        (element.getAttribute("aria-label") ?? element.textContent)?.trim() ===
        "Ouvrir le mode test",
    )!;
    expect(tester).toBeDefined();
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(branchState(screen).element(), separators[0]!)).toBe(true);
    expect(follows(separators[0]!, tester)).toBe(true);
    // Seen: as tall as the badges, in the colour of the borders.
    const box = separators[0]!.getBoundingClientRect();
    expect(box.width).toBe(1);
    expect(box.height).toBeGreaterThanOrEqual(16);
    expect(box.height).toBeLessThan(header.getBoundingClientRect().height);
    // Each badge of the bar is as tall as the button, and two badges half a rem apart, as every block
    // of the bar is (the owner, 2026-12-26: one gap; `header-gaps.test.tsx` measures them all).
    const height = tester.getBoundingClientRect().height;
    const badges = [
      ...header.querySelectorAll<HTMLElement>('[role="group"] > a, [role="group"] > button'),
    ];
    expect(badges.length).toBeGreaterThan(0);
    for (const badge of badges) {
      expect(badge.getBoundingClientRect().height).toBe(height);
    }
    const group = header.querySelector<HTMLElement>('[role="group"]')!;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(Number.parseFloat(getComputedStyle(group).columnGap)).toBe(rem / 2);
  });

  it("says which step failed, and what it wrote", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () =>
        HttpResponse.json({
          jobs: [
            job("failed", [
              step("checkout", "passed"),
              step("install", "failed", "ERR_PNPM_FETCH_404 nope@1.0.0"),
              step("checks", "skipped"),
            ]),
          ],
        }),
      ),
    );
    const screen = await renderApp(editor);
    const badge = branchState(screen).getByRole("button", {
      name: "Vérifications en échec : installation (pnpm install)",
    });
    await expect.element(badge, SOON).toHaveTextContent("Vérifications en échec");
    const popup = await openBadge(
      screen,
      "Vérifications en échec : installation (pnpm install)",
      CHECKS,
    );
    await expect
      .element(popup.getByText("Vérifications en échec : installation (pnpm install)"))
      .toBeVisible();
    await popup.getByRole("button", { name: "Voir le détail" }).click();
    const dialog = screen.getByRole("dialog", { name: "Vérifications de main" });
    await expect.element(dialog.getByText("ERR_PNPM_FETCH_404 nope@1.0.0")).toBeVisible();
    await expect.element(dialog.getByText("sautée")).toBeVisible();
    // Closed, the focus goes back to the badge: the popover that opened it is gone.
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expect.element(badge).toHaveFocus();
  });

  it("says they are read, then that they could not be, rather than that there are none", async () => {
    resetDrafts();
    let release = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", async () => {
        await answered;
        return HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Unavailable" },
          { status: 503 },
        );
      }),
    );
    const screen = await renderApp(editor);
    await expect
      .element(branchState(screen).getByRole("button", { name: /^Activité/ }))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("Aucune vérification");

    release();
    const popup = await openBadge(
      screen,
      "Vérifications illisibles : Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      CHECKS,
    );
    await expect
      .element(
        popup.getByText(
          "Les vérifications n'ont pas pu se lire. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
        ),
      )
      .toBeVisible();
    expect(document.body.textContent).not.toContain("Aucune vérification");
    await expect.element(popup.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });

  it("says they passed", async () => {
    resetDrafts();
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () =>
        HttpResponse.json({
          jobs: [
            job("passed", [
              step("checkout", "passed"),
              step("install", "passed"),
              step("checks", "passed"),
            ]),
          ],
        }),
      ),
    );
    const screen = await renderApp(editor);
    // All is well: nothing but the badge of the menu, which counts nothing.
    await expect
      .element(branchState(screen).getByRole("button", { name: "Activité", exact: true }), SOON)
      .toBeVisible();
    const popup = await openRow(screen, /^Vérifications réussies/, CHECKS);
    await expect.element(popup.getByText(/^Vérifications réussies/)).toBeVisible();
    await expect.element(popup.getByRole("button", { name: "Relancer" })).toBeEnabled();
  });
});
describe("the migration of the tables", () => {
  type StepName = "checkout" | "install" | "generate" | "commit";
  const step = (name: StepName, status: string, output = "", exitCode?: number) => ({
    name,
    status,
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" || status === "pending" ? null : "2026-11-15T10:01:00.000Z",
    exitCode: exitCode ?? (status === "failed" ? 1 : status === "passed" ? 0 : null),
    output,
  });
  const migration = (status: string, steps: ReturnType<typeof step>[]) => ({
    id: "0198f0b2-0000-7000-8000-0000000000bb",
    kind: "migrations",
    branch: "main",
    commit: HEAD,
    status,
    createdAt: "2026-11-15T10:00:00.000Z",
    startedAt: "2026-11-15T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-11-15T10:01:00.000Z",
    steps,
  });
  /**
   * The jobs of each kind: no checks, and the migrations given. « Vérifier » reads them again, as
   * a commit does.
   */
  const jobsOf = (migrations: () => ReturnType<typeof migration>[]) => [
    http.get("*/projects/:projectId/repository/jobs", ({ request }) =>
      HttpResponse.json({
        jobs: new URL(request.url).searchParams.get("kind") === "migrations" ? migrations() : [],
      }),
    ),
    http.post("*/projects/:projectId/repository/checks", () =>
      HttpResponse.json({ ...migration("queued", []), kind: "checks" }, { status: 202 }),
    ),
  ];

  it("says nothing before the first one, then follows it to its commit", async () => {
    resetDrafts();
    let migrations: ReturnType<typeof migration>[] = [];
    worker.use(...jobsOf(() => migrations));
    const screen = await renderApp(editor);
    const unchecked = await openRow(screen, /^Branche non vérifiée/, CHECKS);
    await expect.element(unchecked).toBeVisible();
    expect(document.body.textContent).not.toContain("Migration");
    expect(screen.getByRole("group", { name: MIGRATION }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    // As a commit that changed the tables starts it: read again while it runs.
    migrations = [
      migration("running", [
        step("checkout", "passed"),
        step("install", "passed"),
        step("generate", "running"),
        step("commit", "pending"),
      ]),
    ];
    const checks = await openRow(screen, /^Branche non vérifiée/, CHECKS);
    await checks.getByRole("button", { name: "Vérifier" }).click();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Migration de la base en cours" }))
      .toHaveTextContent("Migration de la base en cours : migrations (drizzle-kit)");
    await expect
      .element(screen.getByRole("group", { name: MIGRATION }).getByRole("button").first())
      .toHaveAccessibleName("Migration en cours Migrations (drizzle-kit)");
    await userEvent.keyboard("{Escape}");
    migrations = [
      migration("passed", [
        step("checkout", "passed"),
        step("install", "passed"),
        step("generate", "passed"),
        step(
          "commit",
          "passed",
          "packages/db/migrations/20261208_shipments/migration.sql\nCommit 4f5e6d7c8b9a0f1e2d3c4b5a6f7e8d9c0b1a2f3e\n",
        ),
      ]),
    ];
    const popup = await openRow(screen, /^Migration de la base commitée : 4f5e6d7/, MIGRATION);
    await expect.element(popup.getByText(/^Migration de la base commitée : 4f5e6d7/)).toBeVisible();
  });

  it("asks nothing more once a merge or a push brought the migration (Q1)", async () => {
    resetDrafts();
    worker.use(
      ...jobsOf(() => [
        {
          ...migration("failed", [step("generate", "failed", "missing_hints: 1 unresolved", 1)]),
          questions: [
            {
              kind: "column",
              entity: ["public", "flowers", "country"],
              from: [["public", "flowers", "origin"]],
            },
          ],
          settled: true,
        },
      ]),
    );
    const screen = await renderApp(editor);
    const popup = await openRow(screen, /^Base à jour : aucune migration à écrire/, MIGRATION);
    await expect.element(popup.getByText("Base à jour : aucune migration à écrire")).toBeVisible();
    await expect.element(popup.getByText(/country/)).not.toBeInTheDocument();
  });

  it("says what drizzle-kit could not tell a rename from, and what to do", async () => {
    resetDrafts();
    const output = [
      "+ shipper column will be created",
      "missing_hints: 1 unresolved decisions",
      "",
      "1. Rename or create  —  column  public.shipments.shipper",
      "   Add to --hints:",
      "Re-run with --hints '<json-array>'. Exit code 2.",
      // pnpm, which runs it in its package, ends with 1 whatever its code.
      "$ node --env-file-if-exists=.env node_modules/drizzle-kit/bin.cjs generate",
      "[ELIFECYCLE] Command failed with exit code 2.",
      "Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL",
    ].join("\n");
    worker.use(
      ...jobsOf(() => [
        migration("failed", [
          step("checkout", "passed"),
          step("install", "passed"),
          step("generate", "failed", output, 1),
          step("commit", "skipped"),
        ]),
      ]),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migration refusée : renommages ou ajouts à préciser",
      MIGRATION,
    );
    await expect.element(popup.getByText("Migration refusée")).toBeVisible();
    await expect
      .element(popup.getByText(/^drizzle-kit ne peut pas savoir/))
      .toHaveTextContent(
        "drizzle-kit ne peut pas savoir si ces changements sont des renommages ou des ajouts : la colonne shipments.shipper. Écrivez cette migration sur votre poste (pnpm --filter @repo/db db:generate), puis commitez-la.",
      );
    await popup.getByRole("button", { name: "Voir le détail de la migration" }).click();
    const dialog = screen.getByRole("dialog", { name: "Migration de la base sur main" });
    await expect.element(dialog.getByText(/Rename or create/)).toBeVisible();
  });

  /** drizzle-kit's report, as the step keeps it through pnpm. */
  const REPORT = [
    "missing_hints: 3 unresolved decisions",
    "",
    "1. Rename or create  —  table  public.packages",
    "2. Rename or create  —  column  public.shipments.carrier",
    "3. Rename or create  —  column  public.shipments.memo",
    "[ELIFECYCLE] Command failed with exit code 2.",
  ].join("\n");
  const asked = () => ({
    ...migration("failed", [
      step("checkout", "passed"),
      step("install", "passed"),
      step("generate", "failed", REPORT, 1),
      step("commit", "skipped"),
    ]),
    // Answered before: drizzle-kit asked again, of what the renamed table holds.
    hints: [{ type: "create", kind: "table", entity: ["public", "archive"] }],
    questions: [
      { kind: "table", entity: ["public", "packages"], from: [["public", "parcels"]] },
      {
        kind: "column",
        entity: ["public", "shipments", "carrier"],
        from: [
          ["public", "shipments", "shipper"],
          ["public", "shipments", "note"],
        ],
      },
      {
        kind: "column",
        entity: ["public", "shipments", "memo"],
        from: [
          ["public", "shipments", "shipper"],
          ["public", "shipments", "note"],
        ],
      },
    ],
  });

  it("opens on its question from a link that leads to it, once", async () => {
    resetDrafts();
    worker.use(...jobsOf(() => [asked()] as ReturnType<typeof migration>[]));
    const screen = await renderApp(`${editor}?branch=main&migration=true`);

    const popup = screen.getByRole("dialog", { name: MIGRATION });
    await expect
      .element(popup.getByRole("form", { name: "Renommages de la migration" }), SOON)
      .toBeVisible();
    // The address forgets it: closed, it stays so, whatever Back or a reload comes to.
    await expect.poll(() => screen.router.state.location.search).toEqual({ branch: "main" });
    await userEvent.keyboard("{Escape}");
    await expect.element(popup).not.toBeInTheDocument();
  });

  it("asks whether each new thing renames one gone, and writes the migration with the answers", async () => {
    resetDrafts();
    let migrations: object[] = [asked()];
    const sent: unknown[] = [];
    worker.use(
      ...jobsOf(() => migrations as ReturnType<typeof migration>[]),
      http.post("*/projects/:projectId/repository/migrations", async ({ request }) => {
        sent.push(await request.json());
        migrations = [
          migration("running", [
            step("checkout", "running"),
            step("install", "pending"),
            step("generate", "pending"),
            step("commit", "pending"),
          ]),
        ];
        return HttpResponse.json(migrations[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migration refusée : renommages ou ajouts à préciser",
      MIGRATION,
    );
    await expect.element(popup.getByText("Migration refusée")).toBeVisible();
    const form = popup.getByRole("form", { name: "Renommages de la migration" });
    await expect
      .element(form.getByText(/^drizzle-kit ne peut pas savoir/))
      .toHaveTextContent(
        "drizzle-kit ne peut pas savoir si ces changements sont des renommages ou des ajouts : dites-le pour chacun.",
      );
    // Its own machine is not the way any more, nor running it again as it was.
    expect(document.body.textContent).not.toContain("Écrivez cette migration sur votre poste");
    expect(screen.getByRole("button", { name: "Relancer la migration" }).query()).toBeNull();

    const table = form.getByRole("combobox", { name: "la table packages" });
    const carrier = form.getByRole("combobox", { name: "la colonne shipments.carrier" });
    const memo = form.getByRole("combobox", { name: "la colonne shipments.memo" });
    await expect.element(carrier).toHaveValue("");
    await table.selectOptions("Renommage de parcels");
    await carrier.selectOptions("Renommage de shipper");
    // A column gone is renamed once at most.
    await expect.element(memo.getByRole("option", { name: "Renommage de shipper" })).toBeDisabled();
    await expect.element(memo.getByRole("option", { name: "Renommage de note" })).toBeEnabled();
    await memo.selectOptions("Ajout");
    await expect
      .element(form.getByRole("note"))
      .toHaveTextContent("À supprimer, données comprises : la colonne shipments.note.");

    await form.getByRole("button", { name: "Écrire la migration" }).click();
    await expect
      .element(screen.getByRole("group", { name: MIGRATION }).getByRole("button").first())
      .toHaveAccessibleName(/^Migration en cours/);
    expect(sent).toEqual([
      {
        branch: "main",
        hints: [
          { type: "create", kind: "table", entity: ["public", "archive"] },
          {
            type: "rename",
            kind: "table",
            from: ["public", "parcels"],
            to: ["public", "packages"],
          },
          {
            type: "rename",
            kind: "column",
            from: ["public", "shipments", "shipper"],
            to: ["public", "shipments", "carrier"],
          },
          { type: "create", kind: "column", entity: ["public", "shipments", "memo"] },
        ],
      },
    ]);
    expect(document.body.textContent).not.toContain("Renommages de la migration");
  });

  it("asks an answer to each one, and says why the migration did not start", async () => {
    resetDrafts();
    let posts = 0;
    worker.use(
      ...jobsOf(() => [asked() as ReturnType<typeof migration>]),
      http.post("*/projects/:projectId/repository/migrations", () => {
        posts += 1;
        return HttpResponse.json(
          { problem: "branch_protected", message: "The branch main is protected" },
          { status: 409 },
        );
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migration refusée : renommages ou ajouts à préciser",
      MIGRATION,
    );
    const form = popup.getByRole("form", { name: "Renommages de la migration" });
    await form
      .getByRole("combobox", { name: "la colonne shipments.carrier" })
      .selectOptions("Ajout");
    await form.getByRole("button", { name: "Écrire la migration" }).click();
    await expect
      .element(form.getByRole("alert"))
      .toHaveTextContent("Choisissez pour chacun : renommage ou ajout.");
    expect(posts).toBe(0);
    // No note of what is dropped before each one is answered.
    expect(form.getByRole("note").query()).toBeNull();

    await form.getByRole("combobox", { name: "la table packages" }).selectOptions("Ajout");
    await form.getByRole("combobox", { name: "la colonne shipments.memo" }).selectOptions("Ajout");
    await expect
      .element(form.getByRole("note"))
      .toHaveTextContent(
        "À supprimer, données comprises : la table parcels, la colonne shipments.shipper, la colonne shipments.note.",
      );
    await form.getByRole("button", { name: "Écrire la migration" }).click();
    await expect
      .element(form.getByRole("alert"))
      .toHaveTextContent("Rien n'est lancé : Lecture seule : branche protégée.");
    expect(posts).toBe(1);
  });

  it("repairs two migrations drizzle-kit finds in conflict, where running it again never would (L1)", async () => {
    resetDrafts();
    const conflict = migration("failed", [
      step("checkout", "passed"),
      step("install", "passed"),
      step(
        "generate",
        "failed",
        " Conflicting migrations detected  Found 1 conflict across 2 migrations\n" +
          "To apply this fix, run:\n  drizzle-kit generate --fix-conflicts\n",
        1,
      ),
      step("commit", "skipped"),
    ]);
    let migrations = [conflict];
    const sent: unknown[] = [];
    worker.use(
      ...jobsOf(() => migrations),
      http.post("*/projects/:projectId/repository/migrations", async ({ request }) => {
        sent.push(await request.json());
        if (sent.length === 1) {
          return HttpResponse.json(
            { problem: "migrations_unreadable", message: "The history cannot be read" },
            { status: 409 },
          );
        }
        migrations = [migration("running", [step("checkout", "running")])];
        return HttpResponse.json(migrations[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migrations en conflit : à remettre à la suite",
      MIGRATION,
    );
    await expect
      .element(popup.getByText(/^Deux branches fusionnées ont changé la même chose/))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Relancer la migration" }).query()).toBeNull();

    const repair = popup.getByRole("button", { name: "Réparer les migrations" });
    await repair.click();
    await expect
      .element(popup.getByText(/^L'outil ne sait pas lire l'historique des migrations/))
      .toBeVisible();
    await repair.click();
    await expect
      .element(screen.getByRole("group", { name: MIGRATION }).getByRole("button").first())
      .toHaveAccessibleName(/^Migration en cours/);
    expect(sent).toEqual([
      { branch: "main", repair: true },
      { branch: "main", repair: true },
    ]);
  });

  it("says a migration with nothing to write, and one that failed otherwise", async () => {
    resetDrafts();
    let migrations = [
      migration("passed", [
        step("checkout", "passed"),
        step("install", "passed"),
        step("generate", "passed"),
        step("commit", "passed", "No new migration\n"),
      ]),
    ];
    worker.use(...jobsOf(() => migrations));
    const screen = await renderApp(editor);
    const popup = await openRow(screen, /^Base à jour : aucune migration à écrire/, MIGRATION);
    await expect.element(popup.getByText(/^Base à jour : aucune migration à écrire/)).toBeVisible();
    await userEvent.keyboard("{Escape}");

    migrations = [
      migration("failed", [
        step("checkout", "passed"),
        step("install", "failed", "ERR_PNPM_FETCH_404 nope@1.0.0"),
        step("generate", "skipped"),
        step("commit", "skipped"),
      ]),
    ];
    const checks = await openRow(screen, /^Branche non vérifiée/, CHECKS);
    await checks.getByRole("button", { name: "Vérifier" }).click();
    await userEvent.keyboard("{Escape}");
    const failed = await openBadge(
      screen,
      "Migration en échec : installation (pnpm install)",
      MIGRATION,
    );
    await expect
      .element(failed.getByText("Migration en échec : installation (pnpm install)"))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("drizzle-kit ne peut pas savoir");
  });

  it("runs again, as it was, a migration that failed otherwise", async () => {
    resetDrafts();
    let migrations = [
      migration("failed", [
        step("checkout", "passed"),
        step("install", "failed", "ERR_PNPM_FETCH_404 nope@1.0.0"),
        step("generate", "skipped"),
        step("commit", "skipped"),
      ]),
    ];
    const sent: unknown[] = [];
    worker.use(
      ...jobsOf(() => migrations),
      http.post("*/projects/:projectId/repository/migrations", async ({ request }) => {
        sent.push(await request.json());
        migrations = [
          migration("running", [
            step("checkout", "running"),
            step("install", "pending"),
            step("generate", "pending"),
            step("commit", "pending"),
          ]),
        ];
        return HttpResponse.json(migrations[0], { status: 202 });
      }),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migration en échec : installation (pnpm install)",
      MIGRATION,
    );
    await popup.getByRole("button", { name: "Relancer la migration" }).click();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Migration de la base en cours" }))
      .toHaveTextContent("Migration de la base en cours : récupération du code");
    expect(sent).toEqual([{ branch: "main" }]);
    expect(popup.getByRole("button", { name: "Relancer la migration" }).query()).toBeNull();
  });

  it("says what the migration it committed may do to the rows there, and opens it (test of 2026-12-14, J33)", async () => {
    resetDrafts();
    const path = "packages/db/migrations/20261214120000_reference/migration.sql";
    worker.use(
      ...jobsOf(() => [
        {
          ...migration("passed", [
            step("checkout", "passed"),
            step("install", "passed"),
            step("generate", "passed"),
            step("commit", "passed", `${path}\nCommit 4f5e6d7c8b9a0f1e2d3c4b5a6f7e8d9c0b1a2f3e\n`),
          ]),
          warnings: [
            { kind: "not_null_without_default", path, table: "chantiers", column: "reference" },
            { kind: "set_not_null", path, table: "chantiers", column: "client" },
            { kind: "type_change", path, table: "chantiers", column: "surface" },
            { kind: "drop_column", path, table: "taches", column: "ancienne" },
            { kind: "drop_table", path, table: "brouillons" },
          ],
        },
      ]),
    );
    const screen = await renderApp(editor);
    // Not all well: a word beside its icon, as a refusal.
    const name = "Migration de la base commitée : 4f5e6d7, à vérifier";
    await expect
      .element(branchState(screen).getByRole("button", { name }), SOON)
      .toHaveTextContent("Migration à vérifier");
    const popup = await openBadge(screen, name, MIGRATION);
    await expect.element(popup.getByText(/^Migration de la base commitée : 4f5e6d7/)).toBeVisible();
    await expect
      .element(popup.getByText("Ce qu'elle peut faire aux lignes déjà là :"))
      .toBeVisible();
    const said = popup.getByRole("listitem");
    // With the button that gives its rows a value, after its text.
    await expect
      .element(said.nth(0))
      .toHaveTextContent(
        "chantiers.reference : ajoutée obligatoire, sans valeur par défaut : la migration échoue si « chantiers » a des lignesDonner une valeur aux lignes existantes",
      );
    await expect
      .element(said.nth(1))
      .toHaveTextContent(
        "chantiers.client : rendue obligatoire : la migration échoue si une ligne de « chantiers » n'en a pas",
      );
    await expect
      .element(said.nth(2))
      .toHaveTextContent(
        "chantiers.surface : type changé : la migration échoue si une valeur ne se convertit pas, et peut arrondir ou couper les autres",
      );
    await expect
      .element(said.nth(3))
      .toHaveTextContent("taches.ancienne : supprimée, avec ses valeurs");
    await expect.element(said.nth(4)).toHaveTextContent("brouillons : supprimée, avec ses lignes");

    await popup.getByRole("button", { name: "Ouvrir la migration" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ path });
    await expect.element(screen.getByRole("dialog", { name: MIGRATION })).not.toBeInTheDocument();
  });

  // The constraints of a column written from its popover (gardening test of 2026-12-13, J23).
  it("drops « à vérifier » once Dev has applied the migration", async () => {
    resetDrafts();
    const path = "packages/db/migrations/20261214120000_reference/migration.sql";
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment, index) =>
              index === 0
                ? { ...environment, name: "Dev", slug: "dev", branch: "main", deployedByTool: true }
                : environment,
            ),
          },
        ],
      }),
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          commit: HEAD,
          deployedAt: "2026-11-15T10:05:00.000Z",
          job: {
            id: "0198f0b2-0000-7000-8000-0000000000bc",
            kind: "dev",
            branch: "main",
            commit: HEAD,
            status: "passed",
            createdAt: "2026-11-15T10:02:00.000Z",
            startedAt: "2026-11-15T10:02:00.000Z",
            endedAt: "2026-11-15T10:05:00.000Z",
            steps: [],
          },
          applications: [],
        }),
      ),
      ...jobsOf(() => [
        {
          ...migration("passed", [step("commit", "passed", `${path}\nCommit 4f5e6d7c8b9a\n`)]),
          warnings: [{ kind: "drop_table", path, table: "brouillons" }],
        },
      ]),
    );
    const screen = await renderApp(editor);
    await openRow(screen, /^Migration de la base commitée : 4f5e6d7(?!\d|,)/, MIGRATION);
    expect(screen.getByText("Migration à vérifier").query()).toBeNull();
  });

  it("takes the badge of a failed migration away once Dev has deployed since", async () => {
    resetDrafts();
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment, index) =>
              index === 0
                ? { ...environment, name: "Dev", slug: "dev", branch: "main", deployedByTool: true }
                : environment,
            ),
          },
        ],
      }),
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          commit: HEAD,
          deployedAt: "2026-11-15T10:05:00.000Z",
          job: {
            id: "0198f0b2-0000-7000-8000-0000000000bc",
            kind: "dev",
            branch: "main",
            commit: HEAD,
            status: "passed",
            createdAt: "2026-11-15T10:02:00.000Z",
            startedAt: "2026-11-15T10:02:00.000Z",
            endedAt: "2026-11-15T10:05:00.000Z",
            steps: [],
          },
          applications: [],
        }),
      ),
      ...jobsOf(() => [
        migration("failed", [
          step("checkout", "passed"),
          step("install", "failed", "ERR_PNPM_FETCH_404 nope@1.0.0"),
        ]),
      ]),
    );
    const screen = await renderApp(editor);
    // The activity menu is there once the jobs are read; the red badge of the migration is not.
    await expect
      .element(branchState(screen).getByRole("button", { name: /^Activité/ }), SOON)
      .toBeVisible();
    await expect
      .element(branchState(screen).getByRole("button", { name: /Migration en échec/ }), SOON)
      .not.toBeInTheDocument();
  });

  it("says what a check or a unique column added may do to the rows there (J23)", async () => {
    resetDrafts();
    const path = "packages/db/migrations/20261215090000_heures/migration.sql";
    worker.use(
      ...jobsOf(() => [
        {
          ...migration("passed", [
            step("checkout", "passed"),
            step("install", "passed"),
            step("generate", "passed"),
            step("commit", "passed", `${path}\nCommit 4f5e6d7c8b9a0f1e2d3c4b5a6f7e8d9c0b1a2f3e\n`),
          ]),
          warnings: [
            { kind: "add_check", path, table: "heures", constraint: "heures_min" },
            {
              kind: "add_unique",
              path,
              table: "heures",
              column: "code",
              constraint: "heures_code_unique",
            },
          ],
        },
      ]),
    );
    const screen = await renderApp(editor);
    const popup = await openBadge(
      screen,
      "Migration de la base commitée : 4f5e6d7, à vérifier",
      MIGRATION,
    );
    const said = popup.getByRole("listitem");
    await expect
      .element(said.nth(0))
      .toHaveTextContent(
        "heures : règle « heures_min » ajoutée : la migration échoue si une ligne de « heures » ne la respecte pas",
      );
    await expect
      .element(said.nth(1))
      .toHaveTextContent(
        "heures.code : rendue sans doublon : la migration échoue si deux lignes de « heures » ont la même valeur",
      );
    // Neither takes a value for the rows: only a column added NOT NULL does.
    expect(popup.getByRole("button", { name: /^Donner une valeur/ }).query()).toBeNull();
  });

  describe("a value for the rows already there (test of 2026-12-14, J33)", () => {
    const path = "packages/db/migrations/20261214120000_reference/migration.sql";
    const statement = 'ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;';
    const withValue = (value: string) =>
      `ALTER TABLE "chantiers" ADD COLUMN "reference" text DEFAULT '${value}' NOT NULL;\n` +
      "--> statement-breakpoint\n" +
      'ALTER TABLE "chantiers" ALTER COLUMN "reference" DROP DEFAULT;\n';
    const committed = () => [
      {
        ...migration("passed", [
          step("checkout", "passed"),
          step("install", "passed"),
          step("generate", "passed"),
          step("commit", "passed", `${path}\nCommit 4f5e6d7c8b9a0f1e2d3c4b5a6f7e8d9c0b1a2f3e\n`),
        ]),
        warnings: [
          { kind: "not_null_without_default", path, table: "chantiers", column: "reference" },
          { kind: "drop_table", path, table: "brouillons" },
        ],
      },
    ];
    /** Writes the value asked for the column in the popover of the badge. */
    async function giveValue(screen: Screen, value: string) {
      const popup = await openBadge(
        screen,
        "Migration de la base commitée : 4f5e6d7, à vérifier",
        MIGRATION,
      );
      // Only a column added NOT NULL takes one.
      expect(popup.getByRole("button", { name: /^Donner une valeur/ }).all()).toHaveLength(1);
      await popup
        .getByRole("button", {
          name: "Donner une valeur aux lignes existantes de chantiers.reference",
        })
        .click();
      const field = popup.getByLabelText("Valeur des lignes existantes de chantiers.reference");
      await expect
        .element(popup.getByRole("button", { name: "Écrire dans la migration" }))
        .toBeDisabled();
      await field.fill(value);
      await popup.getByRole("button", { name: "Écrire dans la migration" }).click();
      return popup;
    }

    it("writes it in the migration as a draft, then opens it", async () => {
      resetDrafts();
      files[path] = `${statement}\n`;
      onTestFinished(() => {
        delete files[path];
      });
      worker.use(...jobsOf(committed));
      const screen = await renderApp(editor);
      await giveValue(screen, "l'atelier");

      await expect.poll(() => screen.router.state.location.search).toEqual({ path });
      expect(saves).toEqual([
        {
          branch: "main",
          path,
          content: withValue("l''atelier"),
          base: HEAD,
          baseSha: SHA,
          previous: null,
        },
      ]);
      await expect.poll(editorText).toContain("DROP DEFAULT");
    });

    it("writes it over the draft of the migration, and says a statement changed by hand", async () => {
      resetDrafts();
      files[path] = "-- written again by hand\n";
      onTestFinished(() => {
        delete files[path];
      });
      serverDrafts.set(path, { content: `-- my note\n${statement}\n` });
      worker.use(...jobsOf(committed));
      const screen = await renderApp(editor);
      await giveValue(screen, "C-0001");
      await expect.poll(() => saves).toHaveLength(1);
      expect(saves[0]).toMatchObject({
        path,
        content: `-- my note\n${withValue("C-0001")}`,
        previous: SAVED_AT,
      });
      await expect.poll(() => screen.router.state.location.search).toEqual({ path });

      // The draft gone, the file of the branch has no such statement any more.
      serverDrafts.delete(path);
      const popup = await giveValue(screen, "C-0002");
      await expect
        .element(
          popup.getByText(
            "La migration n'a plus cette instruction telle que drizzle-kit l'écrit : corrigez-la dans l'éditeur.",
          ),
        )
        .toBeVisible();
      expect(saves).toHaveLength(1);
    });
  });
});
