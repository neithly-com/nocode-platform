// The drawer of a database step (F-tiroirs-donnees).
// The fake API and the texts it serves: fixtures.tsx.
import "../styles.css";
import { http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { getPreferences } from "#src/lib/preferences";
import { pressToDrag } from "#src/lib/ui/press-to-drag";
import { optionsOf, pick } from "#src/testing";
import {
  AT,
  CHARGE_ORDER,
  INDEXED,
  SOON,
  codeIn,
  formats,
  holdFormat,
  indexOf,
  label,
  open,
  saves,
  served,
  worker,
} from "#src/visual-edit/fixtures";

// The writer as it is, each of its functions a spy: a test makes it throw once.
vi.mock("@repo/element-index", { spy: true });

/** A field of a « Champs gardés » block is picked, or taken off again, in the list of its field. */
const pickKept = async (kept: Locator, column: string) => {
  await kept.getByRole("combobox").click();
  await page.getByRole("option", { name: new RegExp(`^${column}`) }).click();
  // The list of a multiple pick stays open (and hides the rest from role queries): close it, by
  // the Escape the list takes for itself, so that the drawer stays.
  await closeList();
  await expect.element(keptChip(kept, column), SOON).toBeVisible();
};
/** Closes the list of a field if it opens (it may open a moment after a chip was taken off). */
const closeList = async () => {
  await expect
    .poll(() => page.getByRole("listbox").query() !== null, { timeout: 1500 })
    .toBe(true)
    .catch(() => undefined);
  if (page.getByRole("listbox").query()) await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
};
const keptChip = (kept: Locator, column: string) =>
  kept.getByRole("button", { name: `Retirer ${column}`, exact: true });

describe("the drawer of a database step (F-tiroirs-donnees)", () => {
  // Playwright presses and moves at once: a drag starts with no delay, as the explorer tests do.
  beforeEach(() => {
    pressToDrag.delay = 0;
  });

  /** A workflow that reads an order, then marks it, in plain Drizzle as the generator writes it. */
  const STOCK = `import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { Step, WorkflowError } from "@repo/workflow";
import { eq } from "drizzle-orm";

import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({
  slug: "charge-order",
  name: "Débiter une commande",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/charge" },
})
export class ChargeOrderWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: { order_id: string }) {
    const order = await this.order(input.order_id);
    await this.mark(order.id);
  }

  @Step()
  async order(orderId: string) {
    const [orderRow] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!orderRow) {
      throw new WorkflowError(404, "Unknown order");
    }
    return orderRow;
  }

  @Step({ transactional: true })
  async mark(orderId: string) {
    await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));
  }
}
`;
  /** The table of the orders, as the index of the branch knows it. */
  const ORDERS = {
    kind: "table",
    path: "packages/db/src/tables/orders.table.ts",
    at: AT,
    declaredAs: "ordersTable",
    name: "orders",
    columns: Object.entries({ id: "uuid", status: "text", total_cents: "integer" }).map(
      ([name, type]) => ({ name, type, at: AT }),
    ),
  };

  beforeEach(() => {
    served.chargeOrder = STOCK;
    worker.use(
      http.get("*/projects/:projectId/repository/index", () => indexOf([...INDEXED, ORDERS])),
    );
  });

  // The grip was a column of its own, which pushed everything under the first line to its right
  // (24 Dec): it sits on the first line, and the value keeps the left edge of the row.
  it("keeps the value of a condition at the left edge of its grip", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const value = where.getByRole("group", { name: "id =", exact: true });
    await expect.element(value).toBeVisible();
    const grip = where.getByLabelText("Glisser pour déplacer").first().element();
    const row = grip.closest("[data-condition]")!.getBoundingClientRect();
    const box = value.element().getBoundingClientRect();
    expect(Math.abs(box.left - grip.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
    // The whole inner width of the row, 8 px of padding and 1 of border each side.
    expect(row.right - box.right).toBeLessThanOrEqual(10);
  });

  it("shows a read's table and conditions, and writes a condition added and taken off, with its operators", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    // Named as the index knows it, not by the name the file imports; picked first, across the
    // drawer (feedback p. 16).
    const table = drawer.getByRole("combobox", { name: "Table" });
    await expect.element(table).toHaveDisplayValue("orders");
    expect(drawer.element().querySelector("input, select, textarea")).toBe(table.element());
    const across = drawer.getByRole("region", { name: "Où" }).element().getBoundingClientRect();
    expect(table.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(across.width - 1);
    const where = drawer.getByRole("region", { name: "Où" });
    const id = where.getByRole("group", { name: "id =", exact: true });
    await expect.element(id.getByRole("combobox")).toHaveValue("orderId");
    // (#517) The column and the comparison of a condition are named for a screen reader, with no
    // label drawn above them.
    const labels = [...document.querySelectorAll("[data-condition='0'] label")].filter((label) =>
      ["Colonne", "Comparaison"].includes(label.textContent ?? ""),
    );
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(labels.every((label) => label.classList.contains("sr-only"))).toBe(true);
    // The column takes the room the comparison leaves, instead of being as narrow as its value.
    const widthOf = (name: string) =>
      where.getByRole("combobox", { name }).first().element().getBoundingClientRect().width;
    expect(widthOf("Colonne")).toBeGreaterThan(widthOf("Comparaison"));

    // Given its column and its comparison first, among those of its table, then its value.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "total_cents");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("≥");
    expect(served.formatRequests).toBe(0);
    const total = where.getByRole("group", { name: "total_cents ≥", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("textbox").fill("100");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), gte(ordersTable.total_cents, 100)))");
    expect(formats.at(-1)).toContain('import { and, eq, gte } from "drizzle-orm";');
    await expect
      .element(where.getByRole("group", { name: "total_cents ≥", exact: true }), SOON)
      .toBeVisible();

    // `eq` stays imported: the update below still reads it.
    await where.getByRole("button", { name: "Retirer la condition sur id" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(gte(ordersTable.total_cents, 100))");
    expect(formats.at(-1)).toContain('import { eq, gte } from "drizzle-orm";');
    await expect
      .poll(() => saves.at(-1), SOON)
      .toContain(".where(gte(ordersTable.total_cents, 100))");
    expect(formats).toHaveLength(2);
  });

  it("offers the input of run in a step's query, and passes it to the step once picked (J13)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const id = drawer
      .getByRole("region", { name: "Où" })
      .getByRole("group", { name: "id =", exact: true });
    // The method of the step sees `orderId` alone; run has its input and the order read before.
    const field = id.getByRole("combobox");
    await field.fill("ord");
    await expect
      .element(screen.getByRole("option", { name: /^order ligne de orders/ }))
      .toBeVisible();
    await field.fill("inp");
    await expect.element(screen.getByRole("option", { name: /^input/ })).toBeVisible();
    // Its fields come from the schema of its input, which this workflow has none of: typed.
    await field.fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(eq(ordersTable.id, input.order_id))");
    expect(formats.at(-1)).toContain("    await this.mark(order.id, input);\n");
    expect(formats.at(-1)).toContain(
      "  async mark(orderId: string, input: { order_id: string }) {\n",
    );
  });

  it("opens the names on a click, the fields of a route's input with their types, and none of the code's own (K13)", async () => {
    served.chargeOrder = STOCK.replace(
      "@Workflow({",
      `const LIMIT = 100;
const chargeInput = z.object({ id: z.uuid(), due: z.iso.date() });
type Input = z.output<typeof chargeInput>;

@Workflow({`,
    )
      .replace('path: "/charge" },\n', 'path: "/charge" },\n  input: chargeInput,\n')
      .replace('import { eq } from "drizzle-orm";', '$&\nimport { z } from "zod";')
      .replace("input: { order_id: string }", "input: Input");
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const field = drawer
      .getByRole("region", { name: "Où" })
      .getByRole("group", { name: "id =", exact: true })
      .getByRole("combobox");
    // A value is there already: a click shows the others, not that one alone.
    await expect.element(field).toHaveValue("orderId");
    await field.click();
    const options = () =>
      screen
        .getByRole("listbox")
        .getByRole("option")
        .elements()
        .map((option) => [...option.children].map((part) => part.textContent).join(" "));
    // The names alone: the fields of `input` are under its chevron, shut (R2).
    await expect
      .poll(options)
      .toEqual(["orderId string", "input Input", "order ligne de orders", "LIMIT"]);
    await screen
      .getByRole("option", { name: /^input/ })
      .getByRole("button", { name: "Afficher les champs de input" })
      .click();
    await expect
      .poll(options)
      .toEqual([
        "orderId string",
        "input Input",
        "input.id uuid",
        "input.due date",
        "order ligne de orders",
        "LIMIT",
      ]);
    await screen.getByRole("option", { name: /^input\.id/ }).click();
    // The step did not take the input: it is passed with the value.
    await expect.poll(() => formats.at(-1), SOON).toContain(".where(eq(ordersTable.id, input.id))");
    expect(formats.at(-1)).toContain("async mark(orderId: string, input: Input)");
  });

  it("changes the table of a step for another of the project, and refuses one without its columns", async () => {
    const table = (name: string, columns: string[]) => ({
      ...ORDERS,
      path: `packages/db/src/tables/${name}.table.ts`,
      declaredAs: `${name}Table`,
      name,
      columns: columns.map((column) => ({ name: column, type: "text", at: AT })),
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          ORDERS,
          table("products", ["id", "name", "stock"]),
          table("invoices", ["id", "status", "total_cents"]),
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const choice = drawer.getByRole("combobox", { name: "Table" });
    await expect.element(choice).toHaveValue("orders");
    // The update writes `status`, which products does not have: nothing is written.
    await pick(choice, "products");
    await expect
      .element(
        drawer.getByText(
          "La table products n'a pas la colonne status : retirez-la d'abord de l'étape.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(0);

    await pick(choice, "invoices");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await this.db.update(invoicesTable).set({ status: "paid" }).where(eq(invoicesTable.id, orderId));',
      );
    // The read still names orders: both are imported.
    expect(formats.at(-1)).toContain(
      'import { type Db, invoicesTable, ordersTable } from "@repo/db";',
    );
    expect(formats).toHaveLength(1);
    await expect.element(choice, SOON).toHaveValue("invoices");
  });

  // The arrows of the list only move over its rows: the step keeps its table until a row is
  // picked, with Entrée, and the field keeps the focus (J17, then #942).
  it("writes a table reached with the arrows once a row is picked, the field still focused (J17)", async () => {
    const table = (name: string) => ({
      ...ORDERS,
      path: `packages/db/src/tables/${name}.table.ts`,
      declaredAs: `${name}Table`,
      name,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([...INDEXED, table("invoices"), ORDERS, table("payments")]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const choice = drawer.getByRole("combobox", { name: "Table" });
    await choice.click();
    // Up to invoices, then down past orders to payments: only the row picked is written.
    await userEvent.keyboard("{ArrowUp}{ArrowDown}{ArrowDown}");
    expect(served.formatRequests).toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(choice).toHaveValue("payments");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await this.db.update(paymentsTable).set({ status: "paid" }).where(eq(paymentsTable.id, orderId));',
      );
    expect(formats).toHaveLength(1);
    await expect
      .element(screen.getByRole("button", { name: /^mark Mettre à jour payments/ }), SOON)
      .toBeVisible();
    await expect.element(choice).toHaveFocus();
    await expect.element(choice).toHaveValue("payments");

    // Left once written: nothing more is written.
    await userEvent.keyboard("{Tab}");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(formats).toHaveLength(1);
  });

  it("writes the columns of an update, and makes it fail when it changes no row", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    await expect
      .element(
        drawer.getByText("En transaction : ses écritures et ses émissions partent ensemble."),
      )
      .toBeVisible();
    // Its last condition stays: without it, the update would change every row of its table.
    const where = drawer.getByRole("region", { name: "Où" });
    await expect.element(where.getByRole("group", { name: "id =", exact: true })).toBeVisible();
    expect(where.getByRole("button", { name: "Retirer la condition sur id" }).query()).toBeNull();

    const values = drawer.getByRole("region", { name: "Valeurs" });
    await values
      .getByRole("group", { name: "status", exact: true })
      .getByRole("textbox")
      .fill("shipped");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('.set({ status: "shipped" })');
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    // Among the columns of its table that it does not write yet.
    const column = values.getByRole("combobox", { name: "Colonne" });
    await expect.element(column).toHaveValue("");
    await column.fill("t");
    expect(screen.getByRole("option", { name: "status" }).query()).toBeNull();
    await screen.getByRole("option", { name: "total_cents" }).click();
    const total = values.getByRole("group", { name: "total_cents", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("textbox").fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.set({ status: "shipped", total_cents: 0 })');

    // To fail, it names the rows it changed: the check reads them.
    const noRow = drawer.getByRole("group", { name: "Si aucune ligne n'est changée" });
    await noRow.getByRole("button", { name: "Échouer" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    const rows = await this.db.update(ordersTable)");
    // With a message in French, which the client of the route reads: the engine's own is in
    // English (test of 2026-12-13, J20).
    expect(formats.at(-1)).toContain(
      '.where(eq(ordersTable.id, orderId)).returning();\n    if (rows.length === 0) {\n      throw new WorkflowError(404, "Aucune ligne de orders n\'a été changée.");\n    }',
    );
    await expect
      .element(drawer.getByRole("textbox", { name: "Message" }), SOON)
      .toHaveValue("Aucune ligne de orders n'a été changée.");
    await drawer.getByRole("textbox", { name: "Message" }).fill("Already shipped");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('throw new WorkflowError(404, "Already shipped");');

    await noRow.getByRole("button", { name: "Continuer", exact: true }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("rows.length");
    expect(formats.at(-1)).toContain("    await this.db.update(ordersTable)");
    expect(formats).toHaveLength(5);
  });

  // The column of a new value started on `id`, a name typed went after it (`idtotal`), its list
  // opened only with the down arrow, and the code took a column its table does not have (test of
  // 2026-12-13).
  // The column first, chosen in a menu open as soon as a value is added (feedback PDF p. 18, #521).
  it("opens the columns to choose as soon as a value is added, and refuses one its table does not have", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const values = drawer.getByRole("region", { name: "Valeurs" });
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    const column = values.getByRole("combobox", { name: "Colonne" });
    await expect.element(column).toHaveFocus();
    await expect.element(column).toHaveValue("");
    await expect
      .poll(() =>
        screen
          .getByRole("listbox")
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["id", "total_cents"]);

    await column.fill("totl");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(values.getByText("La table orders n'a pas la colonne totl."))
      .toBeVisible();
    // Refused when it is chosen: no row to give it a value.
    expect(values.getByRole("group", { name: "totl", exact: true }).query()).toBeNull();
    expect(formats).toHaveLength(0);
  });

  // An insert said the other columns took their default, of one not null with none too: only
  // TypeScript failed, in the Code view (test of 2026-12-13).
  it("says which columns an insert must give and has no value for, and offers them first", async () => {
    served.chargeOrder = STOCK.replace(
      'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      'await this.db.insert(ordersTable).values({ status: "paid" });',
    );
    const column = (name: string, more: object = {}) => ({ name, type: "text", at: AT, ...more });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", { filled: true }),
              column("client", { required: true }),
              column("status", { filled: true }),
              column("note"),
              column("total_cents", { required: true }),
              column("created_at", { filled: true }),
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Insérer une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Insérer une ligne" });
    const values = drawer.getByRole("region", { name: "Valeurs" });
    await expect
      .element(values)
      .toMatchTextContent("Les autres colonnes prennent leur valeur par défaut, ou null.");
    // The step wears a mark that names each of them, since TypeScript names the first one only.
    await expect
      .element(
        screen.getByRole("img", {
          name: "Erreur : Colonnes obligatoires sans valeur : client, total_cents. Ouvrez l'étape pour les remplir.",
        }),
      )
      .toBeVisible();
    // The columns it must give and does not are said in a block of their own, as loud as a dialog's.
    const missing = drawer.getByRole("alert");
    await expect.element(missing).toMatchTextContent(/2 colonnes obligatoires sans valeur/);
    await expect
      .element(missing.getByRole("list", { name: "Les colonnes obligatoires" }))
      .toMatchTextContent("clienttotal_cents");

    // Those it must give first, then the others; those the database fills apart, last.
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    await values.getByRole("combobox", { name: "Colonne" }).click();
    await expect
      .poll(() =>
        screen
          .getByRole("listbox")
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["clientobligatoire", "total_centsobligatoire", "note", "id", "created_at"]);
    await expect.element(screen.getByText("Remplies par la base")).toBeVisible();
    await screen.getByRole("option", { name: /^client/ }).click();
    const client = values.getByRole("group", { name: "client", exact: true });
    await client.getByRole("button", { name: "Valeur fixe" }).click();
    await client.getByRole("textbox").fill("Ada");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.values({ status: "paid", client: "Ada" })');
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toMatchTextContent(/1 colonne obligatoire sans valeur.*total_cents/);
  });

  it("adds every required column the row lacks to the form with one button", async () => {
    served.chargeOrder = STOCK.replace(
      'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      'await this.db.insert(ordersTable).values({ status: "paid" });',
    );
    const column = (name: string, more: object = {}) => ({ name, type: "text", at: AT, ...more });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", { filled: true }),
              column("client", { required: true }),
              column("total_cents", { required: true }),
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Insérer une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Insérer une ligne" });
    await drawer.getByRole("button", { name: "Ajouter ces 2 valeurs" }).click();
    // Each column gets an empty row, marked as required, with its message; nothing is written, since
    // a column with no value cannot be (an `undefined` hid what was left to fill).
    const values = drawer.getByRole("region", { name: "Valeurs" });
    const client = values.getByRole("group", { name: "client Obligatoire", exact: true });
    await expect.element(client).toBeVisible();
    await expect.element(client).toMatchTextContent(/Obligatoire.*Pas encore de valeur/);
    await expect
      .element(values.getByRole("group", { name: "total_cents Obligatoire", exact: true }))
      .toBeVisible();
    expect(formats).toHaveLength(0);
    // The block stays, and says to fill the rows instead of offering the button again.
    await expect.element(drawer.getByRole("alert")).toMatchTextContent(/Choisissez la valeur/);
    expect(drawer.getByRole("button", { name: /^Ajouter ces/ }).query()).toBeNull();
    // A value chosen writes that column only; the block then lists the other.
    await client.getByRole("button", { name: "Valeur fixe" }).click();
    await client.getByRole("textbox").fill("Ada");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('client: "Ada"');
    expect(formats.at(-1)).not.toContain("undefined");
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toMatchTextContent(/1 colonne obligatoire sans valeur.*total_cents/);
  });

  it("gives a value of a column its own control, as its table types it: a value of its list, yes or no, a Date, a number (P15)", async () => {
    const column = (name: string, type: string, more: object = {}) => ({
      name,
      type,
      at: AT,
      ...more,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status", "text", { values: ["new", "paid", "shipped"] }),
              column("total_cents", "integer"),
              column("paid", "boolean"),
              column("shipped_at", "timestamp"),
            ],
          },
        ]),
      ),
    );
    const optionsOf = (choice: Locator) => () =>
      [...choice.element().querySelectorAll("option")].map((option) => option.text);
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const values = drawer.getByRole("region", { name: "Valeurs" });

    // A value of the list shows in it, and another picked is written.
    const status = values
      .getByRole("group", { name: "status", exact: true })
      .getByRole("combobox", { name: "status", exact: true });
    await expect.element(status).toHaveValue("paid");
    await expect.poll(optionsOf(status)).toEqual(["new", "paid", "shipped"]);
    await status.selectOptions("shipped");
    await expect.poll(() => formats.at(-1), SOON).toContain('.set({ status: "shipped" })');

    // Added, a yes or no opens as one.
    const add = async (name: string) => {
      await values.getByRole("button", { name: "Ajouter une valeur" }).click();
      await values.getByRole("combobox", { name: "Colonne" }).fill(name);
      await screen.getByRole("option", { name, exact: true }).click();
      return values.getByRole("group", { name, exact: true });
    };
    const paid = await add("paid");
    await expect
      .element(paid.getByRole("combobox", { name: "paid : son type" }))
      .toHaveValue("boolean");
    await paid.getByRole("button", { name: "Oui" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.set({ status: "shipped", paid: true })');

    // A timestamp is a Date: a moment typed in UTC, written new Date("…Z"), read back in its field.
    const shipped = await add("shipped_at");
    await expect
      .element(shipped.getByRole("combobox", { name: "shipped_at : son type" }))
      .toHaveValue("moment");
    const moment = shipped.getByRole("textbox", { name: "shipped_at", exact: true });
    await expect.element(moment).toHaveAttribute("type", "datetime-local");
    await moment.fill("2026-12-09T18:05");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('paid: true, shipped_at: new Date("2026-12-09T18:05:00Z") })');
    await expect
      .element(
        values
          .getByRole("group", { name: "shipped_at", exact: true })
          .getByRole("textbox", { name: "shipped_at", exact: true }),
        SOON,
      )
      .toHaveValue("2026-12-09T18:05");

    // A number has no control of its own: given fixed, it is one, and its type is not asked.
    const total = await add("total_cents");
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(total.getByRole("textbox", { name: "total_cents", exact: true }))
      .toBeVisible();
    expect(total.getByRole("combobox", { name: "total_cents : son type" }).query()).toBeNull();
    expect(formats).toHaveLength(3);

    // A condition compares with a value of its column: the form follows the column chosen.
    const where = drawer.getByRole("region", { name: "Où" });
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "status");
    const choice = where
      .getByRole("group", { name: "status =", exact: true })
      .getByRole("combobox", { name: "status =", exact: true });
    await expect.poll(optionsOf(choice)).toEqual(["Choisir une valeur", "new", "paid", "shipped"]);
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "paid");
    const yes = where.getByRole("group", { name: "paid =", exact: true });
    await expect
      .element(yes.getByRole("combobox", { name: "paid = : son type" }))
      .toHaveValue("boolean");
    await yes.getByRole("button", { name: "Non" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), eq(ordersTable.paid, false)))");
    expect(formats).toHaveLength(4);

    // « contient » takes a pattern, not a value of the list: a text.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "status");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("contient");
    const pattern = where.getByRole("group", { name: "status contient", exact: true });
    await expect
      .element(pattern.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await pattern.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(pattern.getByRole("combobox", { name: "status contient : son type" }))
      .toHaveValue("text");
  });

  it("puts conditions in a group, as parentheses, and changes how they hold: « et », « ou »", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });

    // A group starts with its first condition, the other way from those around it.
    await where.getByRole("button", { name: "Ajouter un groupe" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "status");
    const status = where.getByRole("group", { name: "status =", exact: true });
    await status.getByRole("button", { name: "Valeur fixe" }).click();
    await status.getByRole("textbox").fill("paid");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(and(eq(ordersTable.id, orderId), or(eq(ordersTable.status, "paid"))))');
    expect(formats.at(-1)).toContain('import { and, eq, or } from "drizzle-orm";');

    // Its next condition is added in it, and held to the first by « ou ».
    const group = where.getByRole("group", { name: "Groupe", exact: true });
    await group.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(group.getByRole("combobox", { name: "Colonne" }).last(), "total_cents");
    await group.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("<");
    const total = group.getByRole("group", { name: "total_cents <", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("textbox").fill("3");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))');
    const inGroup = group.getByRole("combobox", { name: "Reliées par" });
    await expect.element(inGroup, SOON).toHaveValue("ou");

    // A link changes the whole of its level: the group's, then the conditions around it.
    await inGroup.selectOptions("et");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('and(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))');
    expect(formats.at(-1)).toContain('import { and, eq, lt } from "drizzle-orm";');
    const around = where.getByRole("combobox", { name: "Reliées par" }).first();
    await around.selectOptions("ou");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(or(eq(ordersTable.id, orderId), and(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))',
      );
    expect(formats.at(-1)).toContain('import { and, eq, lt, or } from "drizzle-orm";');
    // The card says it as it reads, with its parentheses.
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId ou \(status = "paid" et total_cents < 3\)$/);

    // The group goes with its last condition.
    await group.getByRole("button", { name: "Retirer la condition sur status" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(or(eq(ordersTable.id, orderId), and(lt(ordersTable.total_cents, 3))))");
    await group.getByRole("button", { name: "Retirer la condition sur total_cents" }).click();
    // The read's first condition is left alone, as the update's: the sixth write says it.
    await expect.poll(() => formats.length, SOON).toBe(6);
    expect(formats.at(-1)).not.toContain("total_cents");
    expect(formats.at(-1)).toContain('import { eq } from "drizzle-orm";');
    await expect
      .element(where.getByRole("group", { name: "Groupe", exact: true }), SOON)
      .not.toBeInTheDocument();
    expect(formats).toHaveLength(6);
  });

  const GROUPED = STOCK.replace(
    'import { eq } from "drizzle-orm";',
    'import { and, eq, lt, or } from "drizzle-orm";',
  ).replace(
    ".where(eq(ordersTable.id, orderId))\n      .limit(1);",
    '.where(and(eq(ordersTable.id, orderId), or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))\n      .limit(1);',
  );

  it("takes off the condition asked, not the one that has its place by now, when a click follows an edit at once", async () => {
    served.chargeOrder = STOCK.replace(
      ".where(eq(ordersTable.id, orderId))\n      .limit(1);",
      '.where(and(eq(ordersTable.id, orderId), eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3)))\n      .limit(1);',
    ).replace('import { eq } from "drizzle-orm";', 'import { and, eq, lt } from "drizzle-orm";');
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const root = drawer.getByRole("region", { name: "Où" }).element();
    const button = (column: string) =>
      root.querySelector<HTMLButtonElement>(
        `button[aria-label="Retirer la condition sur ${column}"]`,
      );
    // The first goes. The second is clicked in the very frame its button is enabled again: the code
    // is not read again yet, so the drawer still draws `status` second, where `total_cents` is by
    // now. A person cannot click that fast, a loaded machine makes the frame last.
    button("id")!.click();
    await new Promise<void>((resolve) => {
      const seen = new MutationObserver(() => {
        const now = button("status");
        if (now && !now.disabled && now.getAttribute("aria-disabled") !== "true") {
          seen.disconnect();
          now.click();
          resolve();
        }
      });
      seen.observe(root, { subtree: true, attributes: true, childList: true });
    });
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(lt(ordersTable.total_cents, 3))");
    expect(formats.at(-1)).not.toContain('ordersTable.status, "paid"');
    expect(formats).toHaveLength(2);
  });

  it("draws one « et » or « ou » at the top of each level, no name for a group, and groups in groups (#517)", async () => {
    served.chargeOrder = GROUPED;
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const group = where.getByRole("group", { name: "Groupe", exact: true });
    // One switch per level, over its conditions: none between them, no « Groupe 1 ».
    await expect
      .element(where.getByRole("combobox", { name: "Reliées par" }).first())
      .toHaveValue("et");
    expect(where.getByRole("combobox", { name: "Reliées par" }).elements()).toHaveLength(2);
    await expect.element(group.getByRole("combobox", { name: "Reliées par" })).toHaveValue("ou");
    expect(where.element().textContent).not.toMatch(/Groupe \d|Lien entre/);

    // A group in the group: the other way again, with its first condition.
    await group.getByRole("button", { name: "Ajouter un groupe" }).click();
    await pick(group.getByRole("combobox", { name: "Colonne" }).last(), "id");
    const id = group.getByRole("group", { name: "id =", exact: true });
    await id.getByRole("button", { name: "Valeur fixe" }).click();
    await id.getByRole("textbox").fill("7");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('lt(ordersTable.total_cents, 3), and(eq(ordersTable.id, "7"))))');
    // No group deeper than the third: the innermost offers none.
    const second = group.getByRole("group", { name: "Groupe", exact: true });
    await second.getByRole("button", { name: "Ajouter un groupe" }).click();
    await pick(second.getByRole("combobox", { name: "Colonne" }).last(), "status");
    const inThird = second.getByRole("group", { name: "status =", exact: true });
    await inThird.getByRole("button", { name: "Valeur fixe" }).click();
    await inThird.getByRole("textbox").fill("paid");
    await userEvent.keyboard("{Enter}");
    const third = second.getByRole("group", { name: "Groupe", exact: true });
    await expect
      .element(third.getByRole("button", { name: "Ajouter une condition" }), SOON)
      .toBeVisible();
    expect(third.getByRole("button", { name: "Ajouter un groupe" }).elements()).toHaveLength(0);
  });

  it("drags a condition into a group, and a group out of the where's order, writing the whole (#517)", async () => {
    served.chargeOrder = GROUPED;
    // Tall enough for the three conditions at once: the choice of each value takes the whole width
    // of the drawer (R58), so a drag from the first to the last no longer fits the default height.
    await page.viewport(1280, 1400);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const rows = where.element().querySelectorAll<HTMLElement>("[data-condition]");
    const [idRow, , totalRow] = [...rows];
    const grip = idRow?.querySelector<HTMLElement>("[draggable]");
    // `id` dropped on the lower half of `total_cents`: into the group, after it. A real drag, by
    // its grip, with the grip scrolled clear of the drawer's header.
    const scroller = where.element().closest<HTMLElement>(".overflow-auto")!;
    scroller.scrollTop =
      where.element().getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      60;
    expect(grip?.getAttribute("draggable")).toBe("true");
    const box = totalRow!.getBoundingClientRect();
    await userEvent.dragAndDrop(page.elementLocator(grip!), page.elementLocator(totalRow!), {
      targetPosition: { x: 40, y: box.height - 6 },
    });
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3), eq(ordersTable.id, orderId)))',
      );
    expect(formats.at(-1)).toContain('import { eq, lt, or } from "drizzle-orm";');
  });

  it("drags a group before a condition, its conditions with it (#517)", async () => {
    served.chargeOrder = GROUPED;
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const grip = where
      .getByRole("group", { name: "Groupe", exact: true })
      .element()
      .querySelector<HTMLElement>("[draggable]");
    const idRow = where.element().querySelector<HTMLElement>("[data-condition]");
    const transfer = new DataTransfer();
    const fire = (element: Element, type: string, clientY = 0) =>
      element.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, clientY }),
      );
    fire(grip!, "dragstart");
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The upper half of the first condition: the group goes before it.
    const top = idRow!.getBoundingClientRect().top + 3;
    fire(idRow!, "dragover", top);
    fire(idRow!, "drop", top);
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(and(or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3)), eq(ordersTable.id, orderId)))',
      );
  });

  it("compares with « est vide », « contient » and « est dans », the value kept across", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });

    // « Est vide » has no value to give: the condition is written as soon as it is chosen, with
    // no button to confirm it (feedback p. 13).
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "status");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("est vide");
    expect(where.getByRole("group", { name: "status est vide", exact: true }).query()).toBeNull();
    expect(where.getByRole("button", { name: "Ajouter la condition" }).query()).toBeNull();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), isNull(ordersTable.status)))");
    expect(formats.at(-1)).toContain('import { and, eq, isNull } from "drizzle-orm";');

    // Given a comparison with a value, it waits for it: nothing is written before.
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last();
    await expect.element(comparison, SOON).toHaveValue("est vide");
    await comparison.selectOptions("contient");
    const contains = where.getByRole("group", { name: "status contient", exact: true });
    await expect.element(contains.getByText("Sans tenir compte des majuscules.")).toBeVisible();
    expect(formats).toHaveLength(1);
    await contains.getByRole("button", { name: "Valeur fixe" }).click();
    await contains.getByRole("textbox").fill("pa%d");
    await userEvent.keyboard("{Enter}");
    // Its `%` is a character like the others, not « any text ».
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(and(eq(ordersTable.id, orderId), ilike(ordersTable.status, "%pa\\\\%d%")))',
      );
    expect(formats.at(-1)).toContain('import { and, eq, ilike } from "drizzle-orm";');
    // Written once the code is read again with it: the next comparison starts from its value.
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId et status contient "pa%d"$/);

    // « Est dans » a list: the value goes in one, and out of it again.
    await comparison.selectOptions("est dans");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["pa%d"])');
    expect(formats.at(-1)).toContain('import { and, eq, inArray } from "drizzle-orm";');
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId et status est dans \["pa%d"\]$/);
    await comparison.selectOptions("=");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(and(eq(ordersTable.id, orderId), eq(ordersTable.status, "pa%d")))');
    expect(formats.at(-1)).toContain('import { and, eq } from "drizzle-orm";');
    expect(formats).toHaveLength(4);
  });

  it("lays a condition being added out as a written one: wide column, then comparison and a red trash (feedback p. 13)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    const column = where.getByRole("combobox", { name: "Colonne" }).last().element();
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last().element();
    const trash = where.getByRole("button", { name: "Ne pas ajouter cette condition" });
    await expect.element(trash).toBeVisible();
    const box = (element: Element) => element.getBoundingClientRect();
    // On one line: the column takes the room, the comparison then the trash at the right.
    expect(box(column).width).toBeGreaterThan(box(comparison).width);
    expect(box(comparison).left).toBeGreaterThan(box(column).right - 1);
    expect(box(trash.element()).left).toBeGreaterThan(box(comparison).right - 1);
    expect(Math.abs(box(trash.element()).top - box(comparison).top)).toBeLessThan(
      box(comparison).height,
    );
    expect(trash.element().className).toContain("text-destructive");
    // No cross, no Cancel: the trash gives it up.
    expect(where.getByRole("button", { name: "Annuler" }).query()).toBeNull();
    await trash.click();
    expect(where.getByRole("combobox", { name: "Comparaison" }).elements()).toHaveLength(1);
    expect(formats).toHaveLength(0);
  });

  it("writes a condition with no value once its column is typed, when the table's columns are unknown (feedback p. 13)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([...INDEXED, { ...ORDERS, columns: [] }]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    const column = where.getByRole("textbox", { name: "Colonne" });
    await column.fill("");
    // The comparison first: with no column yet, the condition waits for one.
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("est vide");
    await expect.element(where.getByText("Choisissez d'abord une colonne.")).toBeVisible();
    expect(formats).toHaveLength(0);
    await column.fill("status");
    const release = holdFormat();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => served.formatRequests, SOON).toBe(1);
    // Enter again and leaving the field while it is written do not write it twice.
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Tab}");
    release();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), isNull(ordersTable.status)))");
    await expect.poll(() => card.element().textContent, SOON).toMatch(/status est vide$/);
    expect(formats).toHaveLength(1);
  });

  it("keeps no Cancel on a written condition waiting for the value of another comparison (feedback p. 13)", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last();
    await comparison.selectOptions("est vide");
    await expect.poll(() => card.element().textContent, SOON).toMatch(/où id est vide$/);
    await comparison.selectOptions("contient");
    await expect
      .element(where.getByRole("group", { name: "id contient", exact: true }))
      .toBeVisible();
    expect(where.getByRole("button", { name: "Annuler" }).query()).toBeNull();
    // Choosing the comparison it has again leaves it as it was.
    await comparison.selectOptions("est vide");
    expect(where.getByRole("group", { name: "id contient", exact: true }).query()).toBeNull();
    expect(formats).toHaveLength(1);
  });

  // Each change of a condition writes it whole: it starts from what is being written, not from what
  // the code said before, or it would undo it.
  it("keeps another comparison chosen while the first value of « est vide » is written", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last();
    await comparison.selectOptions("est vide");
    await expect.poll(() => formats.at(-1), SOON).toContain(".where(isNull(ordersTable.id))");
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await expect.poll(() => card.element().textContent, SOON).toMatch(/où id est vide$/);
    await comparison.selectOptions("contient");
    const contains = where.getByRole("group", { name: "id contient", exact: true });
    await contains.getByRole("button", { name: "Valeur fixe" }).click();
    await contains.getByRole("textbox").fill("A1");

    const release = holdFormat();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => served.formatRequests, SOON).toBe(2);
    await comparison.selectOptions("est dans");
    await expect.element(comparison).toHaveValue("est dans");
    release();

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(inArray(ordersTable.id, ["A1"]))');
    await expect.poll(() => card.element().textContent, SOON).toMatch(/où id est dans \["A1"\]$/);
    await expect.element(comparison).toHaveValue("est dans");
    expect(formats).toHaveLength(3);
  });

  it("keeps what is being written of a condition when the rest of it changes meanwhile", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const comparison = where.getByRole("combobox", { name: "Comparaison" });
    const type = async (group: string, value: string) => {
      const field = where.getByRole("group", { name: group, exact: true });
      await field.getByRole("button", { name: "Valeur fixe" }).click();
      await field.getByRole("textbox").fill(value);
      await userEvent.keyboard("{Enter}");
    };
    /** Holds the write of `first`, and lets it go once the others are asked too. */
    const during = async (
      first: () => Promise<void>,
      others: (() => Promise<void>)[],
      shown: RegExp,
    ) => {
      const asked = served.formatRequests;
      const release = holdFormat();
      await first();
      await expect.poll(() => served.formatRequests, SOON).toBe(asked + 1);
      for (const other of others) await other();
      release();
      await expect.poll(() => card.element().textContent, SOON).toMatch(shown);
      expect(formats).toHaveLength(asked + 1 + others.length);
    };
    const column = where.getByRole("combobox", { name: "Colonne" });

    // A value, then another comparison.
    await during(() => type("id =", "A1"), [() => comparison.selectOptions("≠")], /où id ≠ "A1"$/);
    // A comparison, then another value.
    await during(() => comparison.selectOptions("="), [() => type("id ≠", "B2")], /où id = "B2"$/);
    // A column, then another comparison.
    await during(
      () => pick(column, "status"),
      [() => comparison.selectOptions("≠")],
      /où status ≠ "B2"$/,
    );
    // The three: the code is read again between two of them.
    await during(
      () => type("status ≠", "C3"),
      [() => comparison.selectOptions("contient"), () => pick(column, "id")],
      /où id contient "C3"$/,
    );

    // Taken off after all: the condition after it, which takes its place, is not changed for it.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(column.last(), "status");
    await comparison.last().selectOptions("est vide");
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/où id contient "C3" et status est vide$/);
    await during(
      () => type("id contient", "D4"),
      [
        () => comparison.first().selectOptions("="),
        () => where.getByRole("button", { name: "Retirer la condition sur id" }).click(),
      ],
      /où status est vide$/,
    );
  });

  it("gives « est dans » the values of its column to check, and a value per line for another (K14)", async () => {
    const column = (name: string, type: string, more: object = {}) => ({
      name,
      type,
      at: AT,
      ...more,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status", "text", { values: ["new", "paid", "shipped"] }),
              column("client", "text"),
              column("total_cents", "integer"),
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const add = async (name: string) => {
      await where.getByRole("button", { name: "Ajouter une condition" }).click();
      await pick(where.getByRole("combobox", { name: "Colonne" }).last(), name);
      await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("est dans");
      return where.getByRole("group", { name: `${name} est dans`, exact: true });
    };
    // A value is picked, or taken off again, in the list of the field; its chip says it is picked.
    const toggle = async (group: Locator, name: string) => {
      await group.getByRole("combobox").click();
      await screen.getByRole("option", { name, exact: true }).click();
      await userEvent.keyboard("{Escape}");
    };
    const chip = (group: Locator, name: string) =>
      group.getByRole("button", { name: `Retirer ${name}`, exact: true });

    // A new condition waits for all its values; none is said, and nothing is written.
    const status = await add("status");
    await status.getByRole("button", { name: "Valider" }).click();
    await expect.element(status.getByText("Cochez au moins une valeur.")).toBeVisible();
    await toggle(status, "shipped");
    await toggle(status, "new");
    expect(formats).toEqual([]);
    await status.getByRole("button", { name: "Valider" }).click();
    // In the order of the column, whatever the order they were checked in.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["new", "shipped"])');

    // Read back, checked: another is written as it is checked, the next one meanwhile with it.
    await expect.element(chip(status, "new"), SOON).toBeVisible();
    await expect.element(chip(status, "paid")).not.toBeInTheDocument();
    await toggle(status, "new");
    await toggle(status, "paid");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["paid", "shipped"])');
    await expect.element(chip(status, "new")).not.toBeInTheDocument();
    await expect.element(chip(status, "paid")).toBeVisible();

    // The last one off would find no row: it is said, and the code keeps its list.
    const written = formats.length;
    await toggle(status, "paid");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["shipped"])');
    await toggle(status, "shipped");
    await expect.element(status.getByText("Cochez au moins une valeur.")).toBeVisible();
    expect(formats).toHaveLength(written + 1);
    await userEvent.keyboard("{Escape}");
    await expect.element(chip(status, "shipped")).toBeVisible();

    // A text and a number have no list to check: one per line.
    const client = await add("client");
    await client.getByRole("button", { name: "Valeur fixe" }).click();
    await client.getByRole("textbox").fill('Ada\n\n Jean "JB" \n');
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.client, ["Ada", "Jean \\"JB\\""])');
    await expect.element(client.getByRole("textbox"), SOON).toHaveValue('Ada\nJean "JB"');

    const total = await add("total_cents");
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("textbox").fill("100\ncent");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(total.getByText(/^Un nombre s'écrit en chiffres/)).toBeVisible();
    await total.getByRole("textbox").fill("100\n2,5");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("inArray(ordersTable.total_cents, [100, 2.5])");
  });

  // Held until the code was read again, the field was disabled on each value picked: its list
  // closed, the focus went to the page, and an Échap then closed the whole drawer.
  it("keeps the list of « est dans » open, with the focus, while a picked value is written and read (K14)", async () => {
    served.chargeOrder = STOCK.replace(
      ".where(eq(ordersTable.id, orderId))\n      .limit(1);",
      '.where(and(eq(ordersTable.id, orderId), inArray(ordersTable.status, ["new"])))\n      .limit(1);',
    ).replace(
      'import { eq } from "drizzle-orm";',
      'import { and, eq, inArray } from "drizzle-orm";',
    );
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              { name: "id", type: "uuid", at: AT },
              { name: "status", type: "text", values: ["new", "paid", "shipped"], at: AT },
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const group = drawer.getByRole("group", { name: "status est dans", exact: true });
    const field = group.getByRole("combobox");
    // Taken before: the open list hides the rest of the page from role queries.
    const step = card.element();
    await field.click();
    const input = field.element();
    // Every time, not only at the end: it was disabled for the moment of a read, then given back.
    let disabled = false;
    const seen = new MutationObserver(() => {
      disabled ||= input.matches(":disabled");
    });
    seen.observe(input, { attributes: true });
    onTestFinished(() => seen.disconnect());
    for (const [picked, list] of [
      ["paid", '["new", "paid"]'],
      ["shipped", '["new", "paid", "shipped"]'],
    ] as const) {
      await screen.getByRole("option", { name: picked, exact: true }).click();
      await expect
        .poll(() => formats.at(-1), SOON)
        .toContain(`inArray(ordersTable.status, ${list})`);
      // Read again: the card says the new list.
      await expect.poll(() => step.textContent, SOON).toContain(`est dans ${list}`);
      expect(disabled).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("listbox")).not.toBeInTheDocument();
    await expect.element(drawer).toBeVisible();
  });

  it("shows a step as its form or as its code, and writes the code of its method", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const views = drawer.getByRole("group", { name: "Vue de l'étape" });
    await expect
      .element(views.getByRole("button", { name: "Formulaire" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(drawer.getByRole("region", { name: "Où" })).toBeVisible();
    // A switch between two views: the width of the panel, shared by its two options.
    const width = (element: Element) => element.getBoundingClientRect().width;
    const settings = drawer.getByRole("region", { name: "Réglages", exact: true }).element();
    expect(width(views.element())).toBeCloseTo(width(settings), 0);
    expect(width(views.getByRole("button", { name: "Formulaire" }).element())).toBeCloseTo(
      width(views.getByRole("button", { name: "Code" }).element()),
      0,
    );

    // Its code is that of its method, between its braces, in place of the form.
    await views.getByRole("button", { name: "Code" }).click();
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect
      .element(field)
      .toHaveValue(
        'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      );
    expect(drawer.getByRole("region", { name: "Où" }).query()).toBeNull();
    await field.fill(
      'await this.db.update(ordersTable).set({ status: "shipped" }).where(eq(ordersTable.id, orderId));',
    );
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '  async mark(orderId: string) {\n    await this.db.update(ordersTable).set({ status: "shipped" }).where(eq(ordersTable.id, orderId));\n  }',
      );
    // Still a query the form reads: back on it, the value written is there.
    await views.getByRole("button", { name: "Formulaire" }).click();
    await expect
      .element(
        drawer
          .getByRole("region", { name: "Valeurs" })
          .getByRole("group", { name: "status", exact: true })
          .getByRole("textbox"),
        SOON,
      )
      .toHaveValue("shipped");

    // Code that is no query: the step is code, and its drawer keeps its code, with no form.
    await views.getByRole("button", { name: "Code" }).click();
    await field.fill("console.log(orderId);");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    const code = screen.getByRole("complementary", { name: "mark · Étape de code" });
    await expect.element(code, SOON).toBeVisible();
    await expect
      .element(code.getByRole("textbox", { name: "Code" }))
      .toHaveValue("console.log(orderId);");
    expect(code.getByRole("group", { name: "Vue de l'étape" }).query()).toBeNull();
  });

  it("refuses an empty method, and says why", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    await drawer
      .getByRole("group", { name: "Vue de l'étape" })
      .getByRole("button", { name: "Code" })
      .click();
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect.element(field).toHaveValue(`const [orderRow] = await this.db
  .select()
  .from(ordersTable)
  .where(eq(ordersTable.id, orderId))
  .limit(1);
if (!orderRow) {
  throw new WorkflowError(404, "Unknown order");
}
return orderRow;`);
    await field.fill("  ");
    (field.element() as HTMLElement).blur();
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Le code d'une étape ne peut pas être vide : supprimez-la.");
    expect(formats).toEqual([]);
  });

  it("folds a group of parameters by its title, and keeps it folded for the next part (ST-8)", async () => {
    const types = { id: "uuid", status: "text" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const kept = drawer.getByRole("group", { name: "Champs gardés" });
    const title = kept.getByRole("button", { name: "Champs gardés", expanded: true });
    await expect.element(kept.getByRole("combobox")).toBeVisible();

    await title.click();
    await expect
      .element(kept.getByRole("button", { name: "Champs gardés", expanded: false }))
      .toBeVisible();
    await expect.element(kept.getByRole("combobox")).not.toBeInTheDocument();
    expect(getPreferences().closedGroups).toEqual(["kept"]);

    // Opened again, it is as it was left; one click, and it is open.
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const again = screen
      .getByRole("complementary", { name: "order · Lire une ligne" })
      .getByRole("group", { name: "Champs gardés" });
    await expect.element(again.getByRole("combobox")).not.toBeInTheDocument();
    await again.getByRole("button", { name: "Champs gardés" }).click();
    await expect.element(again.getByRole("combobox")).toBeVisible();
    expect(getPreferences().closedGroups).toEqual([]);
  });

  it("draws each group of settings of a step under a line, and opens that of its name to rename it (ST-8)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    // From one group to the next with a break (feedback p. 16): its title over a line.
    for (const name of [
      "Aucune ligne",
      "Champs gardés",
      "Échecs et nouveaux essais",
      "Nom et documentation",
    ]) {
      const title = drawer.getByRole("button", { name, exact: true });
      await expect.element(title).toBeVisible();
      const line = title.element().closest("div")!;
      expect(getComputedStyle(line).borderTopWidth).toBe("1px");
    }
    const retries = drawer.getByRole("group", { name: "Échecs et nouveaux essais" });
    await expect.element(retries.getByRole("textbox", { name: "Essais" })).toBeVisible();
    await expect
      .element(
        drawer
          .getByRole("group", { name: "Nom et documentation" })
          .getByRole("textbox", { name: "Documentation" }),
      )
      .toBeVisible();

    // Folded, the name is still there when the drawer opens to rename the step.
    await drawer.getByRole("button", { name: "Nom et documentation" }).click();
    await expect
      .element(drawer.getByRole("textbox", { name: "Identifiant" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Renommer" }).click();
    const name = screen
      .getByRole("complementary", { name: "order · Lire une ligne" })
      .getByRole("textbox", { name: "Identifiant" });
    await expect.element(name).toHaveFocus();
  });

  it("keeps the fields of a read checked in its drawer, with the shape of its row, and all again (« Champs gardés »)", async () => {
    const types = { id: "uuid", status: "text", total_cents: "integer" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const kept = drawer.getByRole("group", { name: "Champs gardés" });
    // All of them, as `select()` reads.
    for (const column of Object.keys(types)) {
      await expect.element(keptChip(kept, column)).toBeVisible();
    }
    await expect
      .element(kept)
      .toHaveAccessibleDescription("Une ligne : { id: uuid, status: text, total_cents: integer }");
    await expect.element(kept.getByRole("button", { name: "Tout" })).toBeDisabled();

    await keptChip(kept, "status").click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ id: ordersTable.id, total_cents: ordersTable.total_cents })");
    await expect
      .element(kept, SOON)
      .toHaveAccessibleDescription("Une ligne : { id: uuid, total_cents: integer }");
    // Only the fields kept are chips: the others wait in the list of the field.
    await expect.element(keptChip(kept, "status")).not.toBeInTheDocument();
    await pickKept(kept, "status");
    await expect.poll(() => formats.at(-1), SOON).toContain("      .select()\n");
    await expect.element(keptChip(kept, "status"), SOON).toBeVisible();
    // The write has landed once every field is kept again, and the chips are those of the file.
    await expect
      .element(kept, SOON)
      .toHaveAccessibleDescription("Une ligne : { id: uuid, status: text, total_cents: integer }");
    await expect.element(keptChip(kept, "id"), SOON).toBeVisible();

    await keptChip(kept, "id").click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ status: ordersTable.status, total_cents: ordersTable.total_cents })");
    // « Tout » is locked while a write is pending: wait until the file has answered.
    await expect.element(keptChip(kept, "id"), SOON).not.toBeInTheDocument();
    // Taking a chip off puts the focus back in the search, which opens the list a moment later.
    await closeList();
    await expect.element(kept.getByRole("button", { name: "Tout" }), SOON).toBeEnabled();
    await kept.getByRole("button", { name: "Tout" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("      .select()\n");
    await expect.element(keptChip(kept, "id"), SOON).toBeVisible();
    expect(formats).toHaveLength(4);
  });

  it("adds a column a read computes, from a name and an expression, and takes it off (#519)", async () => {
    const types = { id: "uuid", status: "text", total_cents: "integer" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    await drawer.getByRole("button", { name: "Ajouter une colonne calculée" }).click();
    await drawer.getByRole("textbox", { name: "Nom de la colonne" }).fill("double");
    await drawer.getByRole("combobox", { name: "Type" }).selectOptions("Avancé (une expression)");
    await drawer.getByRole("textbox", { name: "Expression" }).fill("total_cents * 2");
    await drawer.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("double: sql<number>`${ordersTable.total_cents} * 2`");
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bsql\b[^}]*\} from "drizzle-orm";/);
    // Said back, with a trash.
    await drawer.getByRole("button", { name: "Retirer la colonne calculée double" }).click(SOON);
    await expect.poll(() => formats.at(-1), SOON).not.toContain("double:");
  });

  it("builds a computed column from pieces, without typing an expression (#519)", async () => {
    const types = { id: "uuid", status: "text", total_cents: "integer" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    await drawer.getByRole("button", { name: "Ajouter une colonne calculée" }).click();
    await drawer.getByRole("textbox", { name: "Nom de la colonne" }).fill("label");
    // Joined text, the default kind: a column, then a text.
    await pick(drawer.getByRole("combobox", { name: "Valeur de l'élément 1" }), "status");
    await drawer.getByRole("combobox", { name: "Élément 2" }).selectOptions("Un texte");
    await drawer.getByRole("textbox", { name: "Valeur de l'élément 2" }).fill("!");
    await drawer.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("label: sql<string>`${ordersTable.status} || '!'`");
  });

  it("builds a date computed column from lists (#519)", async () => {
    const types = { id: "uuid", created_at: "timestamp", total_cents: "integer" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    await drawer.getByRole("button", { name: "Ajouter une colonne calculée" }).click();
    await drawer.getByRole("textbox", { name: "Nom de la colonne" }).fill("label");
    await drawer.getByRole("combobox", { name: "Type" }).selectOptions("Date");
    await drawer
      .getByRole("combobox", { name: "Quoi calculer" })
      .selectOptions("Une date quelques jours plus tard");
    await pick(drawer.getByRole("combobox", { name: "Date", exact: true }), "created_at");
    await drawer.getByRole("textbox", { name: "Nombre de jours" }).fill("7");
    await drawer.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("label: sql<string>`(${ordersTable.created_at} + 7 * interval '1 day')`");
  });

  it("gives back the fields of a write checked in its drawer, in its returning (« Champs rendus »)", async () => {
    served.chargeOrder = STOCK.replace(
      'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      'const rows = await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId)).returning();\n    return rows;',
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark / }).click();
    const drawer = screen.getByRole("complementary", { name: /^mark · / });
    const returned = drawer.getByRole("group", { name: "Champs rendus" });
    // All of them, as `returning()` gives back.
    for (const column of ["id", "status", "total_cents"]) {
      await expect.element(keptChip(returned, column)).toBeVisible();
    }
    await keptChip(returned, "total_cents").click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toMatch(/\.returning\(\{\s*id: ordersTable\.id,\s*status: ordersTable\.status,?\s*\}\)/);
    await returned.getByRole("button", { name: "Tout" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain(".returning()");
    // A write that gives nothing back has no such boxes.
    expect(drawer.getByRole("group", { name: "Champs gardés" }).elements()).toHaveLength(0);
  });

  it("offers « Champs rendus » to a write that gives nothing back, and takes it off again", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark / }).click();
    const drawer = screen.getByRole("complementary", { name: /^mark · / });
    const returned = drawer.getByRole("group", { name: "Champs rendus" });
    await expect
      .element(returned)
      .toHaveAccessibleDescription("Aucun champ choisi : l'étape ne rend rien.");
    expect(returned.getByRole("button", { name: /^Retirer / }).elements()).toHaveLength(0);
    expect(served.formatRequests).toBe(0);

    await returned.getByRole("button", { name: "Tout" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain(".returning();\n    return rows;");
    expect(formats.at(-1)).toContain("const mark = await this.mark(");
    await expect.element(keptChip(returned, "status"), SOON).toBeVisible();

    await returned.getByRole("button", { name: "Aucun" }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("returning");
    expect(formats.at(-1)).not.toContain("const mark =");
  });

  it("unchecks every field with « Aucun », and writes nothing before one is checked", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const kept = drawer.getByRole("group", { name: "Champs gardés" });
    await kept.getByRole("button", { name: "Aucun" }).click();
    // Nothing kept: no chip, and the read is not changed before one is picked.
    expect(kept.getByRole("button", { name: /^Retirer / }).elements()).toHaveLength(0);
    await expect
      .element(kept)
      .toHaveAccessibleDescription(
        "Aucun champ choisi : choisissez ceux à garder. La lecture ne change pas avant.",
      );
    expect(served.formatRequests).toBe(0);

    await pickKept(kept, "status");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ status: ordersTable.status })");
    await expect.element(kept, SOON).toHaveAccessibleDescription("Une ligne : { status: text }");
    await expect.element(keptChip(kept, "id")).not.toBeInTheDocument();
    // Kept again as the code keeps it: nothing to write, the list free at once.
    await kept.getByRole("button", { name: "Aucun" }).click();
    await pickKept(kept, "status");
    await expect.element(kept).toHaveAccessibleDescription("Une ligne : { status: text }");
    await expect.element(kept.getByRole("combobox")).toBeEnabled();
    expect(formats).toHaveLength(1);
  });

  it("adds a read of a table of the project from the menu, its drawer open on it (V3-ajouter-etape)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    expect(
      menu.getByRole("group", { name: "Données" }).getByRole("option").elements().map(label),
    ).toEqual([
      "Lire une ligne",
      "Lire des lignes",
      "Compter des lignes",
      "Calculer sur une colonne",
      "Insérer une ligne",
      "Insérer ou mettre à jour une ligne",
      "Mettre à jour",
      "Supprimer des lignes",
    ]);
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).hover();
    const preview = menu.getByRole("region", { name: "Aperçu : Lire une ligne" });
    // The tables the index knows, by their name in the database.
    const table = preview.getByRole("combobox", { name: "Table" });
    await expect.element(table).toHaveValue("orders");
    expect(codeIn(preview)).toBe(
      "const order2 = await this.order2();\n\n@Step()\nasync order2() {\n  const [row] = await this.db.select().from(ordersTable).limit(1);\n  return row ?? null;\n}",
    );
    expect(preview.element().textContent).toContain("Nom donné order2");
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).click();

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    await this.mark(order.id);\n    const order2 = await this.order2();\n  }");
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async order2() {\n    const [row] = await this.db.select().from(ordersTable).limit(1);\n    return row ?? null;\n  }\n}",
    );
    // Its drawer, where its conditions are given: none yet, the first row comes.
    const drawer = screen.getByRole("complementary", { name: "order2 · Lire une ligne" });
    await expect.element(drawer, SOON).toBeVisible();
    await expect
      .element(
        drawer
          .getByRole("region", { name: "Où" })
          .getByRole("button", { name: "Ajouter une condition" }),
      )
      .toBeVisible();
  });

  it("adds an insert that updates the row there, a step that runs, and gives its key and columns (#921)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu
      .getByRole("option", { name: "Insérer ou mettre à jour une ligne", exact: true })
      .click();
    // A clause that changes nothing, valid: the step runs as soon as it is added.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "await this.db.insert(ordersTable).values({}).onConflictDoUpdate({ target: ordersTable.id, set: { id: ordersTable.id } });",
      );
    const drawer = screen.getByRole("complementary", { name: /^saveRow · / });
    await expect.element(drawer, SOON).toBeVisible();
    // Said as what it does, not as a plain insert.
    expect(drawer.element().getAttribute("aria-label")).toBe(
      "saveRow · Insérer ou mettre à jour une ligne",
    );
    await expect.element(drawer.getByText("Colonne qui retrouve la ligne")).toBeVisible();
    await expect.element(drawer.getByText("Colonnes à mettre à jour")).toBeVisible();
    await expect.element(drawer.getByText(/Les colonnes que cette étape écrit/)).toBeVisible();
    // Written otherwise than the form does, the clause shows as code.
    expect(drawer.getByRole("textbox", { name: "Quand la ligne existe" }).query()).toBeNull();

    // A column the step writes can then be updated: it is given the value the insert gives it.
    const values = drawer.getByRole("region", { name: "Valeurs" });
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    await values.getByRole("combobox", { name: "Colonne" }).click();
    const option = screen.getByRole("listbox").getByRole("option").first();
    const column = option.element().textContent?.replace(/obligatoire$/, "") ?? "";
    await option.click();
    const field = values.getByRole("group", { name: column, exact: true });
    await field.getByRole("button", { name: "Valeur fixe" }).click();
    await field.getByRole("textbox").fill("x");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain(`.values({ ${column}: "x" })`);
    await drawer.getByRole("combobox", { name: "Colonnes à mettre à jour" }).click();
    await screen.getByRole("option", { name: column, exact: true }).click();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => formats.at(-1), SOON).toContain(`set: { ${column}: "x" } })`);
  });

  it("offers as the key of an insert that updates only what no two rows share (#1078)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: ["id", "status", "reference", "email", "total_cents"].map((name) => ({
              name,
              type: "text",
              at: AT,
              ...(name === "id" ? { primaryKey: true } : {}),
              ...(name === "email" ? { unique: true } : {}),
            })),
            // A uniqueness over one column finds a row; one over two does not by itself.
            indexes: [
              { kind: "unique", columns: ["reference"], at: AT },
              { kind: "unique", columns: ["status", "total_cents"], at: AT },
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    await screen
      .getByRole("dialog", { name: "Ajouter après mark" })
      .getByRole("option", { name: "Insérer ou mettre à jour une ligne", exact: true })
      .click();
    const drawer = screen.getByRole("complementary", { name: /^saveRow · / });
    await drawer.getByRole("combobox", { name: "Colonne qui retrouve la ligne" }).click();
    await expect
      .poll(() =>
        screen
          .getByRole("listbox")
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["id", "reference", "email"]);
  });

  // « heures » found nothing, though « Émettre » offered heures.saisies: one had to know to look
  // for « Émettre » (test of 2026-12-13, J25).
  it("finds an event or a table by its name, each part on it, and adds it (J25)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            path: "packages/db/src/tables/invoices.table.ts",
            declaredAs: "invoicesTable",
            name: "invoices",
            // No column of numbers: no total offered on it.
            columns: ["id", "status", "total_cents"].map((name) => ({
              name,
              type: "text",
              at: AT,
            })),
          },
          ORDERS,
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    const field = menu.getByRole("combobox", { name: "Filtrer les blocs" });
    const offered = () => menu.getByRole("option").elements().map(label);

    // By a part of its name: what sends it. Charge-order is an HTTP workflow, which runs in the
    // request: it waits for no event, so « Attendre order.shipped » is not offered here.
    await field.fill("shipped");
    expect(offered()).toEqual(["Émettre order.shipped"]);
    const emit = menu.getByRole("region", { name: "Aperçu : Émettre order.shipped" });
    expect(codeIn(emit)).toBe("await emit(orderShippedEvent, {});");
    // The event is in its name: no list to choose another.
    expect(emit.getByRole("combobox", { name: "Événement" }).query()).toBeNull();
    // By the words of a kind and a name: those of that kind only.
    await field.fill("emettre order");
    expect(offered()).toEqual(["Émettre order.paid", "Émettre order.shipped"]);
    // The words of a kind alone: the kind, its event chosen in its preview.
    await field.fill("emettre");
    expect(offered()).toContain("Émettre");
    expect(offered()).not.toContain("Émettre order.paid");

    // A table: each step on it, but a total, which has no number column to add up there.
    await field.fill("invoices");
    expect(offered()).toEqual([
      "Lire une ligne de invoices",
      "Lire des lignes de invoices",
      "Compter des lignes de invoices",
      "Insérer une ligne dans invoices",
      "Insérer ou mettre à jour une ligne dans invoices",
      "Mettre à jour invoices",
      "Supprimer des lignes de invoices",
    ]);
    const read = menu.getByRole("region", { name: "Aperçu : Lire une ligne de invoices" });
    expect(read.getByRole("combobox", { name: "Table" }).query()).toBeNull();
    expect(codeIn(read)).toContain(".from(invoicesTable).limit(1);");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("const [row] = await this.db.select().from(invoicesTable).limit(1);");
    expect(formats).toHaveLength(1);
  });

  it("adds an update that changes nothing yet, and says it would change every row with no condition", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Mettre à jour", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  async updateRows() {\n    await this.db.update(ordersTable).set({});\n  }");
    const drawer = screen.getByRole("complementary", { name: "updateRows · Mettre à jour" });
    await expect
      .element(
        drawer.getByText(
          "Sans condition, elle change toutes les lignes de sa table : ajoutez-en une.",
        ),
        SOON,
      )
      .toBeVisible();
  });

  it("adds a read of rows from the menu, a hundred at most, and changes how many (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Lire des lignes", exact: true }).click();
    // Kept under the step's name, for the steps after it: a list to go through.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "    await this.mark(order.id);\n    const orderList = await this.orderList();\n  }",
      );
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async orderList() {\n    const rows = await this.db.select().from(ordersTable).limit(100);\n    return rows;\n  }\n}",
    );
    const drawer = screen.getByRole("complementary", { name: "orderList · Lire des lignes" });
    await expect.element(drawer, SOON).toBeVisible();
    await expect
      .element(drawer.getByRole("group", { name: "Champs gardés" }))
      .toHaveAccessibleDescription(
        "Chaque ligne : { id: uuid, status: text, total_cents: integer }",
      );
    await expect
      .element(
        drawer
          .getByRole("group", { name: "Si aucune ligne ne correspond" })
          .getByRole("button", { name: "Continuer avec une liste vide" }),
      )
      .toHaveAttribute("aria-pressed", "true");

    const most = drawer.getByRole("textbox", { name: "Lignes au plus" });
    await expect.element(most).toHaveValue("100");
    await most.fill("20");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain(".from(ordersTable).limit(20);");
    // Empty: all of them.
    await most.fill("");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    const rows = await this.db.select().from(ordersTable);\n    return rows;");
    await expect
      .element(drawer.getByRole("textbox", { name: "Lignes au plus" }), SOON)
      .toHaveAttribute("placeholder", "Toutes");
  });

  it("skips rows in a read of rows for the next page, after its limit (#522)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Lire des lignes", exact: true }).click();
    const drawer = screen.getByRole("complementary", { name: "orderList · Lire des lignes" });
    await expect.element(drawer, SOON).toBeVisible();
    const skipped = drawer.getByRole("textbox", { name: "Lignes à passer" });
    await expect.element(skipped).toHaveAttribute("placeholder", "Aucune");

    await skipped.fill("100");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".from(ordersTable).limit(100).offset(100);");
  });

  it("adds a delete that deletes no row before its condition is changed, and keeps one (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Supprimer des lignes", exact: true }).hover();
    expect(
      menu.getByRole("region", { name: "Aperçu : Supprimer des lignes" }).element().textContent,
    ).toContain("elle ne supprime rien avant que vous la changiez");
    await menu.getByRole("option", { name: "Supprimer des lignes", exact: true }).click();
    // In the transaction of its step, its condition on the key of the table holding no row.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "  @Step({ transactional: true })\n  async deleteRows() {\n    await this.db.delete(ordersTable).where(inArray(ordersTable.id, []));\n  }",
      );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\binArray\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "deleteRows · Supprimer des lignes" });
    await expect
      .element(
        drawer.getByText(
          "Elle ne supprime encore aucune ligne : aucune n'a id dans une liste vide. Changez cette condition.",
        ),
        SOON,
      )
      .toBeVisible();
    // Its only condition stays: without it, it would delete every row of its table.
    const where = drawer.getByRole("region", { name: "Où" });
    expect(where.getByRole("button", { name: "Retirer la condition sur id" }).query()).toBeNull();
    await expect
      .element(
        drawer
          .getByRole("group", { name: "Si aucune ligne n'est supprimée" })
          .getByRole("button", { name: "Continuer" }),
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it("adds a count of rows from the menu, kept as a number, and counts those of a condition (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Compter des lignes", exact: true }).hover();
    expect(
      menu.getByRole("region", { name: "Aperçu : Compter des lignes" }).element().textContent,
    ).toContain("0 quand aucune ne les remplit");
    await menu.getByRole("option", { name: "Compter des lignes", exact: true }).click();
    // Kept under the step's name, for the steps after it: a number, 0 with no row.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "    await this.mark(order.id);\n    const rowCount = await this.rowCount();\n  }",
      );
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async rowCount() {\n    const [row] = await this.db.select({ count: count() }).from(ordersTable);\n    return row?.count ?? 0;\n  }\n}",
    );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bcount\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "rowCount · Compter des lignes" });
    await expect
      .element(
        drawer.getByText("Elle rend leur nombre : 0 quand aucune ligne ne remplit ses conditions."),
        SOON,
      )
      .toBeVisible();
    // A number always comes back: no failure for want of a row, no columns kept.
    expect(drawer.getByRole("group", { name: /^Si aucune ligne/ }).query()).toBeNull();
    expect(drawer.getByRole("group", { name: "Champs gardés" }).query()).toBeNull();

    const where = drawer.getByRole("region", { name: "Où" });
    await expect
      .element(
        where.getByText("Les lignes comptées remplissent ces conditions ; sans condition, toutes."),
      )
      .toBeVisible();
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await pick(where.getByRole("combobox", { name: "Colonne" }).last(), "status");
    const status = where.getByRole("group", { name: "status =", exact: true });
    await status.getByRole("button", { name: "Valeur fixe" }).click();
    await status.getByRole("textbox").fill("paid");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'const [row] = await this.db.select({ count: count() }).from(ordersTable).where(eq(ordersTable.status, "paid"));',
      );
  });

  it("adds a total of a column of numbers from the menu, and changes the column it adds up (J16)", async () => {
    const column = (name: string, type = "text") => ({ name, type, at: AT });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status"),
              column("total_cents", "integer"),
              column("tip", "numeric"),
            ],
          },
          // First by its name, and no column of numbers: a total is not offered on it.
          {
            ...ORDERS,
            path: "packages/db/src/tables/clients.table.ts",
            declaredAs: "clientsTable",
            name: "clients",
            columns: [column("id", "uuid"), column("name")],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).hover();
    await expect.element(menu.getByRole("combobox", { name: "Table" })).toHaveValue("clients");
    await menu.getByRole("option", { name: "Calculer sur une colonne", exact: true }).hover();
    const preview = menu.getByRole("region", { name: "Aperçu : Calculer sur une colonne" });
    const table = preview.getByRole("combobox", { name: "Table" });
    await expect.element(table).toHaveValue("orders");
    expect(await optionsOf(table)).toEqual(["orders"]);
    await menu.getByRole("option", { name: "Calculer sur une colonne", exact: true }).click();
    // Its first column of numbers, as a number, 0 with no row: as the formatter writes it.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    await this.mark(order.id);\n    const total = await this.total();\n  }");
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async total() {\n    const [row] = await this.db\n      .select({ total: sum(ordersTable.total_cents).mapWith(Number) })\n      .from(ordersTable);\n    return row?.total ?? 0;\n  }\n}",
    );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bsum\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "total · Calculer sur une colonne" });
    await expect
      .element(
        drawer.getByText(
          "Elle rend le résultat du calcul sur la colonne : 0 quand aucune ligne ne remplit ses conditions.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(drawer.getByRole("group", { name: /^Si aucune ligne/ }).query()).toBeNull();

    // The columns of numbers of its table, an integer or a decimal.
    const summed = drawer.getByRole("combobox", { name: "Sur la colonne" });
    await expect.element(summed).toHaveValue("total_cents");
    expect(await optionsOf(summed)).toEqual(["total_cents", "tip"]);
    await pick(summed, "tip");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ total: sum(ordersTable.tip).mapWith(Number) })");

    // (#527) The calculation: its sum, average, smallest or largest value.
    const calculation = drawer.getByRole("combobox", { name: "Calcul" });
    await expect.element(calculation).toHaveValue("sum");
    // In words, not the names of the functions of the code (feedback p. 20).
    expect(
      calculation
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["Somme", "Moyenne", "Minimum", "Maximum"]);
    await calculation.selectOptions("avg");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ total: avg(ordersTable.tip).mapWith(Number) })");
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bavg\b[^}]*\} from "drizzle-orm";/);
  });

  it("keeps the rows in the menu when the project has no table, and offers to create one", async () => {
    worker.use(http.get("*/projects/:projectId/repository/index", () => indexOf(INDEXED)));
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    // The owner's ask of 2026-12-09: the rows stay, and create the table they need.
    const rows = menu.getByRole("group", { name: "Données" });
    await expect.element(rows).toBeVisible();
    expect(rows.getByRole("option").elements().map(label)).toEqual([
      "Lire une ligne",
      "Lire des lignes",
      "Compter des lignes",
      "Calculer sur une colonne",
      "Insérer une ligne",
      "Insérer ou mettre à jour une ligne",
      "Mettre à jour",
      "Supprimer des lignes",
    ]);
    await menu.getByRole("combobox", { name: "Filtrer les blocs" }).fill("Mettre à jour");
    // The upsert matches the filter too, and comes first: point at the update itself.
    await menu.getByRole("option", { name: "Mettre à jour", exact: true }).hover();
    await expect
      .element(
        menu
          .getByRole("region", { name: "Aperçu : Mettre à jour" })
          .getByRole("button", { name: "Nouvelle table…" }),
      )
      .toBeVisible();
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();
  });
});
