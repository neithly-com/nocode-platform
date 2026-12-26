import "./styles.css";
import { readFile } from "@repo/element-index";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  getListProjectsMockHandler,
  getReadElementIndexMockHandler,
} from "#src/api/generated/api.msw";
import { ElementsExplorer } from "#src/components/elements-explorer";
import { getPreferences, resetPreferences } from "#src/lib/preferences";
import { project } from "#src/test-fixtures";
import { mockApi } from "#src/testing";

// The versions a workflow keeps (#1321): one row for the latest, the older ones folded under it.

const source = (
  slug: string,
  name: string,
  version: number,
) => `import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({
  slug: "${slug}",
  name: "${name}",
  version: ${version},
  trigger: { type: "manual" },
})
export class W${version} {
  async run() {
    return { ok: true };
  }
}
`;
const file = (path: string, slug: string, name: string, version: number) =>
  readFile(path, source(slug, name, version)).elements;
const dir = "apps/api/src/booking/";
const elements = [
  ...file(`${dir}book.workflow.ts`, "book", "Book appointment", 1),
  ...file(`${dir}confirm.v1.workflow.ts`, "confirm", "Confirm booking", 1),
  ...file(`${dir}confirm.v2.workflow.ts`, "confirm", "Confirm booking", 2),
  ...file(`${dir}confirm.workflow.ts`, "confirm", "Confirm booking", 3),
];

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadElementIndexMockHandler({
    branch: "dev",
    head: "a".repeat(40),
    elements: elements as never,
    problems: [],
    oldVersionColumns: [],
    permissionUses: [],
    truncated: false,
  }),
);

const explorer = (selected?: string, onOpen: (path: string) => void = () => {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ElementsExplorer projectId={project.id} branch="dev" selected={selected} onOpen={onOpen} />
    </QueryClientProvider>,
  );

describe("the versions in the list of elements", () => {
  it("shows one row for a workflow kept in several versions, the latest, numbered", async () => {
    const screen = await explorer();
    await expect.element(screen.getByText("v3 · actuelle")).toBeVisible();
    expect(screen.getByRole("button", { name: /Confirm booking/ }).elements()).toHaveLength(2);
    await expect
      .element(screen.getByRole("heading", { name: /Workflows/ }))
      .toMatchTextContent(/· 2/);
    expect(screen.getByText("v2").elements()).toHaveLength(0);
  });

  it("unfolds the older versions under it, and opens the one clicked", async () => {
    const opened: string[] = [];
    const screen = await explorer(undefined, (path) => opened.push(path));
    await userEvent.click(
      screen.getByRole("button", { name: "Afficher les anciennes versions de Confirm booking" }),
    );
    await expect.element(screen.getByText("v2", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("v1", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByText("v2", { exact: true }));
    expect(opened).toEqual([`${dir}confirm.v2.workflow.ts`]);
  });

  it("keeps an older version in view while its file is the one open", async () => {
    const screen = await explorer(`${dir}confirm.v1.workflow.ts`);
    await expect.element(screen.getByText("v1", { exact: true })).toBeVisible();
  });
});

describe("folding a group of the list of elements", () => {
  beforeEach(() => resetPreferences(["elementsFolded"]));

  it("folds and unfolds a group by its title, the chevron at the right edge", async () => {
    const screen = await explorer();
    const title = screen.getByRole("button", { name: /Workflows/ });
    await expect.element(title).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Book appointment")).toBeVisible();
    await userEvent.click(title);
    await expect.element(title).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("Book appointment")).not.toBeVisible();
    // The count stays in the title of a folded group; the chevron is the last thing in its row.
    await expect.element(title).toMatchTextContent(/Workflows\s*· 2/);
    const row = title.element() as HTMLElement;
    const chevron = row.querySelector("svg:last-of-type")!.getBoundingClientRect();
    expect(Math.round(row.getBoundingClientRect().right - chevron.right)).toBeLessThanOrEqual(8);
    await userEvent.click(title);
    await expect.element(screen.getByText("Book appointment")).toBeVisible();
  });

  it("keeps a folded group folded from one visit to the next, by project", async () => {
    const first = await explorer();
    await userEvent.click(first.getByRole("button", { name: /Workflows/ }));
    expect(getPreferences().elementsFolded[project.id]).toEqual(["workflow"]);
    await first.unmount();
    const again = await explorer();
    await expect
      .element(again.getByRole("button", { name: /Workflows/ }))
      .toHaveAttribute("aria-expanded", "false");
  });

  // The group of the open file used to stay open whatever was clicked: the title looked dead (24 Dec).
  it("folds the group of the open file when its title is pressed, by mouse and by keyboard", async () => {
    const screen = await explorer(`${dir}book.workflow.ts`);
    const title = screen.getByRole("button", { name: /Workflows/ });
    await userEvent.click(title);
    await expect.element(title).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("Book appointment")).not.toBeVisible();
    // The whole row answers: the chevron at its edge as well as its text.
    const chevron = (title.element() as HTMLElement).querySelector("svg:last-of-type")!;
    await userEvent.click(chevron);
    await expect.element(title).toHaveAttribute("aria-expanded", "true");
    (title.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(title).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard(" ");
    await expect.element(title).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the group of a file that is opened, so the viewer sees where they are", async () => {
    const first = await explorer();
    await userEvent.click(first.getByRole("button", { name: /Workflows/ }));
    await first.unmount();
    const screen = await explorer(`${dir}book.workflow.ts`);
    await expect
      .element(screen.getByRole("button", { name: /Workflows/ }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Book appointment")).toBeVisible();
  });
});
