/** What the two capture scripts share: a signed in page in one language, and writing a picture. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { Browser, Page } from "@playwright/test";

import { ACCOUNT, WEB, type Language } from "#docs-images/config";

/** Where the pictures of the guide are kept. */
export const OUT = resolve(process.env.DOCS_IMAGES_DIR ?? "../../docs/user/images");
const THEME = process.env.DOCS_THEME ?? "dark";

/** A part of the page, in CSS pixels. */
export type Box = { x: number; y: number; width: number; height: number };

const written: string[] = [];

/** A picture of a part of the page, written as WebP. */
export async function still(page: Page, file: string, clip: Box): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "docs-"));
  const png = join(scratch, "shot.png");
  await page.screenshot({ path: png, clip });
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-quality", "88", file]);
  rmSync(scratch, { recursive: true });
  written.push(file);
}

/** A page of the example account, in one language and on the chosen theme. */
export async function signedIn(browser: Browser, language: Language): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: language,
  });
  await context.addInitScript(
    (preferences) =>
      localStorage.setItem("neithly-studio.preferences", JSON.stringify(preferences)),
    { language, theme: THEME },
  );
  const session = await context.request.post(`${WEB}/api/session`, {
    data: { email: ACCOUNT.email, password: ACCOUNT.password },
    headers: { origin: WEB },
  });
  if (!session.ok()) {
    throw new Error(`Sign in: ${session.status()}`);
  }
  return context.newPage();
}

/** Lists what was written, with its weight. */
export function report(): void {
  for (const file of written) {
    console.log(`${Math.round(statSync(file).size / 1024)} KB  ${file}`);
  }
}

export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2500);
}
