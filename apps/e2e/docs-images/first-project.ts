/**
 * Takes the screenshots of « Your first project », in each language, by doing what the page says on
 * a project of its own, deleted at the end (the commit window is that of the project of `clinic.ts`): `node docs-images/first-project.ts`. Needs `ffmpeg`.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";

import { OUT, report, signedIn, still, settle } from "#docs-images/browser";
import { LANGUAGES, WEB, type Language } from "#docs-images/config";

const WORDS = {
  en: {
    project: "Vet clinic",
    newProject: "New project",
    create: "Create the project",
    newWorkflow: "New workflow",
    name: "Name",
    path: "Path",
    createWorkflow: "Create",
    changes: /^Changes · /,
    secondName: "Welcome",
    message: "Add the welcome route",
  },
  fr: {
    project: "Clinique vétérinaire",
    newProject: "Nouveau projet",
    create: "Créer le projet",
    newWorkflow: "Nouveau workflow",
    name: "Nom",
    path: "Chemin",
    createWorkflow: "Créer",
    changes: /^Changements · /,
    secondName: "Bienvenue",
    message: "Ajouter la route de bienvenue",
  },
} as const;

type Listed = { projects: { id: string; name: string; slug: string }[] };

async function remove(page: Page, name: string): Promise<void> {
  const listed = await page.request.get(`${WEB}/api/projects`);
  const { projects } = (await listed.json()) as Listed;
  for (const project of projects.filter((one) => one.name === name)) {
    await page.request.delete(`${WEB}/api/projects/${project.id}`, { headers: { origin: WEB } });
  }
}

/** A picture of the last window opened. */
async function windowPicture(page: Page, file: string): Promise<void> {
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor();
  await page.waitForTimeout(600);
  await still(page, file, (await dialog.boundingBox())!);
}

async function scenes(page: Page, language: Language): Promise<void> {
  const words = WORDS[language];
  const file = (name: string) => join(OUT, language, `first-project-${name}.webp`);
  const dialog = page.getByRole("dialog").last();
  await remove(page, words.project);

  await page.goto(WEB);
  await settle(page);
  await page.getByText(words.newProject, { exact: true }).first().click();
  await page.getByRole("textbox").first().fill(words.project);
  await page.waitForTimeout(600);
  await still(page, file("create"), { x: 413, y: 62, width: 669, height: 482 });
  await page.getByRole("button", { name: words.create }).click();
  await page.waitForTimeout(8000);
  const listed = await page.request.get(`${WEB}/api/projects`);
  const { projects } = (await listed.json()) as Listed;
  const made = projects.find((one) => one.name === words.project)!;
  await page.goto(`${WEB}/projects/${made.slug}/editor`);
  await settle(page);
  await page.getByRole("button", { name: words.newWorkflow }).click();
  await dialog.getByLabel(words.name, { exact: true }).fill("Hello");
  await dialog.getByLabel(words.path, { exact: true }).fill("/hello");
  await dialog.getByRole("button", { name: words.createWorkflow, exact: true }).click();
  await settle(page);
  await page.waitForTimeout(4000);
  await still(page, file("editor"), { x: 0, y: 0, width: 1280, height: 800 });

  await remove(page, words.project);
  await commitWindow(page, language);
}

/**
 * The window of a commit, on the filled project of `clinic.ts`: the first commit of a new project
 * holds the whole API, too long a list to show what the window is for.
 */
async function commitWindow(page: Page, language: Language): Promise<void> {
  const words = WORDS[language];
  const dialog = page.getByRole("dialog").last();
  const listed = await page.request.get(`${WEB}/api/projects`);
  const { projects } = (await listed.json()) as Listed;
  const slug = process.env.DOCS_PROJECT ?? "les-trois-pattes";
  const clinic = projects.find((one) => one.slug === slug)!;
  const drafts = `${WEB}/api/projects/${clinic.id}/repository/drafts/branch?branch=dev`;
  const discard = () => page.request.delete(drafts, { headers: { origin: WEB } });
  await discard();
  await page.goto(`${WEB}/projects/${slug}/editor`);
  await settle(page);
  await page.getByRole("button", { name: words.newWorkflow }).click();
  await dialog.getByLabel(words.name, { exact: true }).fill(words.secondName);
  await dialog.getByLabel(words.path, { exact: true }).fill("/welcome");
  await dialog.getByRole("button", { name: words.createWorkflow, exact: true }).click();
  await settle(page);
  await page.getByRole("button", { name: words.changes }).first().click();
  await dialog.getByRole("textbox").first().fill(words.message);
  await page.waitForTimeout(12_000);
  await windowPicture(page, join(OUT, language, "first-project-commit.webp"));
  await discard();
}

const browser = await chromium.launch();
for (const language of LANGUAGES) {
  mkdirSync(join(OUT, language), { recursive: true });
  const page = await signedIn(browser, language);
  await scenes(page, language);
  await page.context().close();
}
await browser.close();
report();
