// The menu of a right click in the explorer (F-deplacer): a new workflow or a new file in the
// folder of the row, its path copied, a file renamed, moved or deleted. A new file is named in a
// field of the tree, under its folder: Enter creates it as a draft, empty, and opens it; Escape
// gives it up. A file is renamed in its row, moved by a dialog or dropped on a folder, and a notice
// undoes it. The imports that name it are named again at its new place.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { pressToDrag } from "#src/lib/ui/press-to-drag";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const ORDER = "apps/api/src/billing/label-order.ts";
const ADDED = "apps/api/src/billing/label-print.ts";
const SCHEMA = "packages/db/src/schema.ts";
const SHIPMENTS = "packages/db/src/tables/shipments.table.ts";

const folder = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "folder" as const,
  size: null,
});
const file = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size: 12,
});
const trees: Record<string, ReturnType<typeof folder | typeof file>[]> = {
  "": [folder("apps"), folder("packages"), file("README.md")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [folder("apps/api/src/billing"), file("apps/api/src/app.module.ts")],
  "apps/api/src/billing": [folder("apps/api/src/billing/pdf"), file(ORDER)],
  "apps/api/src/billing/pdf": [],
  packages: [folder("packages/db")],
  "packages/db": [folder("packages/db/src")],
  "packages/db/src": [folder("packages/db/src/tables"), file(SCHEMA)],
  "packages/db/src/tables": [file(SHIPMENTS)],
};

interface Saved {
  content: string | null;
  base: string;
  baseSha: string | null;
}
/** The drafts of the branch, as the API keeps them. */
const drafts = new Map<string, Saved>();
/** The bodies of the drafts saved together. */
const batches: { path: string; content: string; base: string; baseSha: string | null }[][] = [];
/** The batch is refused as the API refuses a file that is there already. */
let fileExists = false;
/** The bodies of the drafts saved one by one, and the paths of the drafts given up. */
const saves: ({ branch: string; path: string } & Saved)[] = [];
const discards: string[] = [];
/** The executor does not answer a draft saved one by one. */
let saveDown = false;
interface Rewrite {
  path: string;
  content: string;
  base: string;
  baseSha: string | null;
}
/** The bodies of the moves, and the API refusing them as it refuses a path taken. */
const moves: {
  branch: string;
  from: string;
  to: string;
  content?: string;
  rewrites?: Rewrite[];
}[] = [];
let moveTaken = false;
/** The bodies of the deletions, and the executor not answering them. */
const deletions: { branch: string; path: string; rewrites: Rewrite[]; deletes?: string[] }[] = [];
let deleteDown = false;
/** What reached the drafts, in order: a save one by one, or a deletion. */
const writes: ("save" | "delete")[] = [];
/** The text of each file of the branch that is not `export {};`, by its path. */
const texts = new Map<string, string>();
const textOf = (path: string) => texts.get(path) ?? "export {};\n";
/** The bodies of the searches, the search reading only some files, or not answering. */
const searches: { query: string; regex: boolean; caseSensitive: boolean }[] = [];
let searchPartial = false;
let searchDown = false;
/** The paths of the files formatted. */
const formats: string[] = [];
/** A file of the branch, by its path, as the tree has it. */
const onBranch = (path: string) =>
  Object.values(trees)
    .flat()
    .some((entry) => entry.path === path && entry.type === "file");

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  ...draft,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

// Playwright's drag presses and moves at once: no press time, as a drag by a script. The press
// a drag waits for (#474) has its own tests, in explorer-menu.test.tsx.
beforeEach(() => {
  pressToDrag.delay = 0;
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      head: HEAD,
      drafts: [...drafts].map(([path, draft]) => ({
        path,
        kind: draft.content === null ? "deleted" : draft.baseSha === null ? "added" : "modified",
        base: draft.base,
        baseSha: draft.baseSha,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const draft = drafts.get(path);
    return draft === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, draft));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    if (saveDown) {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "The executor is down" },
        { status: 503 },
      );
    }
    const body = (await request.json()) as (typeof saves)[number];
    saves.push(body);
    writes.push("save");
    const { branch: _branch, path, ...draft } = body;
    drafts.set(path, draft);
    return HttpResponse.json(draftBody(path, draft));
  }),
  http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    discards.push(path);
    drafts.delete(path);
    return new HttpResponse(null, { status: 204 });
  }),
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: (typeof batches)[number] };
    batches.push(body.drafts);
    if (fileExists) {
      return HttpResponse.json(
        { statusCode: 409, problem: "file_exists", message: "It is on main already" },
        { status: 409 },
      );
    }
    for (const draft of body.drafts) drafts.set(draft.path, draft);
    return HttpResponse.json({
      drafts: body.drafts.map((draft) => draftBody(draft.path, draft)),
    });
  }),
  // The move as the API makes it: the text of the file, or of its draft, or the one given, to the
  // new path, the old one deleted from the head, or its draft given up when only a draft adds it;
  // the files whose imports it rewrote saved, those back to the branch's text with no draft.
  http.post("*/projects/:projectId/repository/drafts/move", async ({ request }) => {
    const body = (await request.json()) as (typeof moves)[number];
    moves.push(body);
    if (moveTaken) {
      return HttpResponse.json(
        { statusCode: 409, problem: "file_exists", message: "It is on main already" },
        { status: 409 },
      );
    }
    const content =
      body.content ?? (drafts.has(body.from) ? drafts.get(body.from)!.content : textOf(body.from));
    let to: Saved | null = null;
    if (onBranch(body.to) && content === textOf(body.to)) drafts.delete(body.to);
    else {
      to = { content, base: HEAD, baseSha: onBranch(body.to) ? SHA : null };
      drafts.set(body.to, to);
    }
    let from: Saved | null = null;
    if (onBranch(body.from)) {
      from = { content: null, base: HEAD, baseSha: SHA };
      drafts.set(body.from, from);
    } else drafts.delete(body.from);
    const rewritten = (body.rewrites ?? []).map(({ path, ...rewrite }) => {
      if (onBranch(path) && rewrite.content === textOf(path)) {
        drafts.delete(path);
        return { path, draft: null };
      }
      drafts.set(path, rewrite);
      return { path, draft: draftBody(path, rewrite) };
    });
    return HttpResponse.json({
      from: from && draftBody(body.from, from),
      to: to && draftBody(body.to, to),
      rewritten,
    });
  }),
  // The deletion as the API makes it: from the head, or its draft given up when only a draft adds
  // it, and so for each file it empties; the files that listed it saved, those back to the
  // branch's text with no draft.
  http.post("*/projects/:projectId/repository/drafts/delete", async ({ request }) => {
    const body = (await request.json()) as (typeof deletions)[number];
    deletions.push(body);
    writes.push("delete");
    if (deleteDown) {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "The executor is down" },
        { status: 503 },
      );
    }
    const remove = (path: string) => {
      if (!onBranch(path)) {
        drafts.delete(path);
        return null;
      }
      const draft = { content: null, base: HEAD, baseSha: SHA };
      drafts.set(path, draft);
      return draftBody(path, draft);
    };
    const file = remove(body.path);
    const deleted = (body.deletes ?? []).map((path) => ({ path, draft: remove(path) }));
    const rewritten = body.rewrites.map(({ path, ...rewrite }) => {
      if (onBranch(path) && rewrite.content === textOf(path)) {
        drafts.delete(path);
        return { path, draft: null };
      }
      drafts.set(path, rewrite);
      return { path, draft: draftBody(path, rewrite) };
    });
    return HttpResponse.json({ file, rewritten, deleted });
  }),
  // The search as the API makes it, in the drafts in place of their files, line by line.
  http.post("*/projects/:projectId/repository/search", async ({ request }) => {
    const body = (await request.json()) as (typeof searches)[number];
    searches.push(body);
    if (searchDown) {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "The executor is down" },
        { status: 503 },
      );
    }
    const pattern = new RegExp(body.query, body.caseSensitive ? "" : "i");
    const paths = new Set([
      ...Object.values(trees)
        .flat()
        .filter((entry) => entry.type === "file")
        .map((entry) => entry.path),
      ...drafts.keys(),
    ]);
    const files = [...paths].sort().flatMap((path) => {
      const draft = drafts.get(path);
      const text = draft ? draft.content : textOf(path);
      const lines = (text ?? "")
        .split("\n")
        .flatMap((line, index) =>
          pattern.test(line) ? [{ line: index + 1, text: line, offset: 0, ranges: [] }] : [],
        );
      return lines.length === 0 ? [] : [{ path, draft: draft !== undefined, lines }];
    });
    return HttpResponse.json({
      branch: "main",
      head: HEAD,
      files,
      total: files.reduce((total, file) => total + file.lines.length, 0),
      truncated: false,
      partial: searchPartial,
      timedOut: false,
    });
  }),
  // The formatter, which leaves these texts as they are.
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    formats.push(body.path);
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
  ),
  // A folder the branch does not have is not found, as the API says it.
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return trees[path] === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json({ branch: "main", path, entries: trees[path] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const entry = Object.values(trees)
      .flat()
      .find((candidate) => candidate.path === path && candidate.type === "file");
    return entry === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json({
          branch: "main",
          path,
          sha: SHA,
          commit: HEAD,
          size: 12,
          encoding: "utf-8",
          content: textOf(path),
        });
  }),
);

beforeEach(() => {
  drafts.clear();
  batches.length = 0;
  fileExists = false;
  saves.length = 0;
  discards.length = 0;
  saveDown = false;
  moves.length = 0;
  moveTaken = false;
  deletions.length = 0;
  deleteDown = false;
  writes.length = 0;
  texts.clear();
  searches.length = 0;
  searchPartial = false;
  searchDown = false;
  formats.length = 0;
});

const editor = "/projects/boutique/editor";

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** A right click on an element, in its middle, as the pointer makes it. */
function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }),
  );
}

/**
 * Opens the folders down to `billing`, or those named, and the menu of a row of the tree, by its
 * name: the file's name and its marks, while the menu names the file alone.
 */
async function menuOf(screen: Screen, name: string, folders = ["api", "src", "billing"]) {
  const tree = screen.getByRole("tree");
  // `apps` is open from the start.
  for (const step of folders) {
    const row = tree.getByRole("treeitem", { name: step, exact: true });
    await expect.element(row, SOON).toBeVisible();
    if (row.element().getAttribute("aria-expanded") === "false") await row.click();
  }
  const row = tree.getByRole("treeitem", { name, exact: true });
  await expect.element(row, SOON).toBeVisible();
  rightClick(row.element());
  const menu = screen.getByRole("menu", { name: `Actions sur ${name.split(", ")[0]}` });
  await expect.element(menu).toBeVisible();
  return menu;
}

describe("the menu of the explorer", () => {
  it("names a new file in the folder clicked, creates it empty as a draft, and opens it", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    // Their labels, without the key shown beside « Renommer ».
    await expect
      .poll(() =>
        [...menu.element().querySelectorAll('[role="menuitem"]')].map(
          (item) => item.querySelector("span")?.textContent,
        ),
      )
      .toEqual([
        "Nouveau workflow…",
        "Nouvelle route…",
        "Nouvelle fonction…",
        "Nouvel événement…",
        "Nouvelle table…",
        "Nouveau fichier…",
        "Nouveau dossier…",
        "En faire un module…",
        "Renommer",
        "Déplacer vers…",
        "Copier le chemin",
        "Supprimer…",
      ]);
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();

    // A field under the folder, the first of its rows, with the focus.
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    await expect.element(screen.getByText("Entrée pour créer · Échap pour annuler")).toBeVisible();
    const tree = screen.getByRole("tree").element();
    const billing = tree.querySelector('[data-path="apps/api/src/billing"]')!;
    expect(billing.nextElementSibling!.contains(field.element())).toBe(true);

    await userEvent.keyboard("invoice-pdf.ts{Enter}");

    // It opens, added in the tree, its row with the focus the field had.
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "invoice-pdf.ts" }), SOON)
      .toBeVisible();
    const created = screen.getByRole("treeitem", { name: "invoice-pdf.ts, ajouté" });
    await expect.element(created).toHaveFocus();
    expect(field.query()).toBeNull();
    expect(batches).toEqual([
      [{ path: "apps/api/src/billing/invoice-pdf.ts", content: "", base: HEAD, baseSha: null }],
    ]);
  });

  it("folds every folder of the tree with « Tout replier » (#496)", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    const apps = tree.getByRole("treeitem", { name: "apps", exact: true });
    await expect.element(apps, SOON).toHaveAttribute("aria-expanded", "true");
    const fold = screen.getByRole("button", { name: "Tout replier" });

    await fold.click();

    await expect.element(apps).toHaveAttribute("aria-expanded", "false");
    // Nothing left to fold: the button rests.
    await expect.element(fold).toBeDisabled();
  });

  // Over the tree, « + » made a workflow only: a file was behind a right click (test of 2026-12-15,
  // K35).
  it("names a new file from the head of the explorer, in the folder of the file open (K35)", async () => {
    const screen = await renderApp(`${editor}?path=${encodeURIComponent(ORDER)}`);
    const add = screen
      .getByRole("navigation", { name: "Explorateur" })
      .getByRole("button", { name: "Nouveau fichier" });
    await expect.element(add).toBeEnabled();
    await add.click();
    const folder = ORDER.slice(0, ORDER.lastIndexOf("/"));
    const field = screen.getByRole("textbox", { name: `Nom du nouveau fichier dans ${folder}` });
    await expect.element(field).toHaveFocus();

    // Given up, then asked again: the field comes back.
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await add.click();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("invoice-pdf.ts{Enter}");
    await expect
      .poll(() => batches)
      .toEqual([[{ path: `${folder}/invoice-pdf.ts`, content: "", base: HEAD, baseSha: null }]]);
  });

  it("puts the new file in the folder of a file, or at the root under the rows", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    await expect
      .element(
        screen.getByRole("textbox", { name: "Nom du nouveau fichier dans apps/api/src/billing" }),
      )
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");

    // Under the rows: the root of the branch, which has no path to copy.
    // At the foot of the pane, far under the last row: the pointer is on the tree there.
    const tree = screen.getByRole("tree").element();
    const pane = tree.parentElement!.getBoundingClientRect();
    const rows = [...tree.querySelectorAll('[role="treeitem"]')];
    const x = pane.left + 20;
    const y = pane.bottom - 8;
    expect(y).toBeGreaterThan(rows.at(-1)!.getBoundingClientRect().bottom + 100);
    const under = document.elementFromPoint(x, y)!;
    expect(under).toBe(tree);
    under.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: x,
        clientY: y,
      }),
    );
    const root = screen.getByRole("menu", { name: "Actions sur la racine de la branche" });
    await expect.element(root).toBeVisible();
    await expect
      .element(root.getByRole("menuitem", { name: "Copier le chemin" }))
      .toHaveAttribute("aria-disabled", "true");
    await root.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    await expect
      .element(
        screen.getByRole("textbox", {
          name: "Nom du nouveau fichier dans la racine de la branche",
        }),
      )
      .toHaveFocus();
    await userEvent.keyboard("CHANGELOG.md{Enter}");
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "CHANGELOG.md" }), SOON)
      .toBeVisible();
    expect(batches.map((batch) => batch[0]!.path)).toEqual(["CHANGELOG.md"]);
  });

  it("says a name its folder has, or one the repository refuses, and creates nothing", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();

    const refused =
      "Ce nom ne convient pas : ni « \\ », ni « / » au début ou à la fin, ni « . », « .. » ou « .git » entre deux « / ».";
    for (const [name, said] of [
      ["label-order.ts", "Un fichier porte déjà ce nom."],
      ["pdf", "Un dossier porte déjà ce nom."],
      ["label-order.ts/notes.md", "Un fichier porte déjà le nom label-order.ts."],
      ["../escape.ts", refused],
      ["drafts/", refused],
      // As Windows writes a path.
      ["a\\b.ts", refused],
    ] as const) {
      await field.fill(name);
      // Said under the field, and as its description.
      await expect.element(field).toHaveAttribute("aria-invalid", "true");
      await expect.element(field).toHaveAccessibleDescription(said);
      await userEvent.keyboard("{Enter}");
    }
    // In a folder there already, a name is free.
    await field.fill("pdf/invoice.ts");
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await expect
      .element(field)
      .toHaveAccessibleDescription("Entrée pour créer · Échap pour annuler");
    expect(batches).toEqual([]);
  });

  it("gives the field up with Escape, the focus back on its folder, or when left empty", async () => {
    const screen = await renderApp(editor);
    let menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    // Its keys are its own: the arrows move its caret, never the focus in the tree.
    await userEvent.keyboard("notes{ArrowLeft}{Home}{ArrowDown}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("treeitem", { name: "billing", exact: true }))
      .toHaveFocus();

    menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    await expect.element(field).toHaveFocus();
    await screen.getByRole("treeitem", { name: "app.module.ts", exact: true }).click();
    await expect.element(field).not.toBeInTheDocument();
    expect(batches).toEqual([]);
  });

  it("keeps the name and says why when the API refuses it, to change and try again", async () => {
    fileExists = true;
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier…" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("invoice-pdf.ts{Enter}");
    await expect
      .element(
        screen.getByText(
          "Rien n'est créé : Ce fichier existe déjà sur la branche, ou en brouillon.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect.element(field).toHaveValue("invoice-pdf.ts");
    await expect.element(field).toHaveAttribute("aria-invalid", "true");

    fileExists = false;
    await field.fill("invoice.ts");
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "invoice.ts" }), SOON)
      .toBeVisible();
    expect(batches.map((batch) => batch[0]!.path)).toEqual([
      "apps/api/src/billing/invoice-pdf.ts",
      "apps/api/src/billing/invoice.ts",
    ]);
  });

  it("makes a new folder, held by a .gitkeep, open in the tree with the focus", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau dossier…" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau dossier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    await expect
      .element(
        screen.getByText("Entrée crée le dossier, tenu par un .gitkeep · Échap pour annuler"),
      )
      .toBeVisible();

    // A name its folder has: said, and nothing is made.
    await userEvent.keyboard("pdf{Enter}");
    await expect.element(screen.getByText("Un dossier porte déjà ce nom.")).toBeVisible();
    expect(batches).toEqual([]);

    await userEvent.keyboard("{Control>}a{/Control}invoices{Enter}");
    const folderRow = screen.getByRole("treeitem", { name: "invoices", exact: true });
    await expect.element(folderRow, SOON).toHaveFocus();
    await expect.element(folderRow).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByRole("treeitem", { name: ".gitkeep, ajouté", exact: true }), SOON)
      .toBeVisible();
    expect(batches).toEqual([
      [
        {
          path: "apps/api/src/billing/invoices/.gitkeep",
          content: "",
          base: HEAD,
          baseSha: null,
        },
      ],
    ]);
    // It does not open: a .gitkeep has nothing to write.
    expect(screen.router.state.location.search).not.toHaveProperty("path");
  });

  it("shows the folders only drafts make, with what the drafts add in them", async () => {
    drafts.set("apps/api/src/billing/labels/zpl/label.zpl", {
      content: "^XA^XZ\n",
      base: HEAD,
      baseSha: null,
    });
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "labels");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    const labels = screen.getByRole("treeitem", { name: "labels", exact: true });
    await labels.click();
    const zpl = screen.getByRole("treeitem", { name: "zpl", exact: true });
    await expect.element(zpl, SOON).toBeVisible();
    await zpl.click();
    await expect
      .element(screen.getByRole("treeitem", { name: "label.zpl, ajouté", exact: true }), SOON)
      .toBeVisible();
    await expect
      .element(screen.getByText("Ce dossier n'a pas pu se lire."))
      .not.toBeInTheDocument();
  });

  it("opens the dialog of a new workflow in the folder clicked", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "pdf");
    await menu.getByRole("menuitem", { name: "Nouveau workflow…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Dossier" }))
      .toHaveValue("apps/api/src/billing/pdf/");
    await expect.element(dialog.getByRole("textbox", { name: "Nom" })).toHaveFocus();
  });

  // Greyed without a word, and a table offered among the migrations (test of 2026-12-15).
  it("says why an entry is not renamed, moved or deleted, and offers no table among the migrations", async () => {
    const snapshot = "packages/db/migrations/1_a/snapshot.json";
    drafts.set(snapshot, { content: "{}\n", base: HEAD, baseSha: null });
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "snapshot.json, lecture seule, ajouté", [
      "packages",
      "db",
      "migrations",
      "1_a",
    ]);
    const why = menu.getByText(/drizzle-kit/);
    await expect.element(why).toBeVisible();
    for (const name of ["Renommer", "Déplacer vers…", "Supprimer…"]) {
      const item = menu.getByRole("menuitem", { name });
      await expect.element(item).toHaveAttribute("aria-disabled", "true");
      await expect.element(item).toHaveAccessibleDescription(/drizzle-kit/);
    }
    await expect.element(menu.getByRole("menuitem", { name: "Nouveau fichier…" })).toBeVisible();
    await expect
      .element(menu.getByRole("menuitem", { name: "Nouvelle table…" }))
      .not.toBeInTheDocument();
  });

  it("says that a folder is neither renamed nor moved", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await expect
      .element(menu.getByRole("menuitem", { name: "Renommer" }))
      .toHaveAccessibleDescription(
        "Un dossier ne se renomme pas et ne se déplace pas : déplacez ses fichiers.",
      );
    await expect
      .element(menu.getByRole("menuitem", { name: "Supprimer…" }))
      .not.toHaveAttribute("aria-disabled");
  });

  // Offered in the package of the database, where they had no place (test of 2026-12-13, J41).
  it("offers a new workflow, function or event only in the source of an application (J41)", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "src", ["packages", "db"]);
    await expect.element(menu.getByRole("menuitem", { name: "Nouvelle table…" })).toBeVisible();
    for (const name of [
      "Nouveau workflow…",
      "Nouvelle route…",
      "Nouvelle fonction…",
      "Nouvel événement…",
    ]) {
      await expect.element(menu.getByRole("menuitem", { name })).not.toBeInTheDocument();
    }
  });

  it("copies the path of a row, said in the live region", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Copier le chemin" }).click();
    expect(writeText).toHaveBeenCalledWith(ORDER);
    const region = document.querySelector('[role="status"][aria-live="polite"]')!;
    await expect.poll(() => region.textContent).toBe("Chemin copié");
  });

  it("creates nothing on a protected branch, where it still copies a path", async () => {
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
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    for (const name of [
      "Nouveau workflow…",
      "Nouvelle fonction…",
      "Nouvel événement…",
      "Nouvelle table…",
      "Nouveau fichier…",
      "Nouveau dossier…",
      "En faire un module…",
    ]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await expect
      .element(menu.getByRole("menuitem", { name: "Copier le chemin" }))
      .not.toHaveAttribute("aria-disabled");
  });
});

describe("« Supprimer » in the menu of the explorer", () => {
  /** The row of a file, by its name as the tree says it. */
  const row = (screen: Screen, name: string) => screen.getByRole("treeitem", { name, exact: true });

  it("deletes a file as a draft once asked, its row marked, with the focus back on it", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer label-order.ts ?" });
    await expect
      .element(dialog.getByText(/^Il sera supprimé de main au prochain commit\./))
      .toBeVisible();
    await expect.element(dialog.getByText(/modifications/)).not.toBeInTheDocument();
    expect(deletions).toEqual([]);

    await dialog.getByRole("button", { name: "Supprimer" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    // Nothing else lists it: the file alone, which the API deletes from the head.
    expect(deletions).toEqual([{ branch: "main", path: ORDER, rewrites: [] }]);
    expect(saves).toEqual([]);
    expect(drafts.get(ORDER)).toEqual({ content: null, base: HEAD, baseSha: SHA });
    await expect.element(row(screen, "label-order.ts, supprimé"), SOON).toHaveFocus();
  });

  it("closes the file open first, and what was typed in it goes with it", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER}`);
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "label-order.ts" }), SOON)
      .toBeVisible();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toBe("export {};");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("typed");

    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    await screen
      .getByRole("alertdialog", { name: "Supprimer label-order.ts ?" })
      .getByRole("button", { name: "Supprimer" })
      .click();

    await expect.poll(() => screen.router.state.location.search).not.toHaveProperty("path");
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "Éditeur" }), SOON)
      .toBeVisible();
    // The text typed may have been saved before: never after the deletion.
    await expect.poll(() => writes.at(-1), SOON).toBe("delete");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(writes.at(-1)).toBe("delete");
    expect(drafts.get(ORDER)?.content).toBeNull();

    // Opened again, it says it goes at the next commit.
    await row(screen, "label-order.ts, supprimé").click();
    await expect
      .element(screen.getByText("Ce fichier sera supprimé au prochain commit."), SOON)
      .toBeVisible();
  });

  it("gives up a file only a draft adds, saying what it held goes too", async () => {
    drafts.set(ADDED, { content: "export {};\n", base: HEAD, baseSha: null });
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-print.ts, ajouté");
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer label-print.ts ?" });
    await expect
      .element(
        dialog.getByText(
          "Ce fichier n'existe que dans vos changements : il disparaît, avec ce qu'il contient.",
        ),
      )
      .toBeVisible();
    await dialog.getByRole("button", { name: "Supprimer" }).click();

    await expect.poll(() => deletions).toEqual([{ branch: "main", path: ADDED, rewrites: [] }]);
    expect(drafts.has(ADDED)).toBe(false);
    expect(saves).toEqual([]);
    await expect
      .element(screen.getByRole("treeitem", { name: /^label-print\.ts/ }))
      .not.toBeInTheDocument();
    await expect.element(row(screen, "billing"), SOON).toHaveFocus();
  });

  // A workflow created, then its draft given up from the pane, left its import in the module and
  // broke the next build (the owner's test of 2026-12-23).
  describe("giving up the draft of a file only a draft adds", () => {
    const MODULE = "apps/api/src/app.module.ts";
    const module = `import { Module } from "@nestjs/common";

import { LabelOrder } from "./billing/label-order";
import { LabelPrint } from "./billing/label-print";

@Module({
  providers: [
    LabelOrder,
    LabelPrint,
  ],
})
export class AppModule {}
`;
    const without = `import { Module } from "@nestjs/common";

import { LabelOrder } from "./billing/label-order";

@Module({
  providers: [
    LabelOrder,
  ],
})
export class AppModule {}
`;
    const added = { content: "export class LabelPrint {}\n", base: HEAD, baseSha: null };
    const giveUp = async (screen: Screen) => {
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "label-print.ts" }), SOON)
        .toBeVisible();
      await screen.getByRole("button", { name: "Abandonner le brouillon" }).click();
      await screen
        .getByRole("alertdialog")
        .getByRole("button", { name: "Abandonner le brouillon" })
        .click();
    };

    it("takes out of the module what creating the file wrote there, from the pane", async () => {
      texts.set(MODULE, module);
      drafts.set(ADDED, added);
      const screen = await renderApp(`${editor}?path=${ADDED}`);
      await giveUp(screen);

      await expect
        .poll(() => deletions, SOON)
        .toEqual([
          {
            branch: "main",
            path: ADDED,
            rewrites: [{ path: MODULE, content: without, base: HEAD, baseSha: SHA }],
          },
        ]);
      expect(drafts.has(ADDED)).toBe(false);
      expect(drafts.get(MODULE)?.content).toBe(without);
      expect(discards).toEqual([]);
    });

    it("keeps what the person wrote in the module themselves", async () => {
      // A line of their own, saved as a draft of the module before.
      const own = module.replace("export class AppModule {}", "export class AppModule {}\n// mine");
      texts.set(MODULE, module);
      drafts.set(MODULE, { content: own, base: HEAD, baseSha: SHA });
      drafts.set(ADDED, added);
      const screen = await renderApp(`${editor}?path=${ADDED}`);
      await giveUp(screen);

      await expect.poll(() => deletions.length, SOON).toBe(1);
      expect(drafts.get(MODULE)?.content).toBe(without.replace("{}\n", "{}\n// mine\n"));
    });

    it("does the same from Changements, whichever file is open", async () => {
      texts.set(MODULE, module);
      drafts.set(ADDED, added);
      const screen = await renderApp(editor);
      await screen.getByRole("button", { name: /^Changements/ }).click();
      const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
      await dialog.getByRole("button", { name: "Abandonner ce changement" }).click();
      await screen
        .getByRole("alertdialog")
        .getByRole("button", { name: "Abandonner le brouillon" })
        .click();

      await expect
        .poll(() => deletions, SOON)
        .toEqual([
          {
            branch: "main",
            path: ADDED,
            rewrites: [{ path: MODULE, content: without, base: HEAD, baseSha: SHA }],
          },
        ]);
      expect(discards).toEqual([]);
    });

    it("gives up a draft that only moves a file as it is, its imports being the move's", async () => {
      texts.set(MODULE, module);
      drafts.set(ADDED, added);
      // The old path deleted by the same call: a rename.
      drafts.set(ORDER, { content: null, base: HEAD, baseSha: SHA });
      const screen = await renderApp(`${editor}?path=${ADDED}`);
      await giveUp(screen);

      await expect.poll(() => discards, SOON).toEqual([ADDED]);
      expect(deletions).toEqual([]);
    });
  });

  it("says a file modified loses its changes, and keeps it when cancelled", async () => {
    drafts.set(ORDER, { content: "changed\n", base: HEAD, baseSha: SHA });
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts, modifié");
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer label-order.ts ?" });
    await expect
      .element(dialog.getByText("Vos modifications de ce fichier seront perdues."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(deletions).toEqual([]);
    expect(drafts.get(ORDER)?.content).toBe("changed\n");
    await expect.element(row(screen, "label-order.ts, modifié")).toHaveFocus();
  });

  it("keeps the dialog and says why when the API refuses, deleting nothing", async () => {
    deleteDown = true;
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer label-order.ts ?" });
    await dialog.getByRole("button", { name: "Supprimer" }).click();
    await expect
      .element(dialog.getByRole("alert").getByText(/^Rien n'est supprimé : /), SOON)
      .toBeVisible();
    expect(drafts.has(ORDER)).toBe(false);
    await expect.element(dialog.getByRole("button", { name: "Supprimer" })).toBeEnabled();
  });

  it("deletes no file deleted already", async () => {
    drafts.set(ORDER, { content: null, base: HEAD, baseSha: SHA });
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts, supprimé");
    await expect
      .element(menu.getByRole("menuitem", { name: "Supprimer…" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("deletes nothing on a protected branch", async () => {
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
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await expect
      .element(menu.getByRole("menuitem", { name: "Supprimer…" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  // An application made by mistake had to go file by file, 58 of them (test of 2026-12-15, L15).
  describe("on a folder (L15)", () => {
    const MODULE = "apps/api/src/app.module.ts";
    const INVOICE = "apps/api/src/billing/invoice.ts";
    /** The files of the branch, as Ctrl K lists them: the drafts are not among them. */
    const listed = (paths: string[], truncated = false) =>
      worker.use(
        http.get("*/projects/:projectId/repository/files", () =>
          HttpResponse.json({ branch: "main", paths, truncated }),
        ),
      );
    const folderDialog = async (screen: Screen, name: string, folders?: string[]) => {
      const menu = await menuOf(screen, name, folders);
      await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
      return screen.getByRole("alertdialog", { name: `Supprimer le dossier ${name} ?` });
    };

    it("deletes all its files as drafts, and takes them out of what lists them", async () => {
      listed(["README.md", MODULE, ORDER, INVOICE, "apps/api/src/billing-old/kept.ts"]);
      drafts.set(ADDED, { content: "export class LabelPrint {}\n", base: HEAD, baseSha: null });
      texts.set(ORDER, "export class LabelOrder {}\n");
      texts.set(
        MODULE,
        `import { LabelOrder } from "./billing/label-order";
import { LabelPrint } from "./billing/label-print";

@Module({ providers: [LabelOrder, LabelPrint] })
export class AppModule {}
`,
      );
      const screen = await renderApp(editor);
      const dialog = await folderDialog(screen, "billing");
      await expect
        .element(dialog.getByText(/^Ses 3 fichiers seront supprimés de main/), SOON)
        .toBeVisible();
      await expect
        .element(dialog.getByText(/^1 fichier a des changements pas commités/))
        .toBeVisible();
      await expect
        .element(
          dialog.getByRole("region", { name: "Retiré avec lui" }).getByRole("listitem"),
          SOON,
        )
        .toHaveTextContent(`${MODULE} : LabelOrder de ses providers, LabelPrint de ses providers`);
      // One search for the three, not one each.
      expect(searches).toHaveLength(1);
      expect(deletions).toEqual([]);

      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([
        {
          branch: "main",
          path: INVOICE,
          deletes: [ORDER, ADDED],
          rewrites: [expect.objectContaining({ path: MODULE })],
        },
      ]);
      expect(deletions[0]!.rewrites[0]!.content).not.toMatch(/Label/);
      expect(drafts.get(ORDER)?.content).toBeNull();
      expect(drafts.has(ADDED)).toBe(false);
    });

    it("closes the file open in it", async () => {
      listed([ORDER]);
      const screen = await renderApp(`${editor}?path=${ORDER}`);
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "label-order.ts" }), SOON)
        .toBeVisible();
      const dialog = await folderDialog(screen, "billing");
      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.poll(() => screen.router.state.location.search).not.toHaveProperty("path");
      await expect.poll(() => drafts.get(ORDER)?.content, SOON).toBeNull();
    });

    it("says that an application goes with its folder", async () => {
      listed(["apps/api/package.json", MODULE, ORDER]);
      const screen = await renderApp(editor);
      const dialog = await folderDialog(screen, "api", []);
      await expect
        .element(dialog.getByText(/^L'application API principale part avec lui/), SOON)
        .toBeVisible();
      // It is said before the search ends, which would else land in the next test.
      await expect.element(dialog.getByRole("button", { name: "Supprimer" }), SOON).toBeEnabled();
    });

    it.each([
      ["holds migrations", [SHIPMENTS, "packages/db/migrations/1_a/migration.sql"], /migrations/],
      ["has too many files", Array.from({ length: 201 }, (_, n) => `packages/db/${n}.ts`), /200/],
    ])("refuses a folder that %s, and says why", async (_, paths, why) => {
      listed(paths);
      const screen = await renderApp(editor);
      const dialog = await folderDialog(screen, "db", ["packages"]);
      await expect.element(dialog.getByRole("alert"), SOON).toMatchTextContent(why);
      await expect.element(dialog.getByRole("button", { name: "Supprimer" })).toBeDisabled();
      expect(searches).toEqual([]);
    });

    it("says that its files are deleted already, and that they could not be listed", async () => {
      listed([ORDER]);
      drafts.set(ORDER, { content: null, base: HEAD, baseSha: SHA });
      const screen = await renderApp(editor);
      const dialog = await folderDialog(screen, "billing");
      await expect
        .element(dialog.getByText(/^Vos changements suppriment déjà tous ses fichiers/), SOON)
        .toBeVisible();
      await expect.element(dialog.getByRole("button", { name: "Supprimer" })).toBeDisabled();
      await dialog.getByRole("button", { name: "Annuler" }).click();

      worker.use(
        http.get("*/projects/:projectId/repository/files", () =>
          HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "down" },
            { status: 503 },
          ),
        ),
      );
      const again = await folderDialog(screen, "billing");
      await expect
        .element(again.getByText(/^Les fichiers de ce dossier n'ont pas pu être lus/), {
          timeout: 10_000,
        })
        .toBeVisible();
      await expect.element(again.getByRole("button", { name: "Supprimer" })).toBeDisabled();
    });
  });

  describe("with the files that list it", () => {
    const MODULE = "apps/api/src/app.module.ts";
    const order = "export class LabelOrder {}\n";
    const appModule = `import { Module } from "@nestjs/common";

import { LabelOrder } from "./billing/label-order";
import { LabelPrint } from "./billing/label-print";

@Module({
  providers: [
    LabelOrder,
    LabelPrint,
  ],
})
export class AppModule {}
`;
    const appModuleAfter = `import { Module } from "@nestjs/common";

import { LabelPrint } from "./billing/label-print";

@Module({
  providers: [
    LabelPrint,
  ],
})
export class AppModule {}
`;
    const typed = () => document.querySelector(".cm-content")?.textContent;
    const deleteDialog = async (screen: Screen, name = "label-order.ts", folders?: string[]) => {
      const menu = await menuOf(screen, name, folders);
      await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
      return screen.getByRole("alertdialog", { name: `Supprimer ${name} ?` });
    };

    it("says that an application goes with the package.json of its folder", async () => {
      worker.use(
        http.get("*/projects/:projectId/repository/tree", ({ request }) =>
          new URL(request.url).searchParams.get("path") === "apps/api"
            ? HttpResponse.json({
                branch: "main",
                path: "apps/api",
                entries: [...trees["apps/api"]!, file("apps/api/package.json")],
              })
            : undefined,
        ),
      );
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen, "package.json", ["api"]);
      await expect
        .element(dialog.getByText(/^C'est à ce fichier/))
        .toHaveTextContent(
          "C'est à ce fichier que l'outil reconnaît l'application API principale : sans lui, il ne la construit plus et ne la déploie plus depuis main. Le reste de son dossier ne change pas.",
        );
      await expect.element(dialog.getByRole("button", { name: "Supprimer" }), SOON).toBeEnabled();
      await dialog.getByRole("button", { name: "Annuler" }).click();

      const other = await deleteDialog(screen);
      await expect.element(other.getByRole("button", { name: "Supprimer" }), SOON).toBeEnabled();
      expect(other.getByText(/^C'est à ce fichier/).query()).toBeNull();
    });

    it("takes it out of the module that lists it, saved with the deletion, and says so", async () => {
      texts.set(MODULE, appModule);
      texts.set(ORDER, order);
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen);
      await expect
        .element(
          dialog.getByRole("region", { name: "Retiré avec lui" }).getByRole("listitem"),
          SOON,
        )
        .toHaveTextContent(`${MODULE} : LabelOrder de ses providers`);
      await expect
        .element(dialog.getByRole("region", { name: "Encore nommé" }))
        .not.toBeInTheDocument();
      await expect.element(dialog.getByText(/n'ont pas pu être cherchés/)).not.toBeInTheDocument();
      // Found by its name in quotes, the case counting; formatted as the project formats it.
      expect(searches).toEqual([expect.objectContaining({ regex: true, caseSensitive: true })]);
      expect(formats).toEqual([MODULE]);
      expect(deletions).toEqual([]);

      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([
        {
          branch: "main",
          path: ORDER,
          rewrites: [{ path: MODULE, content: appModuleAfter, base: HEAD, baseSha: SHA }],
        },
      ]);
      await expect.element(row(screen, "app.module.ts, modifié"), SOON).toBeVisible();
      await expect.element(row(screen, "label-order.ts, supprimé"), SOON).toHaveFocus();
    });

    // A workflow created with its controller, then deleted, left the controller behind, empty
    // (first pass of the staging test of 2026-12-13).
    it("deletes with it the controller it empties, and takes that out of the module too", async () => {
      const CONTROLLER = "apps/api/src/billing/billing.controller.ts";
      texts.set(
        ORDER,
        'export const labelOrderInput = z.object({});\n\n@Workflow({ slug: "label-order", trigger: { type: "http" } })\nexport class LabelOrderWorkflow {}\n',
      );
      texts.set(
        MODULE,
        `import { Module } from "@nestjs/common";

import { BillingController } from "./billing/billing.controller";
import { LabelOrderWorkflow } from "./billing/label-order";
import { LabelPrint } from "./billing/label-print";

@Module({
  controllers: [BillingController],
  providers: [
    LabelOrderWorkflow,
    LabelPrint,
  ],
})
export class AppModule {}
`,
      );
      // Added by a draft, as creating the workflow adds it.
      drafts.set(CONTROLLER, {
        content: `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { z } from "zod";

import { labelOrderInput, LabelOrderWorkflow } from "./label-order";
import { Workflows } from "../workflows/workflows.module";

@Controller()
export class BillingController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/label-order")
  async labelOrder(@Body({ schema: labelOrderInput }) body: z.output<typeof labelOrderInput>) {
    return this.workflows.run(LabelOrderWorkflow, body);
  }
}
`,
        base: HEAD,
        baseSha: null,
      });
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen);
      await expect
        .element(
          dialog.getByRole("region", { name: "Supprimé avec lui" }).getByRole("listitem"),
          SOON,
        )
        .toHaveTextContent(`${CONTROLLER} : la route labelOrder`);
      await expect
        .element(dialog.getByRole("region", { name: "Retiré avec lui" }).getByRole("listitem"))
        .toHaveTextContent(
          `${MODULE} : LabelOrderWorkflow de ses providers, BillingController de ses controllers`,
        );

      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([
        {
          branch: "main",
          path: ORDER,
          rewrites: [{ path: MODULE, content: appModuleAfter, base: HEAD, baseSha: SHA }],
          deletes: [CONTROLLER],
        },
      ]);
      // A draft only added it: given up, it leaves the tree.
      expect(drafts.has(CONTROLLER)).toBe(false);
      await expect.element(row(screen, "billing.controller.ts, ajouté")).not.toBeInTheDocument();
    });

    it("numbers the lines that still name it in a file it rewrites as that file is now, where they open", async () => {
      // Its import and its provider go with it: two lines above the one that still names it.
      texts.set(MODULE, `${appModule}\nexport const order = new LabelOrder();\n`);
      texts.set(ORDER, order);
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen);
      const line = dialog
        .getByRole("region", { name: "Encore nommé" })
        .getByRole("button", { name: "Ligne 14 export const order = new LabelOrder();" });
      await expect.element(line, SOON).toBeVisible();

      await line.click();
      await expect
        .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
        .toBe("export const order = new LabelOrder();");
      expect(deletions).toEqual([]);
    });

    it("lists the lines that still name it, each opening its file there, and deletes it all the same", async () => {
      const reads = `import { LabelOrder } from "./billing/label-order";

export const order = new LabelOrder();
`;
      texts.set(MODULE, reads);
      texts.set(ORDER, order);
      const screen = await renderApp(editor);
      let dialog = await deleteDialog(screen);
      const named = dialog.getByRole("region", { name: "Encore nommé" });
      await expect.element(named, SOON).toBeVisible();
      await expect
        .element(dialog.getByRole("region", { name: "Retiré avec lui" }))
        .not.toBeInTheDocument();
      await named
        .getByRole("button", { name: "Ligne 3 export const order = new LabelOrder();" })
        .click();
      await expect.element(dialog).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "app.module.ts" }), SOON)
        .toBeVisible();
      expect(screen.router.state.location.search).toMatchObject({ path: MODULE });
      await expect
        .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
        .toBe("export const order = new LabelOrder();");
      // The focus there, not back on the row of the file the dialog was about.
      await expect
        .poll(() => document.activeElement?.classList.contains("cm-content"), SOON)
        .toBe(true);
      expect(deletions).toEqual([]);

      // Deleted all the same, the file that names it as it is.
      dialog = await deleteDialog(screen);
      await expect
        .element(dialog.getByRole("region", { name: "Encore nommé" }), SOON)
        .toBeVisible();
      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([{ branch: "main", path: ORDER, rewrites: [] }]);
      expect(drafts.has(MODULE)).toBe(false);
    });

    it("takes a table out of the schema, says the migration drops it, and lists what reads it", async () => {
      const shipments = 'export const shipmentsTable = snakeCase.table("shipments", {});\n';
      const schema = `// The tables of the project.
export * from "./tables/orders.table";
export * from "./tables/shipments.table";
`;
      const reads = `import { shipmentsTable } from "@repo/db";

export const shipped = db.select().from(shipmentsTable);
`;
      texts.set(SHIPMENTS, shipments);
      texts.set(SCHEMA, schema);
      texts.set(ORDER, reads);
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen, "shipments.table.ts", [
        "packages",
        "db",
        "src",
        "tables",
      ]);
      await expect
        .element(
          dialog.getByRole("region", { name: "Retiré avec lui" }).getByRole("listitem"),
          SOON,
        )
        .toHaveTextContent(`${SCHEMA} : son export de ./tables/shipments.table`);
      await expect
        .element(
          dialog.getByText(
            "Au prochain commit, la migration de la base supprimera sa table, avec ses lignes.",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          dialog.getByRole("region", { name: "Encore nommé" }).getByRole("button", {
            name: "Ligne 3 export const shipped = db.select().from(shipmentsTable);",
          }),
        )
        .toBeVisible();
      // Through the package of the database too, by its name as a word.
      expect(searches.map((search) => search.query)).toContain(String.raw`\b(?:shipmentsTable)\b`);

      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([
        {
          branch: "main",
          path: SHIPMENTS,
          rewrites: [
            {
              path: SCHEMA,
              content: '// The tables of the project.\nexport * from "./tables/orders.table";\n',
              base: HEAD,
              baseSha: SHA,
            },
          ],
        },
      ]);
    });

    it("says when the search does not read every file, and deletes what it found", async () => {
      searchPartial = true;
      texts.set(MODULE, appModule);
      texts.set(ORDER, order);
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen);
      await expect
        .element(
          dialog.getByText(
            "Des fichiers n'ont pas pu être cherchés : d'autres peuvent encore le nommer.",
          ),
          SOON,
        )
        .toBeVisible();
      await expect.element(dialog.getByRole("region", { name: "Retiré avec lui" })).toBeVisible();
      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions[0]!.rewrites.map((rewrite) => rewrite.path)).toEqual([MODULE]);
    });

    it("deletes the file alone when the search does not answer, and says so", async () => {
      searchDown = true;
      texts.set(MODULE, appModule);
      texts.set(ORDER, order);
      const screen = await renderApp(editor);
      const dialog = await deleteDialog(screen);
      await expect
        .element(
          dialog.getByText(
            "Des fichiers n'ont pas pu être cherchés : d'autres peuvent encore le nommer.",
          ),
          SOON,
        )
        .toBeVisible();
      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions).toEqual([{ branch: "main", path: ORDER, rewrites: [] }]);
    });

    it("closes the file open that lists it, what was typed in it kept, and opens it again", async () => {
      texts.set(MODULE, appModule);
      texts.set(ORDER, order);
      const screen = await renderApp(`${editor}?path=${MODULE}`);
      await expect.poll(typed, SOON).toContain("LabelOrder");
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("{Control>}{End}{/Control}// typed");

      const dialog = await deleteDialog(screen);
      await expect
        .element(dialog.getByRole("region", { name: "Retiré avec lui" }), SOON)
        .toBeVisible();
      await dialog.getByRole("button", { name: "Supprimer" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(deletions[0]!.rewrites).toEqual([
        { path: MODULE, content: `${appModuleAfter}// typed`, base: HEAD, baseSha: SHA },
      ]);
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "app.module.ts" }), SOON)
        .toBeVisible();
      expect(screen.router.state.location.search).toMatchObject({ path: MODULE });
      await expect.poll(typed, SOON).not.toContain("LabelOrder");
      expect(typed()).toContain("// typed");
    });

    it("deletes nothing while a file that lists it has a save to try again", async () => {
      texts.set(MODULE, appModule);
      texts.set(ORDER, order);
      saveDown = true;
      const screen = await renderApp(`${editor}?path=${MODULE}`);
      await expect.poll(typed, SOON).toContain("LabelOrder");
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("{Control>}{End}{/Control}// typed");
      await expect.element(screen.getByText(/^Brouillon non enregistré/), SOON).toBeVisible();

      const dialog = await deleteDialog(screen);
      await expect
        .element(
          dialog
            .getByRole("alert")
            .getByText(`Le brouillon de ${MODULE} n'est pas encore enregistré.`),
          SOON,
        )
        .toBeVisible();
      await expect.element(dialog.getByRole("button", { name: "Supprimer" })).toBeDisabled();
      expect(deletions).toEqual([]);
    });
  });
});

describe("« Renommer » and « Déplacer vers… » in the explorer", () => {
  const PDF_ORDER = "apps/api/src/billing/pdf/label-order.ts";
  const RENAMED = "apps/api/src/billing/label-pdf.ts";
  /** The row of a file, by its name as the tree says it. */
  const row = (screen: Screen, name: string) => screen.getByRole("treeitem", { name, exact: true });
  /** Opens the folders down to `billing`, its rows shown. */
  async function openBilling(screen: Screen) {
    const tree = screen.getByRole("tree");
    for (const step of ["api", "src", "billing"]) {
      const folderRow = tree.getByRole("treeitem", { name: step, exact: true });
      await expect.element(folderRow, SOON).toBeVisible();
      if (folderRow.element().getAttribute("aria-expanded") === "false") await folderRow.click();
    }
    await expect.element(row(screen, "label-order.ts"), SOON).toBeVisible();
  }

  it("renames a file in its row with F2, its name selected but its extension", async () => {
    const screen = await renderApp(editor);
    await openBilling(screen);
    row(screen, "label-order.ts").element().focus();
    await userEvent.keyboard("{F2}");

    const field = screen.getByRole("textbox", { name: "Nouveau nom de label-order.ts" });
    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveValue("label-order.ts");
    const input = field.element() as HTMLInputElement;
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, "label-order".length]);
    await expect
      .element(screen.getByText("Entrée pour renommer · Échap pour annuler"))
      .toBeVisible();

    await userEvent.keyboard("label-pdf{Enter}");

    // A draft that moves it: deleted at its old path, added at its new one, its row focused.
    await expect.element(row(screen, "label-pdf.ts, ajouté"), SOON).toHaveFocus();
    await expect.element(row(screen, "label-order.ts, supprimé")).toBeVisible();
    expect(field.query()).toBeNull();
    expect(moves).toEqual([{ branch: "main", from: ORDER, to: RENAMED }]);
    await expect.element(screen.getByText("label-order.ts renommé en label-pdf.ts.")).toBeVisible();
  });

  it("renames from the menu, says a name its folder has, and gives up with Escape", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await expect
      .element(menu.getByRole("menuitem", { name: "Renommer" }))
      .toHaveAttribute("aria-keyshortcuts", "F2");
    await menu.getByRole("menuitem", { name: "Renommer" }).click();
    const field = screen.getByRole("textbox", { name: "Nouveau nom de label-order.ts" });
    await expect.element(field).toHaveFocus();

    // A name its folder has, a folder's: said, and Enter renames nothing.
    await userEvent.keyboard("{Control>}a{/Control}pdf{Enter}");
    await expect.element(screen.getByText("Un dossier porte déjà ce nom.")).toBeVisible();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(moves).toEqual([]);

    await userEvent.keyboard("{Escape}");
    expect(field.query()).toBeNull();
    await expect.element(row(screen, "label-order.ts")).toHaveFocus();

    // Left as it was, Enter gives it up too.
    await userEvent.keyboard("{F2}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(field.query()).toBeNull();
    await expect.element(row(screen, "label-order.ts")).toHaveFocus();
    expect(moves).toEqual([]);
  });

  it("keeps the name and says why when the API refuses it", async () => {
    moveTaken = true;
    const screen = await renderApp(editor);
    await openBilling(screen);
    row(screen, "label-order.ts").element().focus();
    await userEvent.keyboard("{F2}label-pdf{Enter}");
    const field = screen.getByRole("textbox", { name: "Nouveau nom de label-order.ts" });
    await expect
      .element(
        screen.getByText(
          "Rien n'est renommé : Ce fichier existe déjà sur la branche, ou en brouillon.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect.element(field).toHaveValue("label-pdf.ts");
    expect(drafts.size).toBe(0);
  });

  it("undoes a move with « Annuler » in its notice, the file back as it was", async () => {
    const screen = await renderApp(editor);
    await openBilling(screen);
    row(screen, "label-order.ts").element().focus();
    await userEvent.keyboard("{F2}label-pdf{Enter}");
    const notice = screen.getByText("label-order.ts renommé en label-pdf.ts.");
    await expect.element(notice, SOON).toBeVisible();

    await screen.getByRole("button", { name: "Annuler", exact: true }).click();

    // The move the other way: the file at its old path with no draft, as the branch has it.
    await expect.poll(() => moves.at(-1)).toEqual({ branch: "main", from: RENAMED, to: ORDER });
    await expect.element(row(screen, "label-order.ts"), SOON).toHaveFocus();
    await expect
      .element(screen.getByRole("treeitem", { name: /^label-pdf\.ts/ }))
      .not.toBeInTheDocument();
    await expect.element(notice).not.toBeInTheDocument();
    expect(drafts.size).toBe(0);
  });

  it("says when the undoing is refused, and closes the notice", async () => {
    const screen = await renderApp(editor);
    await openBilling(screen);
    row(screen, "label-order.ts").element().focus();
    await userEvent.keyboard("{F2}label-pdf{Enter}");
    await expect
      .element(screen.getByText("label-order.ts renommé en label-pdf.ts."), SOON)
      .toBeVisible();
    moveTaken = true;
    await screen.getByRole("button", { name: "Annuler", exact: true }).click();
    const failed = screen
      .getByRole("alert")
      .getByText(
        "Le déplacement n'est pas annulé : Ce fichier existe déjà sur la branche, ou en brouillon.",
      );
    await expect.element(failed, SOON).toBeVisible();
    await screen.getByRole("button", { name: "Fermer l'avis" }).click();
    await expect.element(failed).not.toBeInTheDocument();
    expect(drafts.get(RENAMED)?.content).toBe("export {};\n");
  });

  it("moves a file to the folder typed in « Déplacer vers… », its new path said", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Déplacer vers…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Déplacer label-order.ts" });
    const folderField = dialog.getByLabelText("Dossier de destination");
    await expect.element(folderField).toHaveValue("apps/api/src/billing");
    await expect.element(dialog.getByText("Le fichier est déjà dans ce dossier.")).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Déplacer" })).toBeDisabled();

    await folderField.fill("apps/api/src/billing/../secret");
    await expect.element(dialog.getByText(/^Ce dossier ne convient pas/)).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Déplacer" })).toBeDisabled();

    // The folders read are offered.
    const offered = [
      ...document.querySelectorAll<HTMLOptionElement>(
        `#${CSS.escape(folderField.element().getAttribute("list")!)} option`,
      ),
    ].map((option) => option.value);
    expect(offered).toContain("apps/api/src/billing/pdf");

    await folderField.fill("apps/api/src/billing/pdf/");
    await expect.element(dialog.getByText(`Nouveau chemin : ${PDF_ORDER}`)).toBeVisible();
    moveTaken = true;
    await dialog.getByRole("button", { name: "Déplacer" }).click();
    await expect
      .element(dialog.getByRole("alert").getByText(/^Rien n'est déplacé : Ce fichier existe/), SOON)
      .toBeVisible();

    moveTaken = false;
    await dialog.getByRole("button", { name: "Déplacer" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(moves.at(-1)).toEqual({ branch: "main", from: ORDER, to: PDF_ORDER });
    // In its new folder, opened, its row with the focus.
    await expect.element(row(screen, "label-order.ts, ajouté"), SOON).toHaveFocus();
    await expect
      .element(screen.getByText("label-order.ts déplacé dans apps/api/src/billing/pdf."))
      .toBeVisible();
  });

  it("moves a file into a folder the branch does not have, shown with it", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Déplacer vers…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Déplacer label-order.ts" });
    await dialog.getByLabelText("Dossier de destination").fill("apps/api/src/billing/archive");
    await dialog.getByRole("button", { name: "Déplacer" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(moves).toEqual([
      { branch: "main", from: ORDER, to: "apps/api/src/billing/archive/label-order.ts" },
    ]);
    // Its new folder, which only the draft makes, is in the tree, open, the file in it.
    await expect
      .element(screen.getByRole("treeitem", { name: "archive", exact: true }), SOON)
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(row(screen, "label-order.ts, ajouté"), SOON).toHaveFocus();
  });

  it("starts a drag only after a press of 200 ms: a click that slips moves nothing (#474)", async () => {
    pressToDrag.delay = 200;
    const screen = await renderApp(editor);
    await openBilling(screen);
    const file = row(screen, "label-order.ts").element();
    const press = () => file.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const drag = () => {
      const event = new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer(),
      });
      file.dispatchEvent(event);
      return event;
    };

    press();
    expect(drag().defaultPrevented).toBe(true);
    await expect.element(row(screen, "label-order.ts")).not.toHaveClass(/opacity-60/);

    press();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(drag().defaultPrevented).toBe(false);
    await expect.element(row(screen, "label-order.ts")).toHaveClass(/opacity-60/);
    file.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    expect(moves).toEqual([]);
  });

  it("moves a file dropped on a folder, or under the rows to the root", async () => {
    const screen = await renderApp(editor);
    await openBilling(screen);
    await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));
    await expect.poll(() => moves, SOON).toEqual([{ branch: "main", from: ORDER, to: PDF_ORDER }]);
    await expect.element(row(screen, "label-order.ts, ajouté"), SOON).toBeVisible();

    // Under the rows, above the notice: the root of the branch.
    const tree = screen.getByRole("tree");
    const top = tree.element().getBoundingClientRect().top;
    const last = [...tree.element().querySelectorAll('[role="treeitem"]')].at(-1)!;
    await userEvent.dragAndDrop(row(screen, "app.module.ts"), tree, {
      targetPosition: { x: 20, y: last.getBoundingClientRect().bottom - top + 24 },
    });
    await expect
      .poll(() => moves.at(-1), SOON)
      .toEqual({ branch: "main", from: "apps/api/src/app.module.ts", to: "app.module.ts" });
    await expect
      .element(screen.getByText("app.module.ts déplacé dans la racine de la branche."))
      .toBeVisible();
  });

  it("moves a file dropped as the tree moves another folder under the pointer", async () => {
    const screen = await renderApp(editor);
    await openBilling(screen);
    const tree = screen.getByRole("tree").element() as HTMLElement;
    const pdf = row(screen, "pdf").element();

    // As the pointer enters the row of pdf, the tree moves down by one row: the drop comes on the
    // row above, that of billing, which the pointer enters without a move.
    const entered: (string | undefined)[] = [];
    tree.addEventListener("dragenter", ({ target }) => {
      const over = (target as Element).closest<HTMLElement>("[data-path]");
      if (over === pdf) tree.style.paddingTop = `${pdf.getBoundingClientRect().height}px`;
      entered.push(over?.dataset.path);
    });
    await userEvent.dragAndDrop(row(screen, "app.module.ts"), row(screen, "pdf"));

    await expect
      .poll(() => moves, SOON)
      .toEqual([
        {
          branch: "main",
          from: "apps/api/src/app.module.ts",
          to: "apps/api/src/billing/app.module.ts",
        },
      ]);
    expect(entered).toEqual(["apps/api/src/billing/pdf", "apps/api/src/billing"]);
  });

  it("says why a file dropped is not moved", async () => {
    moveTaken = true;
    const screen = await renderApp(editor);
    await openBilling(screen);
    await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));
    await expect
      .element(
        screen
          .getByRole("alert")
          .getByText(
            "Rien n'est déplacé : Ce fichier existe déjà sur la branche, ou en brouillon.",
          ),
        SOON,
      )
      .toBeVisible();
    expect(drafts.size).toBe(0);
  });

  it("moves the file open with what was typed in it, and opens it at its new path", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER}`);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toBe("export {};");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("typed");

    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Renommer" }).click();
    await userEvent.keyboard("label-pdf{Enter}");

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "label-pdf.ts" }), SOON)
      .toBeVisible();
    expect(screen.router.state.location.search).toMatchObject({ path: RENAMED });
    // What was typed went first, and moved with the file.
    expect(drafts.get(RENAMED)?.content).toContain("typed");
    expect(drafts.get(ORDER)?.content).toBeNull();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("typed");
  });

  it("renames or moves no folder, and no file deleted", async () => {
    drafts.set(ORDER, { content: null, base: HEAD, baseSha: SHA });
    const screen = await renderApp(editor);
    let menu = await menuOf(screen, "pdf");
    for (const name of ["Renommer", "Déplacer vers…"]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await userEvent.keyboard("{Escape}");
    menu = await menuOf(screen, "label-order.ts, supprimé");
    for (const name of ["Renommer", "Déplacer vers…"]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await userEvent.keyboard("{Escape}");
    row(screen, "label-order.ts, supprimé").element().focus();
    await userEvent.keyboard("{F2}");
    expect(screen.getByRole("textbox").query()).toBeNull();
    expect(row(screen, "label-order.ts, supprimé").element().getAttribute("draggable")).toBeNull();
  });

  it("renames or moves nothing on a protected branch", async () => {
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
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    for (const name of ["Renommer", "Déplacer vers…"]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await userEvent.keyboard("{Escape}");
    row(screen, "label-order.ts").element().focus();
    await userEvent.keyboard("{F2}");
    expect(screen.getByRole("textbox").query()).toBeNull();
    expect(row(screen, "label-order.ts").element().getAttribute("draggable")).toBeNull();
  });

  describe("with the imports it names again", () => {
    const MODULE = "apps/api/src/app.module.ts";
    const imports = {
      module: 'import { LabelOrder } from "./billing/label-order";\n',
      order: 'import { render } from "./pdf/render";\n\nexport const LabelOrder = render;\n',
    };
    const typed = () => document.querySelector(".cm-content")?.textContent;

    it("names it again in the files that import it, and its own imports from its new folder", async () => {
      texts.set(MODULE, imports.module);
      texts.set(ORDER, imports.order);
      const screen = await renderApp(editor);
      await openBilling(screen);
      await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));

      await expect.poll(() => moves, SOON).toHaveLength(1);
      expect(moves[0]).toEqual({
        branch: "main",
        from: ORDER,
        to: PDF_ORDER,
        content: 'import { render } from "./render";\n\nexport const LabelOrder = render;\n',
        rewrites: [
          {
            path: MODULE,
            content: 'import { LabelOrder } from "./billing/pdf/label-order";\n',
            base: HEAD,
            baseSha: SHA,
          },
        ],
      });
      // Found by its name in quotes, the case counting; formatted as the project formats them.
      expect(searches).toEqual([expect.objectContaining({ regex: true, caseSensitive: true })]);
      expect(formats.toSorted()).toEqual([MODULE, PDF_ORDER]);
      await expect
        .element(
          screen.getByText(
            "label-order.ts déplacé dans apps/api/src/billing/pdf. 2 imports réécrits dans 2 fichiers.",
          ),
          SOON,
        )
        .toBeVisible();
      await expect.element(row(screen, "app.module.ts, modifié"), SOON).toBeVisible();

      // « Annuler »: each file back as the branch has it, with no draft.
      await screen.getByRole("button", { name: "Annuler", exact: true }).click();
      await expect.poll(() => moves, SOON).toHaveLength(2);
      expect(moves[1]).toEqual({
        branch: "main",
        from: PDF_ORDER,
        to: ORDER,
        content: imports.order,
        rewrites: [{ path: MODULE, content: imports.module, base: HEAD, baseSha: SHA }],
      });
      await expect.poll(() => drafts.size, SOON).toBe(0);
      await expect.element(row(screen, "app.module.ts"), SOON).toBeVisible();
    });

    it("lists it in the module of its new folder when another module listed it (R20)", async () => {
      const PDF_MODULE = "apps/api/src/billing/pdf/pdf.module.ts";
      texts.set(
        MODULE,
        [
          'import { Module } from "@nestjs/common";',
          'import { LabelOrder } from "./billing/label-order";',
          "",
          "@Module({ providers: [LabelOrder] })",
          "export class AppModule {}",
          "",
        ].join("\n"),
      );
      texts.set(
        PDF_MODULE,
        'import { Module } from "@nestjs/common";\n\n@Module({})\nexport class PdfModule {}\n',
      );
      texts.set(ORDER, imports.order);
      // A module the branch has in the folder it goes to; the tree is put back by the test.
      onTestFinished(() => {
        trees["apps/api/src/billing/pdf"] = [];
      });
      trees["apps/api/src/billing/pdf"] = [file(PDF_MODULE)];
      const screen = await renderApp(editor);
      await openBilling(screen);
      await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));

      await expect.poll(() => moves, SOON).toHaveLength(1);
      const saved = new Map(moves[0]!.rewrites!.map((rewrite) => [rewrite.path, rewrite.content]));
      expect(saved.get(MODULE)).not.toContain("LabelOrder");
      expect(saved.get(PDF_MODULE)).toContain("providers: [LabelOrder]");
      expect(saved.get(PDF_MODULE)).toContain(
        'import { LabelOrder } from "#src/billing/pdf/label-order";',
      );
    });

    it("closes the file open that imports it, what was typed in it named again, and opens it again", async () => {
      texts.set(MODULE, imports.module);
      const screen = await renderApp(`${editor}?path=${MODULE}`);
      await expect.poll(typed, SOON).toContain("LabelOrder");
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("{Control>}{End}{/Control}// typed");

      await openBilling(screen);
      await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));
      await expect.poll(() => moves, SOON).toHaveLength(1);
      expect(moves[0]!.rewrites).toEqual([
        {
          path: MODULE,
          content: 'import { LabelOrder } from "./billing/pdf/label-order";\n// typed',
          base: HEAD,
          baseSha: SHA,
        },
      ]);
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "app.module.ts" }), SOON)
        .toBeVisible();
      expect(screen.router.state.location.search).toMatchObject({ path: MODULE });
      await expect.poll(typed, SOON).toContain("./billing/pdf/label-order");
      expect(typed()).toContain("// typed");
    });

    it("moves it when the search does not read every file, saying imports may be left", async () => {
      searchPartial = true;
      texts.set(MODULE, imports.module);
      const screen = await renderApp(editor);
      await openBilling(screen);
      row(screen, "label-order.ts").element().focus();
      await userEvent.keyboard("{F2}label-pdf{Enter}");
      await expect
        .element(
          screen.getByText(
            "label-order.ts renommé en label-pdf.ts. 1 import réécrit dans 1 fichier. Des fichiers n'ont pas pu être cherchés : des imports peuvent encore nommer l'ancien chemin.",
          ),
          SOON,
        )
        .toBeVisible();
      expect(moves[0]!.rewrites).toEqual([
        {
          path: MODULE,
          content: 'import { LabelOrder } from "./billing/label-pdf";\n',
          base: HEAD,
          baseSha: SHA,
        },
      ]);
    });

    it("moves it when the search does not answer, naming nothing again, and says so", async () => {
      searchDown = true;
      texts.set(MODULE, imports.module);
      const screen = await renderApp(editor);
      await openBilling(screen);
      row(screen, "label-order.ts").element().focus();
      await userEvent.keyboard("{F2}label-pdf{Enter}");
      await expect
        .element(
          screen.getByText(
            "label-order.ts renommé en label-pdf.ts. Des fichiers n'ont pas pu être cherchés : des imports peuvent encore nommer l'ancien chemin.",
          ),
          SOON,
        )
        .toBeVisible();
      expect(moves).toEqual([{ branch: "main", from: ORDER, to: RENAMED }]);
    });

    it("moves nothing while a file that imports it has a save to try again", async () => {
      texts.set(MODULE, imports.module);
      saveDown = true;
      const screen = await renderApp(`${editor}?path=${MODULE}`);
      await expect.poll(typed, SOON).toContain("LabelOrder");
      document.querySelector<HTMLElement>(".cm-content")!.focus();
      await userEvent.keyboard("{Control>}{End}{/Control}// typed");
      await expect.element(screen.getByText(/^Brouillon non enregistré/), SOON).toBeVisible();

      await openBilling(screen);
      await userEvent.dragAndDrop(row(screen, "label-order.ts"), row(screen, "pdf"));
      await expect
        .element(
          screen
            .getByRole("alert")
            .getByText(
              `Rien n'est déplacé : Le brouillon de ${MODULE} n'est pas encore enregistré.`,
            ),
          SOON,
        )
        .toBeVisible();
      expect(moves).toEqual([]);
      // Open again, saying its save still waits.
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "app.module.ts" }), SOON)
        .toBeVisible();
      await expect.element(screen.getByText(/^Brouillon non enregistré/), SOON).toBeVisible();
    });
  });
});
