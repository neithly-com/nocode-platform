// The form of an event in the editor (V3-evenement-table): its description, its payload field by
// field (G3), whose constraints change in their popover, and the workflows of the branch that emit
// it, start on it or wait for it, by application. Its code is a switch away.
import "./styles.css";
import { HttpResponse, http, ws } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = (line: number) => ({ from: line * 10, to: line * 10 + 5, line, endLine: line + 3 });
const SOON = { timeout: 5000 };
/** A tooltip shows after a short delay of hovering its button. */
const TIP = { timeout: 5000 };

const ORDER_PAID = "apps/api/src/orders/events/order-paid.event.ts";
/** An event whose schema and name the reader does not read. */
const LOOSE = "apps/api/src/orders/events/loose.event.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
/** An event whose fields have documentation: as a text, as code, in `.meta`. */
const DOCUMENTED = "apps/api/src/orders/events/order-shipped.event.ts";
/** An event of an extension: another writing, which the form does not know (ADR 0097). */
const OF_EXTENSION = "packages/acme--stripe/src/payment-received.event.ts";

const files: Record<string, string> = {
  [OF_EXTENSION]: `import { event } from "@repo/extension-sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string() });
`,
  [ORDER_PAID]: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPaidEvent = defineEvent(
  "order.paid",
  z.object({
    order_id: z.uuid(),
    amount: z.int().positive(),
    lines: z.array(z.object({ sku: z.string() })).min(1),
  }),
  { description: "Commande payée" },
);
`,
  [LOOSE]: `import { defineEvent } from "@repo/workflow";

import { looseSchema } from "#src/orders/loose";

const NAME = "order.loose";
export const looseEvent = defineEvent(NAME, looseSchema);
`,
  [DOCUMENTED]: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

import { AMOUNT_DOC } from "#src/orders/docs";

export const orderShippedEvent = defineEvent(
  "order.shipped",
  z.object({
    order_id: z.uuid().describe("La commande expédiée"),
    amount: z.int().describe(AMOUNT_DOC),
    note: z.string().meta({ description: "Une note" }),
  }),
);
`,
  [CHECKOUT]: `@Workflow({ slug: "checkout", trigger: { type: "http" } })
export class CheckoutWorkflow {
  async run() {}
}
`,
};

/** A workflow of the index, its relations to events given. */
const workflow = (
  path: string,
  slug: string,
  relations: { event?: string; emits?: string[]; waits?: string[] },
) => ({
  kind: "workflow" as const,
  path,
  at: at(3),
  slug,
  version: 1,
  trigger:
    relations.event === undefined
      ? { type: "http" as const }
      : { type: "event" as const, event: relations.event },
  emits: relations.emits ?? [],
  waits: relations.waits ?? [],
});

const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  permissionUses: [],
  truncated: false,
  elements: [
    workflow(CHECKOUT, "checkout", { emits: ["order.paid"] }),
    workflow("apps/api/src/orders/workflows/send-receipt.workflow.ts", "send-receipt", {
      event: "order.paid",
    }),
    workflow("apps/shipping/src/orders/workflows/ship-order.workflow.ts", "ship-order", {
      event: "order.paid",
    }),
    workflow("packages/billing/src/workflows/invoice.workflow.ts", "invoice", {
      event: "order.paid",
    }),
    workflow("apps/api/src/orders/workflows/fulfill-order.workflow.ts", "fulfill-order", {
      waits: ["order.paid"],
    }),
    // Another event: none of its relations is order.paid's.
    workflow("apps/api/src/orders/workflows/refund.workflow.ts", "refund", {
      event: "order.refunded",
      emits: ["order.cancelled"],
    }),
    { kind: "event", path: ORDER_PAID, at: at(4), name: "order.paid", fields: [] },
  ],
  problems: [],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(index)),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({
          branch: "main",
          path,
          sha: "a".repeat(40),
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

const editor = "/projects/boutique/editor";

/** The name of the field of a row of a field table, after its path: the name its field holds. */
const nameIn = (row: Element) => {
  const head = row.querySelector("th");
  return `${head?.textContent ?? ""}${head?.querySelector("input")?.value ?? ""}`;
};

/** What is sent to the formatter, which gives it back as it is; drafts saved as they are. */
const formatsKept = () => {
  const formats: string[] = [];
  worker.use(
    http.post("*/projects/:projectId/repository/format", async ({ request }) => {
      const body = (await request.json()) as { content: string };
      formats.push(body.content);
      return HttpResponse.json({ content: body.content });
    }),
    http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
      const body = (await request.json()) as { path: string; content: string };
      return HttpResponse.json({
        branch: "main",
        path: body.path,
        content: body.content,
        base: HEAD,
        baseSha: "a".repeat(40),
        updatedAt: "2026-12-08T10:00:00.000Z",
      });
    }),
  );
  return formats;
};

describe("the form of an event", () => {
  it("opens on its description, its payload field by field, and the workflows it links by application", async () => {
    // Its form at first: no view chosen yet.
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const view = screen.getByRole("group", { name: "Vue de l'événement" });
    await expect
      .element(view.getByRole("button", { name: "Formulaire" }), SOON)
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("Commande payée", { exact: true })).toBeVisible();

    // Its payload in the table of G3, read from its code in the browser.
    const payload = screen.getByRole("table", { name: "Charge utile" });
    const rows = () =>
      [...payload.element().querySelectorAll("tbody tr")].map((row) => [
        nameIn(row),
        row.querySelector("select")?.selectedOptions[0]?.textContent ??
          row.querySelector("td")?.textContent,
        [...row.querySelectorAll("li")].map((chip) => chip.textContent),
      ]);
    await expect.poll(rows, SOON).toEqual([
      // An uuid and an integer said by their type, as a column says them (J15).
      ["order_id", "uuid", []],
      ["amount", "entier", ["> 0"]],
      ["lines", "objet", ["1 élément min."]],
      ["lines[].sku", "texte", []],
    ]);

    // The workflows it links, by relation, each counted; an application by its name, the folder
    // of another, a package after them.
    const linked = screen.getByRole("region", { name: "Workflows reliés à order.paid" });
    const tabs = linked.getByRole("tablist", { name: "Relations de order.paid" });
    await expect
      .poll(() =>
        [...tabs.element().querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
      )
      .toEqual(["Émis par1", "Écouté par3", "Attendu par1"]);
    const groups = () =>
      [...linked.element().querySelectorAll('[role="tabpanel"]:not([hidden]) section')].map(
        (group) => [
          group.getAttribute("aria-label"),
          [...group.querySelectorAll("li")].map(
            (item) => item.querySelector(".font-semibold")?.textContent,
          ),
        ],
      );
    expect(groups()).toEqual([["API principale", ["checkout"]]]);
    await linked.getByRole("tab", { name: /^Écouté par/ }).click();
    await expect.poll(groups).toEqual([
      ["API principale", ["send-receipt"]],
      ["apps/shipping", ["ship-order"]],
      ["packages/billing", ["invoice"]],
    ]);
    await linked.getByRole("tab", { name: /^Attendu par/ }).click();
    await expect.poll(groups).toEqual([["API principale", ["fulfill-order"]]]);
  });

  it("writes the constraints of a field of its payload from its popover (G3)", async () => {
    const formats: string[] = [];
    const saves: string[] = [];
    worker.use(
      http.post("*/projects/:projectId/repository/format", async ({ request }) => {
        const body = (await request.json()) as { content: string };
        formats.push(body.content);
        return HttpResponse.json({ content: body.content });
      }),
      http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
        const body = (await request.json()) as { path: string; content: string };
        saves.push(body.content);
        return HttpResponse.json({
          branch: "main",
          path: body.path,
          content: body.content,
          base: HEAD,
          baseSha: "a".repeat(40),
          updatedAt: "2026-12-08T10:00:00.000Z",
        });
      }),
    );
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await payload.getByRole("button", { name: "Contraintes de amount" }).click(SOON);
    const amount = screen.getByRole("dialog", { name: "Contraintes · amount" });
    await amount.getByRole("textbox", { name: "Maximum" }).fill("50000");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("amount: z.int().positive().max(50000),");
    await expect
      .element(amount.getByText("Dans le code : z.int().positive().max(50000)"), SOON)
      .toBeVisible();
    await userEvent.keyboard("{Escape}");

    // The field of an object in its list, by its path.
    await payload.getByRole("button", { name: "Contraintes de lines[].sku" }).click();
    const sku = screen.getByRole("dialog", { name: "Contraintes · lines[].sku" });
    await sku.getByRole("textbox", { name: "Longueur min." }).fill("3");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("lines: z.array(z.object({ sku: z.string().min(3) })).min(1),");
    // As typing does: saved as the draft of the event.
    await expect.poll(() => saves.at(-1), SOON).toContain("sku: z.string().min(3)");
  });

  it("adds, renames, types and takes off a field of its payload in its table (G3)", async () => {
    const formats = formatsKept();
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await screen.getByRole("button", { name: "Ajouter un champ" }).click(SOON);
    await expect.poll(() => formats.at(-1), SOON).toContain("field: z.string(),");
    // The new field is last of the payload, after the fields of the objects before it.
    const name = payload.getByRole("textbox", { name: "Nom du champ 5" });
    await expect.element(name, SOON).toHaveFocus();
    await userEvent.keyboard("currency{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("currency: z.string(),");

    // A field of an object in its list, by its path.
    await payload.getByRole("textbox", { name: "Nom du champ 4" }).fill("ref");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("lines: z.array(z.object({ ref: z.string() })).min(1),");
    await expect
      .poll(() => nameIn(payload.element().querySelectorAll("tbody tr")[3]!), SOON)
      .toBe("lines[].ref");

    await payload
      .getByRole("combobox", { name: "Type de currency" })
      .selectOptions("liste de choix");
    await userEvent.keyboard("EUR{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('currency: z.enum(["EUR"]),');
    await payload.getByRole("button", { name: "Retirer le champ order_id" }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("order_id");
    await expect
      .poll(() => [...payload.element().querySelectorAll("tbody tr")].map(nameIn), SOON)
      .toEqual(["amount", "lines", "lines[].ref", "currency"]);
  });

  it("renames a field in the code that reads it too, through TypeScript (L12)", async () => {
    const READER = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
    const read = "export const total = (input: Paid) => ({ amount: input.amount });\n";
    const drafts = new Map<string, string>();
    const opened = new Map<string, string>();
    /** The place of the last word of a text that is `word`, as the protocol counts. */
    const placeOf = (text: string, word: string) => {
      const before = text.slice(0, text.lastIndexOf(word)).split("\n");
      const start = { line: before.length - 1, character: before.at(-1)!.length };
      return { start, end: { ...start, character: start.character + word.length } };
    };
    formatsKept();
    worker.use(
      ws
        .link("ws://*/api/projects/:projectId/repository/lsp")
        .addEventListener("connection", ({ client }) => {
          client.addEventListener("message", (event) => {
            const { id, method, params } = JSON.parse(event.data as string);
            const path = params?.textDocument?.uri.slice("file:///projet/".length);
            const answer = (result: unknown) =>
              client.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
            const text = opened.get(path) ?? "";
            if (method === "initialize") answer({ capabilities: {} });
            else if (method === "textDocument/didOpen") opened.set(path, params.textDocument.text);
            else if (method === "textDocument/didChange") {
              opened.set(path, params.contentChanges[0].text);
            } else if (method === "textDocument/prepareRename") answer(placeOf(text, "amount"));
            else if (method === "textDocument/rename") {
              // It links the key to nothing that reads it.
              const range = placeOf(text, "amount");
              answer({ changes: { [params.textDocument.uri]: [{ range, newText: "total" }] } });
            } else if (method === "textDocument/diagnostic") {
              const gone =
                path === READER &&
                text.includes("input.amount") &&
                !opened.get(ORDER_PAID)?.includes("amount:");
              const items = gone
                ? [{ range: placeOf(text, "amount"), severity: 1, code: 2339 }]
                : [];
              answer({ kind: "full", items });
            } else if (id !== undefined) answer(null);
          });
        }),
      http.post("*/projects/:projectId/repository/search", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          files: [{ path: READER, draft: false, lines: [] }],
          total: 1,
          truncated: false,
          partial: false,
          timedOut: false,
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
      ),
      http.get("*/projects/:projectId/repository/file", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        const content = path === READER ? read : files[path]!;
        const file = { branch: "main", path, sha: "a".repeat(40), commit: HEAD };
        return HttpResponse.json({ ...file, size: content.length, encoding: "utf-8", content });
      }),
      http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
        const body = (await request.json()) as { path: string; content: string };
        drafts.set(body.path, body.content);
        return HttpResponse.json({ ...body, updatedAt: "2026-12-08T10:00:00.000Z" });
      }),
    );
    setPreferences({ eventView: "code" });
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de l'événement" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const payload = screen.getByRole("table", { name: "Charge utile" });
    // A name another field has: refused before TypeScript is asked, which would write it twice.
    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("lines");
    await userEvent.keyboard("{Enter}");
    await expect.element(payload.getByRole("alert"), SOON).toBeVisible();

    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("total");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByText("amount devient total : 2 occurrences dans 2 fichiers."), SOON)
      .toBeVisible();
    // What the workflow answers keeps its own name.
    expect(drafts.get(READER)).toBe(read.replace("input.amount", "input.total"));
    await expect.poll(() => drafts.get(ORDER_PAID), SOON).toContain("total: ");
  });

  it("asks again when the type of the field is chosen while TypeScript renames it, so the code and the form agree (G18)", async () => {
    const opened = new Map<string, string>();
    const renames: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const placeOf = (text: string, word: string) => {
      const before = text.slice(0, text.lastIndexOf(word)).split("\n");
      const start = { line: before.length - 1, character: before.at(-1)!.length };
      return { start, end: { ...start, character: start.character + word.length } };
    };
    const formats = formatsKept();
    worker.use(
      ws
        .link("ws://*/api/projects/:projectId/repository/lsp")
        .addEventListener("connection", ({ client }) => {
          client.addEventListener("message", (event) => {
            const { id, method, params } = JSON.parse(event.data as string);
            const path = params?.textDocument?.uri.slice("file:///projet/".length);
            const answer = (result: unknown) =>
              client.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
            const text = opened.get(path) ?? "";
            if (method === "initialize") answer({ capabilities: {} });
            else if (method === "textDocument/didOpen") opened.set(path, params.textDocument.text);
            else if (method === "textDocument/didChange") {
              opened.set(path, params.contentChanges[0].text);
            } else if (method === "textDocument/prepareRename") answer(placeOf(text, "amount"));
            else if (method === "textDocument/rename") {
              const range = placeOf(text, "amount");
              renames.push(text);
              const reply = () =>
                answer({ changes: { [params.textDocument.uri]: [{ range, newText: "total" }] } });
              // The first answer comes late, after the type was chosen.
              if (renames.length === 1) void held.then(reply);
              else reply();
            } else if (method === "textDocument/diagnostic") answer({ kind: "full", items: [] });
            else if (id !== undefined) answer(null);
          });
        }),
      http.post("*/projects/:projectId/repository/search", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          files: [],
          total: 0,
          truncated: false,
          partial: false,
          timedOut: false,
        }),
      ),
    );
    setPreferences({ eventView: "code" });
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de l'événement" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("total");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => renames.length, SOON).toBe(1);
    await payload.getByRole("combobox", { name: "Type de amount" }).selectOptions("texte");
    await expect.poll(() => formats.at(-1), SOON).toContain("amount: z.string()");
    // The format request leaves before the editor holds the new text. Answering the rename in
    // between is not "typed while it answered": the file is the same when the answer comes, and the
    // form is left with its own conflict. TypeScript is told of the change once the editor has it.
    await expect.poll(() => opened.get(ORDER_PAID), SOON).toContain("amount: z.string()");
    release();

    await expect.poll(() => renames.length, SOON).toBe(2);
    await expect
      .element(screen.getByText("amount devient total : 1 occurrence."), SOON)
      .toBeVisible();
    await expect.element(screen.getByText(/pendant le renommage/)).not.toBeInTheDocument();
  });

  it("adds a field right after a name was typed, while TypeScript still renames (G18)", async () => {
    const opened = new Map<string, string>();
    const placeOf = (text: string, word: string) => {
      const before = text.slice(0, text.lastIndexOf(word)).split("\n");
      const start = { line: before.length - 1, character: before.at(-1)!.length };
      return { start, end: { ...start, character: start.character + word.length } };
    };
    const formats = formatsKept();
    // The formatter answers after the rename: a write that does not wait for it finds the file
    // changed under it, and is refused.
    worker.use(
      http.post("*/projects/:projectId/repository/format", async ({ request }) => {
        const body = (await request.json()) as { content: string };
        formats.push(body.content);
        await new Promise((resolve) => setTimeout(resolve, 400));
        return HttpResponse.json({ content: body.content });
      }),
      ws
        .link("ws://*/api/projects/:projectId/repository/lsp")
        .addEventListener("connection", ({ client }) => {
          client.addEventListener("message", (event) => {
            const { id, method, params } = JSON.parse(event.data as string);
            const path = params?.textDocument?.uri.slice("file:///projet/".length);
            const answer = (result: unknown) =>
              client.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
            const text = opened.get(path) ?? "";
            if (method === "initialize") answer({ capabilities: {} });
            else if (method === "textDocument/didOpen") opened.set(path, params.textDocument.text);
            else if (method === "textDocument/didChange") {
              opened.set(path, params.contentChanges[0].text);
            } else if (method === "textDocument/prepareRename") answer(placeOf(text, "amount"));
            else if (method === "textDocument/rename") {
              const range = placeOf(text, "amount");
              setTimeout(
                () =>
                  answer({
                    changes: { [params.textDocument.uri]: [{ range, newText: "total" }] },
                  }),
                150,
              );
            } else if (method === "textDocument/diagnostic") answer({ kind: "full", items: [] });
            else if (id !== undefined) answer(null);
          });
        }),
      http.post("*/projects/:projectId/repository/search", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          files: [],
          total: 0,
          truncated: false,
          partial: false,
          timedOut: false,
        }),
      ),
    );
    setPreferences({ eventView: "code" });
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de l'événement" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("total");
    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: "Ajouter un champ" }).click();

    // Both land: the name, and the new field after it, with no refusal on the way.
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 5" }), SOON)
      .toBeVisible();
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 2" }))
      .toHaveValue("total");
    await expect.poll(() => formats.at(-1), SOON).toContain("field: z.string(),");
    expect(formats.at(-1)).toContain("total: ");
    expect(screen.getByText(/Le code a changé pendant/).query()).toBeNull();
  });

  it("says that a field is renamed in its file alone while TypeScript does not answer (L12)", async () => {
    const formats = formatsKept();
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("total");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("total: ");
    await expect
      .element(
        screen.getByText(
          "amount devient total dans ce fichier seulement : TypeScript n'est pas prêt à chercher le code qui le lit.",
        ),
        SOON,
      )
      .toBeVisible();
  });

  it("renames a field in its file alone when TypeScript is ready but does not link the name (L12)", async () => {
    // A branch with no dependencies: TypeScript answers, and finds nothing to rename at the key.
    const formats = formatsKept();
    worker.use(
      ws
        .link("ws://*/api/projects/:projectId/repository/lsp")
        .addEventListener("connection", ({ client }) => {
          client.addEventListener("message", (event) => {
            const { id, method } = JSON.parse(event.data as string);
            if (id === undefined) return;
            const result = method === "initialize" ? { capabilities: {} } : null;
            client.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
          });
        }),
    );
    setPreferences({ eventView: "code" });
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de l'événement" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const payload = screen.getByRole("table", { name: "Charge utile" });
    await payload.getByRole("textbox", { name: "Nom du champ 2" }).fill("total");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("total: ");
    await expect
      .element(
        screen.getByText(
          "amount devient total dans ce fichier seulement : TypeScript n'est pas prêt à chercher le code qui le lit.",
        ),
        SOON,
      )
      .toBeVisible();
  });

  it("adds a field to an object of its payload, under its path, and gives a field the type « objet » (G3)", async () => {
    const formats = formatsKept();
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    const names = () => [...payload.element().querySelectorAll("tbody tr")].map(nameIn);

    // The objects of a list: the new field follows the others of the object, its name to type.
    await payload.getByRole("button", { name: "Ajouter un champ à lines" }).click(SOON);
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("lines: z.array(z.object({ sku: z.string(), field: z.string() })).min(1),");
    const name = payload.getByRole("textbox", { name: "Nom du champ 5" });
    await expect.element(name, SOON).toHaveFocus();
    await userEvent.keyboard("qty{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("lines: z.array(z.object({ sku: z.string(), qty: z.string() })).min(1),");
    await expect
      .poll(names, SOON)
      .toEqual(["order_id", "amount", "lines", "lines[].sku", "lines[].qty"]);

    // A field made an object, given a field of its own; with it, it keeps its type.
    await payload.getByRole("combobox", { name: "Type de amount" }).selectOptions("objet");
    await expect.poll(() => formats.at(-1), SOON).toContain("amount: z.object({}),");
    await payload.getByRole("button", { name: "Ajouter un champ à amount" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("amount: z.object({ field: z.string() }),");
    await expect
      .element(payload.getByRole("textbox", { name: "Nom du champ 3" }), SOON)
      .toHaveFocus();
    expect(names().slice(0, 3)).toEqual(["order_id", "amount", "amount.field"]);
    const written = formats.length;
    await payload.getByRole("combobox", { name: "Type de amount" }).selectOptions("texte");
    await expect
      .element(
        payload.getByText("Ce champ est un objet : son type se change dans la vue Code."),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(written);
  });

  it("writes, changes and takes off the documentation of a field of its payload from its popover (G3)", async () => {
    const formats = formatsKept();
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    const button = payload.getByRole("button", { name: "Documentation de amount" });
    await button.click(SOON);
    const popover = screen.getByRole("dialog", { name: "Documentation · amount" });
    const text = popover.getByRole("textbox", { name: "Documentation de amount" });
    await text.fill("Le montant, en centimes");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('amount: z.int().positive().describe("Le montant, en centimes"),');
    // The field is read only while it is written, and the request is seen before the write ends:
    // keys typed now would be lost.
    await expect.element(text).not.toHaveAttribute("readonly");
    // Maj+Entrée goes to the line: a text on two lines is written as a template, in place.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}TTC{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("amount: z.int().positive().describe(`Le montant, en centimes\nTTC`),");
    // The same wait: with " !" lost, the first Échap would close the popover.
    await expect.element(text).not.toHaveAttribute("readonly");
    // The first Échap puts back what is typed, the next closes the popover.
    const written = formats.length;
    await userEvent.keyboard(" !{Escape}");
    await expect.element(text).toHaveValue("Le montant, en centimes\nTTC");
    await expect.element(popover).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popover.query(), SOON).toBeNull();
    expect(formats).toHaveLength(written);
    // Its first line in the tooltip of its button.
    await button.hover();
    await expect
      .element(screen.getByText("Documentation de amount : Le montant, en centimes"), TIP)
      .toBeVisible();

    // Emptied, it is taken off.
    await button.click();
    await text.fill("");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("amount: z.int().positive(),");
    await expect
      .poll(async () => {
        if (popover.query() === null) return null;
        await userEvent.keyboard("{Escape}");
        return popover.query();
      }, SOON)
      .toBeNull();
    await button.hover();
    await expect
      .element(screen.getByText("Documentation de amount", { exact: true }), TIP)
      .toBeVisible();

    // The field of an object in its list, by its path.
    await payload.getByRole("button", { name: "Documentation de lines[].sku" }).click();
    await screen
      .getByRole("dialog", { name: "Documentation · lines[].sku" })
      .getByRole("textbox")
      .fill("La référence de l'article");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'lines: z.array(z.object({ sku: z.string().describe("La référence de l\'article") })).min(1),',
      );
  });

  it("shows a documentation the code gives, and says why it does not write over one in code (G3)", async () => {
    const formats = formatsKept();
    const screen = await renderApp(`${editor}?path=${DOCUMENTED}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    const orderId = payload.getByRole("button", { name: "Documentation de order_id" });
    await orderId.hover();
    await expect
      .element(screen.getByText("Documentation de order_id : La commande expédiée"), TIP)
      .toBeVisible();
    await orderId.click();
    await expect
      .element(
        screen.getByRole("dialog", { name: "Documentation · order_id" }).getByRole("textbox"),
      )
      .toHaveValue("La commande expédiée");
    await userEvent.keyboard("{Escape}");

    // A constant: shown as it is written, changed in the code only.
    await payload.getByRole("button", { name: "Documentation de amount" }).click();
    const amount = screen.getByRole("dialog", { name: "Documentation · amount" });
    await expect.element(amount.getByText("AMOUNT_DOC", { exact: true })).toBeVisible();
    await expect
      .element(amount.getByText("Écrite en code : elle se change dans la vue Code."))
      .toBeVisible();
    expect(amount.getByRole("textbox").query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    // In `.meta(…)`: the reader does not read it, the writer does not write over it.
    await payload.getByRole("button", { name: "Documentation de note" }).click();
    const note = screen.getByRole("dialog", { name: "Documentation · note" });
    await note.getByRole("textbox").fill("Une autre note");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        note.getByText("Sa documentation est écrite en code : elle se change dans la vue Code."),
        SOON,
      )
      .toBeVisible();
    expect(formats).toEqual([]);
  });

  it("draws the name and the type of each field inline, as the cells of its table", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const payload = screen.getByRole("table", { name: "Charge utile" });
    const name = payload.getByRole("textbox", { name: "Nom du champ 1" });
    await expect.element(name, SOON).toHaveValue("order_id");
    // No box around each one, its underline: the border comes under the mouse, or with the focus.
    const type = payload.getByRole("combobox", { name: "Type de order_id" });
    for (const field of [name, type]) {
      expect(getComputedStyle(field.element()).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(field.element()).borderBottomColor).not.toBe("rgba(0, 0, 0, 0)");
    }
  });

  it("opens a workflow it links in the editor", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const linked = screen.getByRole("region", { name: "Workflows reliés à order.paid" });
    await linked.getByRole("button", { name: /checkout/ }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "checkout.workflow.ts" }), SOON)
      .toBeVisible();
  });

  it("shows its code from the switch, a choice that stays for the next event", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}`);
    const view = screen.getByRole("group", { name: "Vue de l'événement" });
    await view.getByRole("button", { name: "Code" }).click();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain('"order.paid"');
    expect(screen.getByRole("table", { name: "Charge utile" }).query()).toBeNull();
    expect(getPreferences().eventView).toBe("code");
    await screen.unmount();

    // As a reload reads it.
    const again = await renderApp(`${editor}?path=${ORDER_PAID}`, { keepPreferences: true });
    await expect
      .element(
        again.getByRole("group", { name: "Vue de l'événement" }).getByRole("button", {
          name: "Code",
        }),
        SOON,
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it("shows its code when it is opened at a place: the form has none", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER_PAID}&line=7&column=5`);
    await expect
      .element(
        screen.getByRole("group", { name: "Vue de l'événement" }).getByRole("button", {
          name: "Code",
        }),
        SOON,
      )
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
      .toContain("order_id: z.uuid(),");
  });

  it("shows the code of an event of an extension, with no form", async () => {
    const screen = await renderApp(`${editor}?path=${encodeURIComponent(OF_EXTENSION)}`);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain('event("Payment received"');
    expect(screen.getByRole("group", { name: "Vue de l'événement" }).query()).toBeNull();
  });

  it("says a schema it cannot read field by field, and links nothing to a name it does not read", async () => {
    const screen = await renderApp(`${editor}?path=${LOOSE}`);
    await expect
      .element(
        screen.getByText("Son schéma ne se lit pas champ par champ : il se lit dans la vue Code."),
        SOON,
      )
      .toBeVisible();
    await expect.element(screen.getByText("Aucune description")).toBeVisible();
    expect(screen.getByRole("region", { name: /^Workflows reliés/ }).query()).toBeNull();
  });
});
