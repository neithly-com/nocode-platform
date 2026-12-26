// A transaction of a route is a block that holds blocks, added and filled from the same menu as
// the others, and what is put in it is written through `tx` (#1666).
import "../styles.css";
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { setPreferences } from "#src/lib/preferences";
import { renderApp } from "#src/testing";
import { code, pause, served, SOON } from "#src/visual-edit/fixtures";

const CTRL = "apps/api/src/clients/clients.controller.ts";
const file = (inside: string) => `import { Controller, Get, Inject } from "@nestjs/common";
import { type Db, clientsTable } from "@repo/db";
import { DB } from "#src/database";

@Controller("clients")
export class ClientsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async list() {
    await this.db.transaction(async (tx) => {${inside}});
    return [];
  }
}
`;
const opened = async (text: string) => {
  await page.viewport(1500, 1100);
  served.shipOrder = text;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await pause(3000);
};

it("shows a transaction of a route with the block it holds", async () => {
  await opened(file('\n      await tx.insert(clientsTable).values({ name: "x" });\n    '));
  await expect.element(page.getByRole("button", { name: /^transaction/ })).toBeVisible();
});

it("adds a block in an empty transaction, and offers no transaction nor launch there", async () => {
  await opened(file(""));
  await page.getByRole("button", { name: /Ajouter dans la transaction/ }).click();
  const menu = page.getByRole("dialog", { name: /transaction/ });
  await expect
    .element(menu.getByRole("option", { name: "Étape de code", exact: true }))
    .toBeVisible();
  for (const refused of ["Transaction", "Lancer un workflow"]) {
    await expect
      .element(menu.getByRole("option", { name: refused, exact: true }))
      .not.toBeInTheDocument();
  }
  await menu.getByRole("option", { name: "Étape de code", exact: true }).click();
  await expect.poll(code, SOON).toMatch(/transaction\(async \(tx\) => \{\s+const result = null;/);
});

it("adds a Transaction block after a part of the route", async () => {
  await opened(file(""));
  await page.getByRole("button", { name: /^transaction/ }).click();
  await page.getByRole("button", { name: "Ajouter après" }).click();
  await page
    .getByRole("dialog", { name: /^Ajouter après/ })
    .getByRole("option", { name: "Transaction", exact: true })
    .click();
  await expect.poll(() => (code()?.match(/this\.db\.transaction\(/g) ?? []).length, SOON).toBe(2);
});

it("puts a block of a route in a transaction from the right-click menu, written through tx", async () => {
  await opened(`import { Controller, Get, Inject } from "@nestjs/common";
import { type Db, clientsTable } from "@repo/db";
import { DB } from "#src/database";

@Controller("clients")
export class ClientsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async list() {
    await this.db.delete(clientsTable);
    return [];
  }
}
`);
  await page.getByRole("button", { name: /^clients / }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mettre dans un bloc", exact: true }).click();
  await page.getByRole("menuitem", { name: "Transaction", exact: true }).click();
  await expect.poll(code, SOON).toContain("await this.db.transaction(async (tx) => {");
  expect(code()).toContain("await tx.delete(clientsTable);");
  expect(code()).not.toContain("@repo/workflow");
});
