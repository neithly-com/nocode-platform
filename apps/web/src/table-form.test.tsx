// The form of a table in the editor (gardening test of 2026-12-14, J3): its columns with their type
// in words, whether a row may leave them empty and what they take by default; a column made
// optional or required, taken off, added with the row of « Nouvelle table », or renamed by
// TypeScript with the code that reads it; a column constrained in its popover, as a field of an
// input is (J23). Its code is a switch away. TypeScript is a fake that renames the words of the
// texts it knows.
import "./styles.css";
import { HttpResponse, http, ws } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { ROOT } from "#src/lib/editor/language-server";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

/** Turns an option of a column on, from the « + » of its tags. */
async function addOption(within: Pick<typeof page, "getByRole">, column: string, option: string) {
  await within.getByRole("button", { name: `Ajouter une option à ${column}` }).click(SOON);
  await page.getByRole("menuitem", { name: option }).click(SOON);
}

/** The cross of an option that is on. */
const cross = (within: Pick<typeof page, "getByRole">, column: string, option: string) =>
  within.getByRole("button", { name: `Retirer ${option} de ${column}` });

/** The colour of what deletes, as the page computes it. */
function destructive() {
  const probe = document.body.appendChild(document.createElement("span"));
  probe.className = "text-destructive";
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

const CHANTIERS = "packages/db/src/tables/chantiers.table.ts";
const CLIENTS = "packages/db/src/tables/clients.table.ts";
/** A table whose columns are constrained (J23), one rule of the code among its checks. */
const HEURES = "packages/db/src/tables/heures.table.ts";
/** Code that reads a column of chantiers. */
const REPORT = "apps/api/src/chantiers/report.ts";
const OPENING = "apps/api/src/chantiers/opening.ts";

const files: Record<string, string> = {
  [CHANTIERS]: `import { sql } from "drizzle-orm";
import { boolean, pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "fait"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  urgent: boolean().notNull().default(false),
  statut: chantiersStatutEnum().notNull().default("prévu"),
  client_id: uuid().references(() => clientsTable.id),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`,
  [CLIENTS]: `import { sql } from "drizzle-orm";
import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
});
`,
  [HEURES]: `import { sql } from "drizzle-orm";
import { check, date, numeric, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const heuresTable = snakeCase.table(
  "heures",
  {
    id: uuid().primaryKey().default(sql\`uuidv7()\`),
    heures: numeric({ mode: "number" }).notNull(),
    code: text(),
    jour: date({ mode: "string" }),
    tags: text().array(),
  },
  (table) => [
    check("code_max_length", sql\`char_length(\${table.code}) <= 10\`),
    check("heures_bornees", sql\`\${table.heures} between 0 and 24\`),
  ],
);
`,
  [REPORT]: `import { chantiersTable } from "@repo/db";

export const label = (chantier: typeof chantiersTable.$inferSelect) => chantier.nom;
`,
  [OPENING]: `import { chantiersTable, db } from "@repo/db";

export const open = (nom: string) => db.insert(chantiersTable).values({ urgent: true, nom });
export const take = ({ nom }: typeof chantiersTable.$inferSelect) => nom;
export const copy = (lignes: { nom: string }[]) => db.insert(chantiersTable).values(lignes);
`,
};

const at = (line: number) => ({ from: line * 10, to: line * 10 + 5, line, endLine: line });
const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
  problems: [],
  elements: [
    {
      kind: "table",
      path: CLIENTS,
      at: at(4),
      declaredAs: "clientsTable",
      name: "clients",
      columns: [{ name: "id", type: "uuid", at: at(5), filled: true }],
    },
    {
      kind: "table",
      path: CHANTIERS,
      at: at(8),
      declaredAs: "chantiersTable",
      name: "chantiers",
      columns: [{ name: "id", type: "uuid", at: at(9), filled: true }],
    },
  ],
};

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Message = { id?: number; method?: string; params?: Record<string, unknown> };

/** The places of a word, whole, in a text. */
function occurrences(text: string, word: string): Range[] {
  return text.split("\n").flatMap((line, number) =>
    [...line.matchAll(new RegExp(`\\b${word}\\b`, "g"))].map((match) => ({
      start: { line: number, character: match.index },
      end: { line: number, character: match.index + word.length },
    })),
  );
}

/** The word at a position of a text, and its range. */
function wordAt(text: string, { line, character }: Position) {
  const row = text.split("\n")[line] ?? "";
  for (const match of row.matchAll(/\w+/g)) {
    if (match.index <= character && character <= match.index + match[0].length) {
      return {
        word: match[0],
        range: {
          start: { line, character: match.index },
          end: { line, character: match.index + match[0].length },
        },
      };
    }
  }
  return undefined;
}

const opened = new Map<string, string>();
const textOf = (path: string) => opened.get(path) ?? drafts.get(path) ?? files[path] ?? "";
const uriOf = (path: string) => `${ROOT}${path}`;
/** TypeScript still starting: it does not answer `initialize`. */
let starting = false;
/** What the search of the branch was asked, the files it finds, and whether it stopped early. */
const searched: unknown[] = [];
let readers: string[] = [];
let cut = false;
/** The positions TypeScript was asked to rename at. */
const asked: Position[] = [];

/** TypeScript renames `nom` of chantiers in its file and in the code that reads it. */
const lsp = ws.link("ws://*/api/projects/:projectId/repository/lsp");
const server = lsp.addEventListener("connection", ({ client }) => {
  client.addEventListener("message", (event) => {
    const message = JSON.parse(typeof event.data === "string" ? event.data : "{}") as Message;
    const answer = (result: unknown) =>
      client.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    const params = message.params as {
      textDocument?: { uri: string; text?: string };
      position?: Position;
      contentChanges?: { text: string }[];
      newName?: string;
    };
    const path = params?.textDocument?.uri.slice(ROOT.length) ?? "";
    const word = params?.position && wordAt(textOf(path), params.position);
    switch (message.method) {
      case "initialize":
        if (!starting) answer({ capabilities: { renameProvider: true } });
        break;
      case "textDocument/didOpen":
        opened.set(path, params.textDocument!.text!);
        break;
      case "textDocument/didChange":
        opened.set(path, params.contentChanges!.at(-1)!.text);
        break;
      case "textDocument/didClose":
        opened.delete(path);
        break;
      case "textDocument/prepareRename":
        asked.push(params.position!);
        answer(word?.word === "nom" ? word.range : null);
        break;
      case "textDocument/rename":
        setTimeout(
          () =>
            answer(
              word?.word === "nom"
                ? {
                    changes: Object.fromEntries(
                      // As the real one: in the files open, and what it links to the column only.
                      [CHANTIERS, REPORT]
                        .filter((file) => opened.has(file))
                        .map((file) => [
                          uriOf(file),
                          occurrences(textOf(file), "nom").map((range) => ({
                            range,
                            newText: params.newName,
                          })),
                        ]),
                    ),
                  }
                : null,
            ),
          renameTakes,
        );
        break;
      case "textDocument/diagnostic":
        answer({ kind: "full", items: refusedIn(path) });
        break;
      default:
        if (message.id !== undefined) answer(null);
    }
  });
});

/** What TypeScript refuses in OPENING once `nom` is gone from chantiers, as it says it. */
function refusedIn(path: string) {
  if (path !== OPENING || !opened.has(OPENING) || / nom: text/.test(textOf(CHANTIERS))) return [];
  const lines = textOf(path).split("\n");
  const refuse = (line: number, word: string, code: number) => {
    const character = lines[line]!.lastIndexOf(word);
    return {
      range: { start: { line, character }, end: { line, character: character + word.length } },
      severity: 1,
      code,
    };
  };
  return [
    // A call with several forms, said at its first key.
    ...(lines[2]!.includes("true, nom }") ? [refuse(2, "urgent", 2769)] : []),
    ...(lines[3]!.includes("({ nom }") ? [refuse(3, "nom }", 2339)] : []).map((refused) => ({
      ...refused,
      range: {
        ...refused.range,
        end: { line: 3, character: refused.range.start.character + "nom".length },
      },
    })),
    // Lines of another type: nothing here names the column.
    refuse(4, "lignes", 2769),
  ];
}

/** The drafts the fake API keeps, and the texts the formatter was given after each edit. */
const drafts = new Map<string, string>();
/** The columns each save said were renamed. */
const renames: unknown[] = [];
const formats: string[] = [];
/** While set, the formatter answers once it settles: an edit still on its way. */
let held: Promise<void> | undefined;
/** How long TypeScript takes to answer a rename, in ms. */
let renameTakes = 0;
/** How long the server takes to save a draft, in ms. */
let saveTakes = 0;
let formatRequests = 0;

/** Holds the formatter's answers until the release it gives, or the end of the test. */
function holdFormat() {
  let release = () => {};
  held = new Promise((resolve) => {
    release = resolve;
  });
  onTestFinished(release);
  return () => {
    held = undefined;
    release();
  };
}

beforeEach(() => {
  opened.clear();
  drafts.clear();
  formats.length = 0;
  held = undefined;
  renameTakes = 0;
  saveTakes = 0;
  formatRequests = 0;
  asked.length = 0;
  searched.length = 0;
  renames.length = 0;
  readers = [CHANTIERS, REPORT, "docs/chantiers.md"];
  cut = false;
  starting = false;
});

const draftBody = (path: string, content: string) => ({
  branch: "main",
  path,
  content,
  base: HEAD,
  baseSha: SHA,
  updatedAt: "2026-12-14T10:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  server,
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = drafts.get(path);
    return content === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string; renames?: [] };
    await new Promise((resolve) => setTimeout(resolve, saveTakes));
    drafts.set(body.path, body.content);
    renames.push(...(body.renames ?? []));
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
    drafts.delete(new URL(request.url).searchParams.get("path")!);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    formatRequests += 1;
    await held;
    const body = (await request.json()) as { content: string };
    formats.push(body.content);
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(index)),
  http.post("*/projects/:projectId/repository/search", async ({ request }) => {
    searched.push(await request.json());
    return HttpResponse.json({
      branch: "main",
      head: HEAD,
      files: readers.map((path) => ({ path, draft: drafts.has(path), lines: [] })),
      total: readers.length,
      truncated: cut,
      partial: false,
      timedOut: false,
    });
  }),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path]!;
    return HttpResponse.json({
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

const editor = `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`;

/** Each row of the columns: its name, its type, whether it is optional, what it takes by default. */
const rowsOf = (table: Element) =>
  [...table.querySelectorAll("tbody tr")].map((row) => {
    const [type, optional, fill] = [...row.querySelectorAll("td")];
    return [
      row.querySelector<HTMLInputElement>("th input")?.value,
      type?.textContent,
      optional?.querySelector('[aria-label^="Retirer Facultatif"]') !== null,
      fill?.textContent,
    ];
  });

describe("the form of a table", () => {
  it("opens on its columns: their type in words, whether they are optional, their default", async () => {
    const screen = await renderApp(editor);
    const view = screen.getByRole("group", { name: "Vue de la table" });
    await expect
      .element(view.getByRole("button", { name: "Formulaire" }), SOON)
      .toHaveAttribute("aria-pressed", "true");
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await expect.element(columns, SOON).toBeVisible();
    expect(rowsOf(columns.element())).toEqual([
      ["id", "uuid", false, "automatique"],
      ["nom", "texte", false, ""],
      ["adresse", "texte", true, ""],
      ["urgent", "booléen", false, "Non"],
      ["statut", "liste de choixprévufait", false, "prévu"],
      ["client_id", "→ clients", true, ""],
      ["created_at", "date et heure", false, "maintenant"],
    ]);
    // The key stays to the code: its name and « Facultatif » do not change, it is not taken off.
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne id" }))
      .toBeDisabled();
    // The key has its own tag, that nothing takes off, and no option to add.
    await expect.element(columns.getByText("Clé primaire")).toBeVisible();
    expect(columns.getByRole("button", { name: "Ajouter une option à id" }).query()).toBeNull();
    expect(columns.getByRole("button", { name: "Retirer la colonne id" }).query()).toBeNull();
    await expect
      .element(
        screen.getByText("Renommer une colonne renomme aussi le code qui la lit.", {
          exact: false,
        }),
      )
      .toBeVisible();
  });

  it("offers Ignore letter case on a unique text, written as a uniqueness over lower() (#1284)", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    // Not before it is unique: listed, and said so.
    await columns.getByRole("button", { name: "Ajouter une option à nom" }).click(SOON);
    await expect
      .element(page.getByRole("menuitem", { name: /Ignorer la casse/ }))
      .toHaveAttribute("data-disabled");
    await userEvent.keyboard("{Escape}");
    await addOption(columns, "nom", "Unique");
    await expect.poll(() => formats.at(-1), SOON).toContain("nom: text().notNull().unique(),");
    await addOption(columns, "nom", "Ignorer la casse");
    await expect.poll(() => formats.at(-1), SOON).toContain("lower(");
    expect(formats.at(-1)).not.toContain("nom: text().notNull().unique(),");
    await expect.element(cross(columns, "nom", "Ignorer la casse"), SOON).toBeVisible();
    // The cross of Ignore letter case alone gives back a plain `.unique()`.
    await cross(columns, "nom", "Ignorer la casse").click();
    await expect.poll(() => formats.at(-1), SOON).toContain("nom: text().notNull().unique(),");
    expect(formats.at(-1)).not.toContain("lower(");
    await addOption(columns, "nom", "Ignorer la casse");
    await expect.poll(() => formats.at(-1), SOON).toContain("lower(");
    // Taking Unique off takes the uniqueness that ignores case with it.
    await cross(columns, "nom", "Unique").click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("lower(");
  });

  it("makes a column optional or required, and takes one off", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await addOption(columns, "nom", "Facultatif");
    await expect.poll(() => formats.at(-1), SOON).toContain("  nom: text(),\n");
    await expect.element(cross(columns, "nom", "Facultatif"), SOON).toBeEnabled();

    await cross(columns, "adresse", "Facultatif").click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  adresse: text().notNull(),\n");

    const remove = columns.getByRole("button", { name: "Retirer la colonne urgent" });
    // A red trash, never a cross (docs/dev/interface.md).
    expect(remove.element().querySelector("svg[class*='lucide-trash']")).not.toBeNull();
    expect(getComputedStyle(remove.element()).color).toBe(destructive());
    await remove.click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("urgent");
    // `boolean` goes from the imports with its last column.
    expect(formats.at(-1)).toContain(
      'import { pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";',
    );
    await expect
      .poll(() => rowsOf(columns.element()).map(([name]) => name), SOON)
      .toEqual(["id", "nom", "adresse", "statut", "client_id", "created_at"]);
  });

  it("(#531) writes the display name and the documentation of a table and of a column", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("textbox", { name: "Nom affiché de chantiers" }).fill("Sites");
    await userEvent.keyboard("{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("// @name Sites\nexport const chantiersTable");

    await screen.getByRole("button", { name: "Documentation de nom" }).click();
    await screen
      .getByRole("textbox", { name: "Documentation de nom", exact: true })
      .fill("Shown on quotes.");
    await userEvent.keyboard("{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  // Shown on quotes.\n  nom: text().notNull(),");
  });

  it("refuses to take off a column an old version of a workflow still uses (step 9)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          ...index,
          oldVersionColumns: [
            {
              slug: "close-chantier",
              version: 1,
              path: "apps/api/src/chantiers/workflows/close-chantier.v1.workflow.ts",
              table: "chantiers",
              column: "urgent",
            },
          ],
        }),
      ),
    );
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    const written = formats.length;
    await columns.getByRole("button", { name: "Retirer la colonne urgent" }).click(SOON);

    await expect
      .element(
        screen.getByText(/^La colonne urgent est utilisée par la version 1 de close-chantier/),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(written);
    expect(rowsOf(columns.element()).map(([name]) => name)).toContain("urgent");
  });

  it("adds a column at once, with no second form to describe it first (R23)", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une colonne", exact: true }).click(SOON);
    await expect.poll(() => formats.at(-1), SOON).toContain("  colonne_1: text(),\n  created_at:");
    expect(
      screen.getByRole("button", { name: "Détailler une nouvelle colonne" }).query(),
    ).toBeNull();
    // Retyped in its row, as any other column.
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne colonne_1" }), SOON)
      .toBeVisible();
  });

  it("(#532) adds a uniqueness over two columns, in the third argument of the table", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une unicité ou un index" }).click(SOON);
    // The block is there at once; its columns are picked in a list with a search, as chips.
    const picker = screen.getByRole("combobox", { name: "Colonnes" });
    await picker.click();
    await screen.getByRole("option", { name: "nom", exact: true }).click();
    await screen.getByRole("option", { name: "adresse", exact: true }).click();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("(table) => [\n  unique().on(table.nom, table.adresse),\n]");
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bunique\b[^}]*\} from "drizzle-orm\/pg-core";/);
  });

  it("(#1173) adds a uniqueness over two columns that ignores letter case", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une unicité ou un index" }).click(SOON);
    await screen.getByRole("combobox", { name: "Colonnes" }).click();
    await screen.getByRole("option", { name: "nom", exact: true }).click();
    await screen.getByRole("option", { name: "adresse", exact: true }).click();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("checkbox", { name: "Ignorer la casse" }).click();
    await screen.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'uniqueIndex("chantiers_nom_adresse_lower_unique").on(sql`lower(${table.nom})`, sql`lower(${table.adresse})`),',
      );
    await expect.element(screen.getByText("· sans tenir compte de la casse")).toBeVisible();
  });

  it("(#533) adds a column at once, under a name nobody has, optional text", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une colonne", exact: true }).click(SOON);
    await expect.poll(() => formats.at(-1), SOON).toContain("  colonne_1: text(),\n  created_at:");
  });

  it("(#535) adds a named constraint over the row, typed over value, proposed its columns", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une contrainte sur la ligne" }).click(SOON);
    await screen.getByRole("textbox", { name: "Nom de la contrainte" }).fill("nom_rempli");
    const field = screen.getByRole("textbox", { name: "Expression" });
    await field.fill("value.n");
    await screen.getByRole("option", { name: /^nom/ }).click(SOON);
    await field.fill('value.nom != "" && value.adresse != ""');
    await screen.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("check(\"nom_rempli\", sql`${table.nom} <> '' AND ${table.adresse} <> ''`),");
  });

  it("renames a column and the code that reads it through TypeScript, at its name", async () => {
    // TypeScript says it is ready in the Code view: the form asks it once it is.
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByText("nom devient intitule : 2 occurrences dans 2 fichiers."), SOON)
      .toBeVisible();
    // Asked at the name of the column of chantiers, line 10, not at the one of clients.
    expect(asked[0]).toEqual({ line: 9, character: 2 });
    expect(drafts.get(REPORT)).toContain("chantier.intitule;");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne intitule" }), SOON)
      .toBeVisible();
  });

  /** The form of chantiers, opened once TypeScript is ready, and its column `nom` renamed. */
  const renameNom = async () => {
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    await screen.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await userEvent.keyboard("{Enter}");
    return screen;
  };

  it("adds a column right after a name was typed, while TypeScript still renames (G18)", async () => {
    // The pane shows the renamed text once its draft is saved: a column added in between read the
    // file before the rename and was refused ("The code is still changing"). This test also passes
    // without the queue, as the console here renders at once; the refusal was reproduced in the
    // tool launched in full (G18).
    renameTakes = 20;
    saveTakes = 400;
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await userEvent.keyboard("{Enter}");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await screen.getByRole("button", { name: "Ajouter une colonne", exact: true }).click();

    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  colonne_1: text(),");
    expect(screen.getByText(/Le code change encore/).query()).toBeNull();
  });

  it("adds a column from the click that leaves a name field, which writes its rename (G18)", async () => {
    // The click blurs the field of the name, which starts its rename; the form used to go inactive
    // for the write, so the click fell on a button that had just been disabled and nothing was
    // added, with no message. Found in the tool launched in full: 2 columns out of 4.
    renameTakes = 20;
    saveTakes = 400;
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await screen.getByRole("button", { name: "Ajouter une colonne", exact: true }).click();
    await screen.getByRole("button", { name: "Ajouter une colonne", exact: true }).click();

    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  colonne_1: text(),");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  colonne_2: text(),");
  });

  it("renames what TypeScript refuses after it too, and says what is left to write by hand (L3)", async () => {
    readers = [CHANTIERS, REPORT, OPENING];
    // Its draft is what is renamed, not the file of the branch.
    drafts.set(OPENING, `${files[OPENING]}// draft\n`);
    const screen = await renameNom();

    await expect
      .element(
        screen.getByText(
          "nom devient intitule : 4 occurrences dans 3 fichiers. Il reste 1 endroit à corriger à la main, où TypeScript refuse ce qui lisait nom : apps/api/src/chantiers/opening.ts:5.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(searched).toEqual([
      { branch: "main", query: "nom", caseSensitive: true, wholeWord: true, regex: false },
    ]);
    const written = drafts.get(OPENING)!;
    expect(written).toContain("values({ urgent: true, intitule: nom });");
    expect(written).toContain("({ intitule: nom }: typeof chantiersTable.$inferSelect) => nom;");
    expect(written).toContain("values(lignes);");
    expect(written).toContain("// draft");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    // Said with the draft of the table, and only there: the tool asks nothing at its commit (L4).
    expect(renames).toEqual([{ table: "chantiers", from: "nom", to: "intitule" }]);

    // Not again by the next save: the draft keeps it.
    await addOption(screen, "intitule", "Facultatif");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text(),");
    expect(renames).toHaveLength(1);
  });

  it("says that files may still read the name when the search did not read them all (L3)", async () => {
    cut = true;
    const screen = await renameNom();
    await expect
      .element(
        screen.getByText(
          "nom devient intitule : 2 occurrences dans 2 fichiers. Tous les fichiers n'ont pas été relus : d'autres lisent peut-être encore nom.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
  });

  it("renames a column in its file only while TypeScript does not answer, and says so, rather than putting its name back", async () => {
    starting = true;
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    const name = columns.getByRole("textbox", { name: "Nom de la colonne nom" });
    await name.fill("intitule");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        screen.getByText(
          "nom devient intitule dans ce fichier seulement : TypeScript n'est pas prêt à chercher le code qui le lit.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne intitule" }), SOON)
      .toHaveValue("intitule");
    // Only the table's own file is written: no code that reads it is touched.
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    expect([...drafts.keys()]).toEqual([CHANTIERS]);
    // Échap still puts back what is typed, and writes nothing.
    const again = columns.getByRole("textbox", { name: "Nom de la colonne intitule" });
    await again.fill("autre");
    await userEvent.keyboard("{Escape}");
    await expect.element(again).toHaveValue("intitule");
  });

  it("shows its code from the switch, a choice that stays, and when it is opened at a place", async () => {
    const screen = await renderApp(editor);
    const view = screen.getByRole("group", { name: "Vue de la table" });
    await view.getByRole("button", { name: "Code" }).click(SOON);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain('snakeCase.table("chantiers"');
    expect(screen.getByRole("table", { name: "Colonnes de chantiers" }).query()).toBeNull();
    expect(getPreferences().tableView).toBe("code");
    await screen.unmount();

    const again = await renderApp(`${editor}&line=10&column=3`);
    await expect
      .element(
        again.getByRole("group", { name: "Vue de la table" }).getByRole("button", { name: "Code" }),
        SOON,
      )
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
      .toContain("nom: text().notNull(),");
  });
});

// « Par défaut » was read only: « quantite » at 1, « actif » at Oui had to be written in the code
// (gardening test of 2026-12-15, K9).
describe("the default of a column", () => {
  const fillOf = (table: Element, name: string) =>
    rowsOf(table)
      .find(([column]) => column === name)
      ?.at(-1);

  it("is typed or picked in its cell, changed and taken off (K9, #533)", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Valeur par défaut de nom" }).click(SOON);
    const nom = columns.getByRole("textbox", { name: "Valeur par défaut · nom" });
    await nom.fill("Sans nom");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('  nom: text().notNull().default("Sans nom"),\n');
    await expect.poll(() => fillOf(columns.element(), "nom"), SOON).toBe("Sans nom");
    // Written, the field gives the cell back: the pencil again to change it.
    await columns.getByRole("button", { name: "Valeur par défaut de nom" }).click(SOON);
    await columns.getByRole("textbox", { name: "Valeur par défaut · nom" }).fill("");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("  nom: text().notNull(),\n");
    await expect.poll(() => fillOf(columns.element(), "nom"), SOON).toBe("");

    await columns.getByRole("button", { name: "Valeur par défaut de urgent" }).click();
    await columns.getByRole("combobox", { name: "Valeur" }).selectOptions("Oui");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  urgent: boolean().notNull().default(true),\n");
    await expect.poll(() => fillOf(columns.element(), "urgent"), SOON).toBe("Oui");

    await columns.getByRole("button", { name: "Valeur par défaut de created_at" }).click();
    await expect
      .element(columns.getByRole("combobox", { name: "Valeur" }))
      .toHaveDisplayValue("L'heure de l'écriture");
  });

  it("says under its field what the column would not hold, and leaves code to the code (K9)", async () => {
    const screen = await renderApp(`/projects/boutique/editor?path=${encodeURIComponent(HEURES)}`);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Valeur par défaut de heures" }).click(SOON);
    await columns.getByRole("textbox", { name: "Valeur par défaut · heures" }).fill("beaucoup");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(columns.getByText("La valeur par défaut de heures, beaucoup, n'est pas un nombre."))
      .toBeVisible();
    expect(formats).toEqual([]);
    // The key is made by the database, the list is code: neither has a button.
    for (const name of ["id", "tags"]) {
      expect(
        columns.getByRole("button", { name: `Valeur par défaut de ${name}` }).query(),
      ).toBeNull();
    }
  });
});

// Changing the type of a column did nothing: the form had no way to (#455).
describe("the type of a column", () => {
  it("is picked in its popover, with the values of a list, and written in its chain", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Type de adresse" }).click(SOON);
    const adresse = screen.getByRole("dialog", { name: "Type · adresse" });
    const change = adresse.getByRole("button", { name: "Changer le type" });
    // Its own type is nothing to change.
    await expect.element(change).toBeDisabled();
    await adresse.getByRole("combobox", { name: "Type" }).selectOptions("liste de choix");
    await expect.element(change).toBeDisabled();
    await adresse.getByRole("textbox", { name: "Ajouter une valeur à adresse" }).fill("rue");
    await userEvent.keyboard("{Enter}");
    await change.click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  adresse: chantiersAdresseEnum(),\n");
    expect(formats.at(-1)).toContain(
      'export const chantiersAdresseEnum = pgEnum("chantiers_adresse", ["rue"]);',
    );
    await expect.element(adresse).not.toBeInTheDocument();

    // The key stays the code's.
    expect(columns.getByRole("button", { name: "Type de id" }).query()).toBeNull();
  });

  it("edits the values of a list of choices without changing its type", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Type de statut" }).click(SOON);
    const statut = screen.getByRole("dialog", { name: "Type · statut" });
    const save = statut.getByRole("button", { name: "Enregistrer les valeurs" });
    // Its values as they are: nothing to write.
    await expect.element(save).toBeDisabled();
    await statut.getByRole("textbox", { name: "Ajouter une valeur à statut" }).fill("annulé");
    await userEvent.keyboard("{Enter}");
    await save.click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "fait", "annulé"]);',
      );
  });

  it("keeps the rest of its chain, and drops a default the new type does not mean", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Type de urgent" }).click(SOON);
    const urgent = screen.getByRole("dialog", { name: "Type · urgent" });
    await urgent.getByRole("combobox", { name: "Type" }).selectOptions("entier");
    await urgent.getByRole("button", { name: "Changer le type" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  urgent: integer().notNull(),\n");
  });
});

// At 1440 px the form kept to 48rem: to reach the constraints of a column one scrolled its name out
// of sight (test of 2026-12-15, K7).
describe("the width of the form", () => {
  it("takes the room of the page, and keeps the names in sight when it scrolls all the same (K7)", async () => {
    await page.viewport(1440, 900);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`,
    );
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await expect.element(columns, SOON).toBeVisible();
    const scroller = columns.element().parentElement!;
    expect(scroller.scrollWidth).toBe(scroller.clientWidth);

    // In a narrower window, its rows hold in the card: their buttons are one menu.
    await page.viewport(1100, 900);
    await expect
      .element(columns.getByRole("button", { name: "Actions de nom" }), SOON)
      .toBeVisible();
    await expect.poll(() => scroller.scrollWidth - scroller.clientWidth, SOON).toBe(0);

    // Should a row still be wider than the card (long constraints), scrolled to its end, the last
    // buttons and the names are both in sight.
    scroller.style.maxWidth = "24rem";
    await expect.poll(() => scroller.scrollWidth - scroller.clientWidth, SOON).toBeGreaterThan(40);
    scroller.scrollLeft = scroller.scrollWidth;
    const name = columns.getByRole("textbox", { name: "Nom de la colonne nom" }).element();
    await expect
      .poll(() => name.getBoundingClientRect().left - scroller.getBoundingClientRect().left)
      .toBeGreaterThanOrEqual(0);
    // Above the cells that pass under it, not behind them.
    const at = name.getBoundingClientRect();
    expect(document.elementFromPoint(at.left + 20, at.top + at.height / 2)).toBe(name);
  });
});

const heuresEditor = `/projects/boutique/editor?path=${encodeURIComponent(HEURES)}`;

/** The chips of a column's constraints, in its row. */
const chipsOf = (table: Element, name: string) => {
  const row = [...table.querySelectorAll("tbody tr")].find(
    (each) => each.querySelector<HTMLInputElement>("th input")?.value === name,
  );
  return [...(row?.querySelectorAll("li") ?? [])].map((chip) => chip.textContent);
};

// Gardening test of 2026-12-13, J23: nothing kept the hours of a row from being negative. The
// constraints of a field (G3), on a column, written as checks of its table, which the database
// meets at every write.
describe("the constraints of a column", () => {
  it("bounds a number and makes it unique from its popover, written as checks of its table", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de heures" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · heures" });
    await popover.getByRole("textbox", { name: "Minimum" }).fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_min", sql`${table.heures} >= 0`)');
    await popover.getByRole("textbox", { name: "Multiple de" }).fill("0,25");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_multiple_of", sql`${table.heures} % 0.25 = 0`)');
    // The first Escape is the field's, the second closes the popover.
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.poll(() => popover.query(), SOON).toBeNull();
    await addOption(columns, "heures", "Unique");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('heures: numeric({ mode: "number" }).notNull().unique(),');
    // The check of the code stays as it is, the bound written before too.
    expect(formats.at(-1)).toContain("between 0 and 24");
    expect(formats.at(-1)).toContain('check("heures_min"');
    await expect
      .poll(() => chipsOf(columns.element(), "heures"), SOON)
      .toEqual(["≥ 0", "multiple de 0,25"]);
    await expect.element(cross(columns, "heures", "Unique")).toBeVisible();
  });

  it("hides a column from the console by default, written as privateColumn(…) around it (R52)", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await addOption(columns, "heures", "Privée");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('heures: privateColumn(numeric({ mode: "number" }).notNull()),');
    await expect.poll(() => chipsOf(columns.element(), "heures"), SOON).toEqual([]);
    await expect.element(cross(columns, "heures", "Privée"), SOON).toBeVisible();
  });

  // The first one still on its way when the second is typed: composed from the column before the
  // first, the second keeps it (J24 of a field, on a column).
  it("keeps two bounds typed one after the other", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de heures" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · heures" });
    const release = holdFormat();
    await popover.getByRole("textbox", { name: "Minimum" }).fill("0");
    await popover.getByRole("textbox", { name: "Maximum" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await popover.getByRole("textbox", { name: "Maximum" }).fill("12");
    await userEvent.keyboard("{Tab}");
    release();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_max", sql`${table.heures} <= 12`)');
    expect(formats.at(-1)).toContain('check("heures_min", sql`${table.heures} >= 0`)');
    await expect.poll(() => chipsOf(columns.element(), "heures"), SOON).toEqual(["≥ 0", "≤ 12"]);
  });

  // The first constraint of a table adds `check` to its imports, above its columns: their rows, known
  // by their place in the file, were made again, and what was being typed was lost (gardening test
  // of 2026-12-15, K6).
  it("keeps the popover, and what is typed in it, as the first constraint of a table is written (K6)", async () => {
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`,
    );
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Contraintes de nom" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · nom" });
    await popover.getByRole("textbox", { name: "Longueur min." }).fill("2");
    await userEvent.keyboard("{Tab}");
    await expect.element(popover.getByRole("textbox", { name: "Longueur max." })).toHaveFocus();
    await userEvent.keyboard("8");
    await expect.poll(() => formats.at(-1), SOON).toMatch(/import \{[^}]*\bcheck\b/);
    await expect.poll(() => chipsOf(columns.element(), "nom"), SOON).toEqual(["2 car. min."]);

    await expect.element(popover.getByRole("textbox", { name: "Longueur max." })).toHaveFocus();
    await userEvent.keyboard("0{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("nom_max_length", sql`char_length(${table.nom}) <= 80`)');
    await expect.element(popover).toBeVisible();
  });

  it("offers each column what its type takes, and lists the checks of the code apart", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await expect.element(columns, SOON).toBeVisible();
    // Read from its check: the length of a text.
    expect(chipsOf(columns.element(), "code")).toEqual(["10 car. max."]);
    await columns.getByRole("button", { name: "Contraintes de code" }).click();
    const code = screen.getByRole("dialog", { name: "Contraintes · code" });
    await expect.element(code.getByRole("textbox", { name: "Longueur max." })).toHaveValue("10");
    await expect.element(code.getByRole("textbox", { name: "Motif" })).toBeVisible();
    expect(code.getByRole("textbox", { name: "Minimum" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    await columns.getByRole("button", { name: "Contraintes de jour" }).click();
    const jour = screen.getByRole("dialog", { name: "Contraintes · jour" });
    await expect.element(jour.getByRole("textbox", { name: "Après" })).toBeVisible();
    await expect.element(jour.getByRole("textbox", { name: "Avant" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    // A list counts its elements, and is not « Unique », which a field's list means.
    await columns.getByRole("button", { name: "Contraintes de tags" }).click();
    const tags = screen.getByRole("dialog", { name: "Contraintes · tags" });
    await expect.element(tags.getByRole("textbox", { name: "Éléments min." })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await columns.getByRole("button", { name: "Ajouter une option à tags" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Privée" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Unique" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    // The key stays to the code.
    expect(columns.getByRole("button", { name: "Contraintes de id" }).query()).toBeNull();
    const rules = screen.getByRole("list", { name: "Règles écrites dans le code" });
    await expect
      .element(rules.getByRole("listitem"))
      .toHaveTextContent('check("heures_bornees", sql`${table.heures} between 0 and 24`)');
  });

  it("says under its field what the database cannot take, and writes nothing", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de code" }).click(SOON);
    const code = screen.getByRole("dialog", { name: "Contraintes · code" });
    await code.getByRole("textbox", { name: "Motif" }).fill("/^[A-Z]+$/g");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        code.getByText("Seul le drapeau i (sans tenir compte de la casse) passe dans la base."),
        SOON,
      )
      .toBeVisible();
    expect(formats).toEqual([]);
  });
});
