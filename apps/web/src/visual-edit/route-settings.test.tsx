// The Settings tab of a route: its address, who may call it and the status of its answer are read
// from its controller and written back to it (#1626).
import "../styles.css";
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { setPreferences } from "#src/lib/preferences";
import { renderApp } from "#src/testing";
import { code, pause, served, SOON } from "#src/visual-edit/fixtures";

const CTRL = "apps/api/src/clients/clients.controller.ts";
const text = `import { Controller, Get, Inject } from "@nestjs/common";
import { type Db, clientsTable } from "@repo/db";
import { DB } from "#src/database";

@Controller("clients")
export class ClientsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async list() {
    return this.db.select().from(clientsTable);
  }
}
`;
const opened = async () => {
  await page.viewport(1500, 1100);
  served.shipOrder = text;
  setPreferences({ editorView: "organigram" });
  await renderApp(`/projects/boutique/editor?path=${CTRL}`, { keepPreferences: true });
  await expect
    .poll(() => page.getByRole("tab", { name: "Réglages" }).elements().length, SOON)
    .toBe(1);
  await page.getByRole("tab", { name: "Réglages" }).click();
  await pause(300);
};

it("shows the address, access and answer of the route read from its code", async () => {
  await opened();
  await expect.element(page.getByLabelText("Méthode")).toHaveValue("GET");
  await expect.element(page.getByRole("heading", { name: "Accès" })).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Réponse" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Supprimer la route/ })).toBeVisible();
});

it("writes the access of the route in its controller", async () => {
  await opened();
  await page.getByRole("combobox", { name: "Accès" }).selectOptions("key");
  await expect.poll(code, SOON).toMatch(/@ForKey\(\)/);
});

it("writes the status of the answer", async () => {
  await opened();
  await page.getByRole("combobox", { name: "Réponse" }).selectOptions("202");
  await expect.poll(code, SOON).toMatch(/@HttpCode\(202\)/);
});

it("writes the method and the path of the route", async () => {
  await opened();
  await page.getByRole("combobox", { name: "Méthode" }).selectOptions("POST");
  await expect.poll(code, SOON).toMatch(/@Post\(\)/);
  // The fields start again from what the code now says; typing before that would be lost.
  await expect.element(page.getByRole("combobox", { name: "Méthode" })).toHaveValue("POST");
  const path = page.getByRole("textbox", { name: "Chemin" });
  await expect.element(path).toBeEnabled();
  await path.fill("/clients/archive");
  path.element().blur();
  await expect.poll(code, SOON).toMatch(/@Post\("archive"\)/);
});
