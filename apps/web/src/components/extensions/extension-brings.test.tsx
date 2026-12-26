import "#src/styles.css";
import { Plug, Table2 } from "lucide-react";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { BringsList, type BringsKind } from "#src/components/extensions/extension-brings";
import { showLanguage } from "#src/i18n/i18n";

const item = (name: string, more: Partial<BringsKind["items"][number]> = {}) => ({
  key: name,
  name,
  code: true,
  ...more,
});

// More than six things in all: the groups are folded but one.
const kinds: BringsKind[] = [
  {
    id: "tables",
    label: "Tables",
    icon: Table2,
    color: "slate",
    items: ["a", "b", "c", "d"].map((name) => item(name)),
  },
  {
    id: "routes",
    label: "Routes",
    icon: Plug,
    color: "blue",
    items: [
      item("GET /billing/payments", { alert: true, tag: "Taken", note: "Already served by x.ts" }),
      item("POST /billing/webhook"),
      item("GET /billing/payments/:id"),
    ],
  },
];

it("opens the group that holds an alert and says its count beside the number of items", async () => {
  await showLanguage("en");
  const screen = await render(<BringsList kinds={kinds} />);
  // The first group is folded, the one with an alert is open, with its mark on the line.
  await expect.element(screen.getByText("Taken")).toBeVisible();
  await expect.element(screen.getByText("a", { exact: true })).not.toBeVisible();
  await expect.element(screen.getByLabelText("1 to look at")).toBeVisible();
});

it("shows the alert of a folded group too", async () => {
  await showLanguage("en");
  const screen = await render(
    <BringsList
      kinds={[{ ...kinds[0]!, items: [item("a", { alert: true }), ...kinds[0]!.items] }, kinds[1]!]}
    />,
  );
  // Two groups hold an alert: the first is open, the other is folded and still says it.
  await expect.element(screen.getByLabelText("1 to look at").nth(1)).toBeVisible();
});
