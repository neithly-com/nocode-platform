import { http } from "msw";
import { expect, it } from "vitest";
import { page } from "vitest/browser";

// The documentation tab of a route of a controller: its Swagger decorators, read from the code.
import { setPreferences } from "#src/lib/preferences";
import { renderApp } from "#src/testing";
import { AT, indexOf, INDEXED, pause, SOON, served, worker } from "#src/visual-edit/fixtures";

// The first screen of a cold start, with other files running: the editor takes seconds to show.
const COLD = { timeout: 20_000 };

const CTRL = "apps/api/src/clients/clients.controller.ts";
const TEXT = `import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiOkResponse, ApiQuery, ApiResponse } from "@nestjs/swagger";
import { type Db, clientsTable } from "@repo/db";

@Controller()
export class ClientsController {
  constructor(private readonly db: Db) {}

  @Get("clients")
  @ApiOperation({ summary: "Lister les clients", description: "Renvoie les clients, triés par nom.\\nParcourez la liste avec \`limit\` et \`offset\`." })
  @ApiQuery({ name: "limit", description: "Nombre de clients par page", required: false })
  @ApiQuery({ name: "offset", description: "Position de départ", required: false })
  @ApiOkResponse({ description: "La liste des clients, sans les colonnes privées", schema: { example: [{ id: "0198f0b2-7c1a-7000-8000-00000000a1b2", name: "Atelier Verrier", email: "contact@verrier.example" }] } })
  @ApiResponse({ status: 400, description: "Une entrée n'est pas valide" })
  async list() {
    return this.db.select().from(clientsTable).orderBy(clientsTable.name);
  }
}
`;
it("shows what a route says of itself for Swagger, in a tab of its own", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  // What the test needs is waited for on screen, not for a time: on a cold start, run with other
  // files, the editor takes longer than any pause chosen here (#1865).
  await page.getByRole("tab", { name: "Documentation" }).click(COLD);
  await expect
    .element(page.getByPlaceholder("Ce que fait la route, en quelques mots"), COLD)
    .toHaveValue("Lister les clients");
  await expect
    .element(page.getByLabelText("Description de limit"), SOON)
    .toHaveValue("Nombre de clients par page");
  await expect
    .element(page.getByLabelText("Description de la réponse 400"), SOON)
    .toHaveValue("Une entrée n'est pas valide");
  await expect.element(page.getByText(/Exemple de réponse 200/), SOON).toBeVisible();
  // The JSON is cut into coloured tokens: its text is read whole.
  expect(document.querySelector("pre")?.textContent).toContain('"name": "Atelier Verrier"');
});

it("writes the summary of a route in its controller", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT.replace(/ {2}@ApiOperation[^\n]*\n/, "");
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await page.getByRole("tab", { name: "Documentation" }).click(COLD);
  const field = page.getByPlaceholder("Ce que fait la route, en quelques mots");
  await field.fill("Lister les clients", SOON);
  (document.activeElement as HTMLElement).blur();
  await expect
    .poll(
      () => [...document.querySelectorAll(".cm-content")].map((node) => node.textContent).join(""),
      SOON,
    )
    .toMatch(/ApiOperation[\s\S]*Lister les clients/);
});

it("shows the description of a route in Markdown, with the bar that writes it", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await page.getByRole("tab", { name: "Documentation" }).click();
  const source = page.getByRole("textbox", { name: "Description", exact: true });
  await source.fill("**Gras**");
  await expect
    .element(page.getByRole("complementary").getByText("Gras", { exact: true }))
    .toBeVisible();
  expect(document.querySelector("aside strong")?.textContent).toBe("Gras");
  await source.fill("un");
  (source.element() as HTMLTextAreaElement).select();
  await page.getByRole("button", { name: "Gras" }).click();
  await expect.element(source).toHaveValue("**un**");
});

const codeOf = () =>
  [...document.querySelectorAll(".cm-content")].map((node) => node.textContent).join("");

it("adds a route to the controller, and takes one out", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
  await page.getByRole("button", { name: "Nouvelle route…" }).click();
  await page.getByRole("button", { name: "Vide" }).click();
  await page.getByLabelText("Chemin").fill("ping");
  await page.getByRole("button", { name: "Créer" }).click();
  await pause(2500);
  expect(codeOf()).toContain('@Get("ping")');
  await page.getByRole("tab", { name: "Réglages" }).click();
  await page.getByRole("button", { name: "Supprimer la route" }).click();
  await page.getByRole("button", { name: "Supprimer", exact: true }).click();
  await pause(2500);
  expect(codeOf()).not.toContain('@Get("clients")');
});

it("adds a block to a route from the menu of its « + », then takes it off", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT.replace(
    "return this.db.select().from(clientsTable).orderBy(clientsTable.name);",
    "return [];",
  );
  worker.use(
    http.get("*/projects/:projectId/repository/index", () =>
      indexOf([
        ...INDEXED,
        {
          kind: "table",
          path: "packages/db/src/tables/clients.table.ts",
          at: AT,
          declaredAs: "clientsTable",
          name: "clients",
          columns: [{ name: "name", type: "text", at: AT }],
        },
      ]),
    ),
  );
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
  // The « + » of a wire shows beside the chosen part.
  await page
    .getByRole("button", { name: /Rendre/ })
    .first()
    .click();
  await pause(500);
  await page
    .getByRole("button", { name: /^Ajouter un bloc/ })
    .first()
    .click();
  await expect.element(page.getByRole("combobox", { name: "Filtrer les blocs" })).toBeVisible();
  // The menu is the workflows' own, minus what needs a durable run.
  await expect.element(page.getByRole("option", { name: "Si", exact: true })).toBeVisible();
  expect(page.getByRole("option", { name: "Attendre un événement" }).query()).toBeNull();
  expect(page.getByRole("option", { name: "Pause" }).query()).toBeNull();
  // A call of an address and a block of code run in a route, as in a workflow.
  await expect.element(page.getByRole("option", { name: /Appel HTTP/ })).toBeVisible();
  await page.getByRole("option", { name: "Lire des lignes" }).click();
  await pause(2500);
  expect(codeOf()).toMatch(/const rows = await this\.db\.select\(\)\.from\(\w+\);/);
  expect(codeOf()).toContain("return rows;");
  // The block shows in the chart: chosen, its drawer is the one of the workflows, and takes it off.
  await page
    .getByRole("button", { name: /Lire des lignes/ })
    .first()
    .click();
  await pause(500);
  await page.getByRole("button", { name: "Supprimer", exact: true }).click();
  await pause(2500);
  expect(codeOf()).not.toContain("const rows");
});

it("documents the inputs and the responses of a route, and shows them as Swagger does", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
  (
    [...document.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.textContent === "Documentation",
    ) as HTMLElement
  ).click();
  await pause(800);
  await expect.element(page.getByLabelText("Aperçu dans Swagger")).toBeVisible();
  await page.getByLabelText("Ajouter une réponse").fill("Aucun client");
  await page.getByLabelText("Statut de la nouvelle réponse").fill("404");
  await page.getByRole("button", { name: "Ajouter la réponse" }).click();
  await pause(2500);
  expect(codeOf()).toContain('@ApiResponse({ status: 404, description: "Aucun client" })');
  await expect
    .element(page.getByLabelText("Aperçu dans Swagger").getByText("Aucun client"))
    .toBeVisible();
  const field = page.getByLabelText("Description de limit");
  await field.fill("Nombre par page");
  (document.activeElement as HTMLElement).blur();
  await pause(2500);
  expect(codeOf()).toContain('description: "Nombre par page"');
});

it("guards the five routes of a table with the access asked, and hides the answer", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  worker.use(
    http.get("*/projects/:projectId/repository/index", () =>
      indexOf([
        ...INDEXED,
        {
          kind: "table",
          path: "packages/db/src/tables/orders.table.ts",
          at: AT,
          declaredAs: "ordersTable",
          name: "orders",
          columns: [{ name: "name", type: "text", at: AT }],
        },
      ]),
    ),
  );
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
  await page.getByRole("button", { name: "Nouvelle route…" }).click();
  await page.getByRole("button", { name: "Les cinq routes" }).click();
  // The answer of five routes is not one choice.
  await expect.element(page.getByLabelText("Réponse")).not.toBeInTheDocument();
  await page.getByLabelText("Table").click();
  await page.getByRole("option").first().click();
  await page.getByLabelText("Accès").selectOptions("Publique");
  await page.getByRole("button", { name: "Créer" }).click();
  await pause(2500);
  expect(codeOf()).toContain('@Post("orders")');
  expect(codeOf()).not.toContain("@ForKey()");
});

it("refuses a public route on a table that holds secrets, and reads without them", async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = TEXT;
  worker.use(
    http.get("*/projects/:projectId/repository/index", () =>
      indexOf([
        ...INDEXED,
        {
          kind: "table",
          path: "packages/db/src/tables/accounts.table.ts",
          at: AT,
          declaredAs: "accountsTable",
          name: "accounts",
          columns: [
            { name: "id", type: "uuid", at: AT, primaryKey: true },
            { name: "email", type: "text", at: AT },
            { name: "passwordHash", type: "text", at: AT, private: true },
          ],
        },
      ]),
    ),
  );
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
  await page.getByRole("button", { name: "Nouvelle route…" }).click();
  await page.getByRole("button", { name: "Les cinq routes" }).click();
  await page.getByLabelText("Table").click();
  await page.getByRole("option", { name: "accounts" }).click();
  // The key guards it unless public is chosen, and public is refused on this table.
  await expect.element(page.getByLabelText("Accès")).toHaveValue("key");
  await page.getByLabelText("Accès").selectOptions("Publique");
  await page.getByRole("button", { name: "Créer" }).click();
  await expect.element(page.getByText(/colonnes secrètes/)).toBeVisible();
  await page.getByLabelText("Accès").selectOptions("Clé de l'API");
  await page.getByRole("button", { name: "Créer" }).click();
  await pause(2500);
  expect(codeOf()).toContain("select({ id: accountsTable.id, email: accountsTable.email })");
  expect(codeOf()).not.toContain("passwordHash");
});
