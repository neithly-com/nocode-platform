/**
 * Takes the screenshots of the Packages tab, of Takes the screenshots of the Packages tab, of the documentation of a route and of a transaction,
 * in each language: `node docs-images/packages-routes.ts`, on the project of `seed.ts`. The
 * controller they show is written as a draft, so the script can run again. Needs `ffmpeg`, and
 * npm within reach.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";

import { OUT, report, signedIn, still } from "#docs-images/browser";
import { LANGUAGES, PROJECT, WEB, type Language } from "#docs-images/config";
import { mcp } from "#docs-images/mcp";

const PACKAGE = "nanoid";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";

const WORDS = {
  en: {
    packages: "Packages",
    search: "Search a package on npm",
    documentation: "Documentation",
    steps: "Steps",
  },
  fr: {
    packages: "Paquets",
    search: "Chercher un paquet sur npm",
    documentation: "Documentation",
    steps: "Étapes",
  },
} as const;

async function writeController(): Promise<void> {
  const { call, close } = await mcp("/session");
  const { projects } = JSON.parse(await call("list_projects", {})) as {
    projects: { id: string; slug: string }[];
  };
  await call("write_file", {
    projectId: projects.find((one) => one.slug === PROJECT.slug)!.id,
    branch: "dev",
    path: CONTROLLER,
    content: readFileSync("docs-images/project/orders.controller.ts.txt", "utf8"),
  });
  close();
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2500);
}

async function scenes(page: Page, language: Language): Promise<void> {
  const words = WORDS[language];
  const file = (name: string) => join(OUT, language, `${name}.webp`);
  const editor = `${WEB}/projects/${PROJECT.slug}/editor`;

  // Narrower, the column of the package page goes under its text: it is still changing (#1891).
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.goto(editor);
  await settle(page);
  await page.getByRole("tab", { name: words.packages }).click();
  await page.getByPlaceholder(words.search).fill(PACKAGE);
  await page.getByText(PACKAGE, { exact: true }).first().click();
  await settle(page);
  await page.waitForTimeout(3000);
  // The editor alone: the explorer and what it opens.
  await still(page, file("packages-page"), { x: 225, y: 46, width: 955, height: 754 });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${editor}?path=${encodeURIComponent(CONTROLLER)}`);
  await settle(page);
  // The list of the routes and the chart of the chosen one.
  const routes = { x: 495, y: 46, width: 785, height: 754 };
  await page.getByRole("tab", { name: words.documentation }).click();
  await settle(page);
  await still(page, file("routes-documentation"), routes);

  await page.getByRole("button", { name: /\/orders\/:id\/pay/ }).click();
  await page.getByRole("tab", { name: words.steps }).click();
  await page.waitForTimeout(2000);
  await still(page, file("routes-transaction"), routes);
}

await writeController();
const browser = await chromium.launch();
for (const language of LANGUAGES) {
  mkdirSync(join(OUT, language), { recursive: true });
  const page = await signedIn(browser, language);
  await scenes(page, language);
  await page.context().close();
}
await browser.close();
report();
