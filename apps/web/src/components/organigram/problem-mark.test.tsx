import type { OutlineNode } from "@repo/element-index";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import "../../styles.css";
import {
  MissingColumnsContext,
  type NodeProblem,
  ProblemMark,
  ProblemsContext,
} from "./problem-mark";

const code: OutlineNode = { kind: "code", at: { from: 10, to: 40, line: 1, endLine: 1 } };
const group: OutlineNode = {
  kind: "try",
  at: { from: 0, to: 100, line: 1, endLine: 1 },
  try: [],
  catch: [],
  finally: [],
};
const problem = (severity: "error" | "warning", from: number): NodeProblem => ({
  key: "problem.unknown",
  message: `A ${severity} here`,
  severity,
  at: { from, to: from + 1 },
});

function shown(node: OutlineNode, problems: NodeProblem[]) {
  return render(
    <ProblemsContext value={problems}>
      <ProblemMark node={node} />
    </ProblemsContext>,
  );
}

test("(#509) a part with an error carries a mark named for it", async () => {
  await shown(code, [problem("error", 20)]);
  await expect.element(page.getByRole("img", { name: "Erreur : A error here" })).toBeVisible();
});

test("(#509) a part with only a warning carries a warning mark", async () => {
  await shown(code, [problem("warning", 20)]);
  await expect
    .element(page.getByRole("img", { name: "Avertissement : A warning here" }))
    .toBeVisible();
});

test("(#509) an error comes before a warning on the same part", async () => {
  await shown(code, [problem("warning", 15), problem("error", 30)]);
  await expect.element(page.getByRole("img", { name: /^Erreur/ })).toBeVisible();
  await expect.element(page.getByRole("img", { name: /^Avertissement/ })).not.toBeInTheDocument();
});

test("(#509) a part with no problem in it has no mark", async () => {
  await shown(code, [problem("error", 70)]);
  await expect.element(page.getByRole("img")).not.toBeInTheDocument();
});

/** The blocks with a condition from 0 to 9, and `code` as the only part they hold. */
const conditioned: OutlineNode[] = [
  { kind: "for", at: group.at, over: "", while: "Math.random() > 0.5", body: [code] },
  {
    kind: "if",
    at: group.at,
    condition: "Math.random() > 0.5",
    checks: [],
    whenTrue: [],
    whenFalse: [code],
  },
  {
    kind: "switch",
    at: group.at,
    subject: "Math.random()",
    cases: [{ labels: [], isDefault: true, at: code.at, body: [code] }],
  },
];

test.each(conditioned)(
  "(#1116) a block is marked for its condition, not for its parts: $kind",
  async (block) => {
    const screen = await shown(block, [problem("warning", 20), problem("error", 5)]);
    await expect.element(page.getByRole("img", { name: "Erreur : A error here" })).toBeVisible();
    await screen.rerender(
      <ProblemsContext value={[problem("error", 20)]}>
        <ProblemMark node={block} />
      </ProblemsContext>,
    );
    await expect.element(page.getByRole("img")).not.toBeInTheDocument();
  },
);

const loop: OutlineNode = { kind: "for", at: group.at, over: "input.lines", body: [code] };

test.each([group, loop])(
  "(#509) a block has no mark for what is in its parts: $kind",
  async (block) => {
    await shown(block, [problem("error", 20)]);
    await expect.element(page.getByRole("img")).not.toBeInTheDocument();
  },
);

test("a problem says itself in the console's own tooltip, not the native title", async () => {
  const { container } = await shown(code, [problem("warning", 20)]);
  expect(container.querySelector("title")).toBeNull();
  await page.getByRole("img", { name: "Avertissement : A warning here" }).hover();
  await expect.element(page.getByText("A warning here"), { timeout: 3000 }).toBeVisible();
});

test("(#1955) a step that lacks required columns names each of them, unless the index has an error", async () => {
  const lacking = () => ["client", "total_cents"];
  const screen = await render(
    <MissingColumnsContext value={lacking}>
      <ProblemMark node={code} />
    </MissingColumnsContext>,
  );
  await expect
    .element(
      page.getByRole("img", {
        name: "Erreur : Colonnes obligatoires sans valeur : client, total_cents. Ouvrez l'étape pour les remplir.",
      }),
    )
    .toBeVisible();
  await screen.rerender(
    <MissingColumnsContext value={lacking}>
      <ProblemsContext value={[problem("error", 20)]}>
        <ProblemMark node={code} />
      </ProblemsContext>
    </MissingColumnsContext>,
  );
  await expect.element(page.getByRole("img", { name: "Erreur : A error here" })).toBeVisible();
});
