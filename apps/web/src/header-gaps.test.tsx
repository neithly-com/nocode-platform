// The bar at the top of the editor: the same gap between every block right of the crumbs (the
// state of the project, of the branch, the separator, what acts), the owner saw 4, 11, 4 and 8 px.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SOON = { timeout: 5000 };
// `gap-2`: 0.5 rem, whatever the size of the text of the page.
const gap = () => parseFloat(getComputedStyle(document.documentElement).fontSize) / 2;

let repository: Repository = localRepository;
let withProblems = false;

const problems = () =>
  withProblems
    ? [
        {
          severity: "error",
          code: "route-captured",
          key: "problem.routeCaptured",
          values: { route: "GET /orders/new", other: "GET /orders/:id" },
          message: "The route GET /orders/new never receives a request.",
          path: "README.md",
        },
        {
          severity: "warning",
          code: "route-may-be-captured",
          key: "problem.routeMaybeCaptured",
          values: { route: "GET /orders/new", other: "GET /:id", file: "root.controller.ts" },
          message: "The route GET /orders/new may never receive a request.",
          path: "README.md",
        },
      ]
    : [];

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", () =>
    HttpResponse.json({ problem: "not_found" }, { status: 404 }),
  ),
  http.get("*/projects/:projectId/repository/files", () =>
    HttpResponse.json({ branch: "main", paths: ["README.md"], truncated: false }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      elements: [],
      problems: problems(),
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", () =>
    HttpResponse.json({ branch: "main", path: "", entries: [] }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    return HttpResponse.json({
      branch: "main",
      path,
      sha: "a".repeat(40),
      commit: HEAD,
      size: 2,
      encoding: "utf-8",
      content: "# a",
    });
  }),
);

/** The gaps, in px, between the blocks of the bar that come after the crumbs, left to right. */
const gapsOfBar = () => {
  const header = document.querySelector("header")!;
  // Everything right of the crumbs and their help button.
  const crumbs = header.querySelector("nav")!.parentElement!;
  const blocks = [...header.querySelectorAll<HTMLElement>("button, a, [role=separator]")]
    .filter((el) => !crumbs.contains(el))
    .filter((el) => el.checkVisibility())
    .map((el) => el.getBoundingClientRect())
    .filter((rect) => rect.width > 0)
    .toSorted((a, b) => a.left - b.left);
  return blocks.slice(1).map((rect, i) => rect.left - blocks[i]!.right);
};

describe("the bar of the editor", () => {
  it.each([
    { name: "no remote, no problem", linked: false, errors: false, width: 1440 },
    { name: "no remote, problems", linked: false, errors: true, width: 1440 },
    { name: "a remote, no problem", linked: true, errors: false, width: 1440 },
    { name: "a remote, problems", linked: true, errors: true, width: 1440 },
    { name: "no remote, problems, narrow", linked: false, errors: true, width: 1024 },
    { name: "a remote, no problem, narrow", linked: true, errors: false, width: 1024 },
  ])("has one gap between its blocks: $name", async ({ linked, errors, width }) => {
    repository = linked ? linkedRepository : localRepository;
    withProblems = errors;
    await page.viewport(width, 800);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await renderApp("/projects/boutique/editor?path=README.md");
    await expect.element(screen.getByRole("group", { name: /^État de/ }), SOON).toBeVisible();
    if (errors) {
      await expect.element(screen.getByRole("button", { name: /erreur/ }), SOON).toBeVisible();
    }
    await expect.poll(() => gapsOfBar().length, SOON).toBeGreaterThan(2);
    const gaps = gapsOfBar();
    console.log(`GAPS ${width} ${linked} ${errors}: ${gaps.map((g) => g.toFixed(1)).join(" ")}`);
    for (const one of gaps) expect(Math.abs(one - gap())).toBeLessThan(0.6);
  });
});
