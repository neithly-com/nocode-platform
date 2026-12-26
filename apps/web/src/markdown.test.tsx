import "./styles.css";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { blocksOf, type InternalLinks, Markdown } from "#src/components/markdown";

describe("the documentation of a project, in Markdown", () => {
  it("reads headings, paragraphs, lists and code blocks", () => {
    expect(
      blocksOf(
        [
          "# Créer",
          "Réserve le stock,",
          "puis émet l'événement.",
          "",
          "- Refuse une quantité nulle",
          "  sur sa ligne suivante aussi",
          "- Répond la commande",
          "1. Un",
          "2. Deux",
          "```",
          "curl -X POST /orders",
          "```",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "heading", level: 1, text: "Créer" },
      { kind: "paragraph", text: "Réserve le stock, puis émet l'événement." },
      {
        kind: "list",
        ordered: false,
        items: ["Refuse une quantité nulle sur sa ligne suivante aussi", "Répond la commande"],
      },
      { kind: "list", ordered: true, items: ["Un", "Deux"] },
      { kind: "code", text: "curl -X POST /orders" },
    ]);
  });

  it("colours a code block by the language of its fence, and leaves one without it plain", async () => {
    const screen = await render(
      <Markdown
        source={["```json", '{ "id": 3 }', "```", "", "```", "{ plain }", "```"].join("\n")}
      />,
    );
    const blocks = () => [...screen.container.querySelectorAll("pre")];
    await expect.poll(() => blocks()[0]!.querySelectorAll("span[style]").length).toBeGreaterThan(0);
    expect(blocks()[0]!.textContent).toBe('{ "id": 3 }');
    expect(blocks()[1]!.querySelectorAll("span[style]")).toHaveLength(0);
    expect(blocks()[1]!.textContent).toBe("{ plain }");
  });

  it("reads a table as GitHub writes it: its head, the side of each column, its rows", () => {
    expect(
      blocksOf(
        [
          "Les tâches :",
          "| Tâche | Fait | Durée |",
          "| :--- | :-: | ---: |",
          "| `lint` | **oui** | 3 s |",
          // Its ends without pipes, a pipe of the text escaped, a cell missing, one too many.
          "`a \\| b` | non",
          "| check | oui | 2 min | de trop |",
          "",
          "Après.",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "paragraph", text: "Les tâches :" },
      {
        kind: "table",
        head: ["Tâche", "Fait", "Durée"],
        align: ["left", "center", "right"],
        rows: [
          ["`lint`", "**oui**", "3 s"],
          ["`a | b`", "non", ""],
          ["check", "oui", "2 min"],
        ],
      },
      { kind: "paragraph", text: "Après." },
    ]);
  });

  it("ends a table at the start of another block, with no blank line before it", () => {
    expect(blocksOf("| a |\n| - |\n| 1 |\n- un point\n| b |\n| - |\n## Suite")).toEqual([
      { kind: "table", head: ["a"], align: [undefined], rows: [["1"]] },
      { kind: "list", ordered: false, items: ["un point"] },
      { kind: "table", head: ["b"], align: [undefined], rows: [] },
      { kind: "heading", level: 2, text: "Suite" },
    ]);
  });

  it("reads a line of pipes as text when the line under it is not that of the columns", () => {
    expect(blocksOf("a | b\n| --- |\n\nx | y\n---")).toEqual([
      { kind: "paragraph", text: "a | b | --- |" },
      { kind: "paragraph", text: "x | y ---" },
    ]);
  });

  it("draws a table, its head as column headers, the marks of its cells", async () => {
    const screen = await render(
      <Markdown source={"| Tâche | Fait |\n| --- | ---: |\n| `lint` | **oui** |"} />,
    );
    const table = screen.getByRole("table");
    await expect.element(table).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Tâche" })).toBeVisible();
    const done = table.getByRole("cell", { name: "oui" });
    expect(done.element().classList).toContain("text-right");
    expect(done.element().querySelector("strong")?.textContent).toBe("oui");
    expect(
      table.getByRole("cell", { name: "lint" }).element().querySelector("code"),
    ).not.toBeNull();
  });

  it("draws bold, italic, code and links, its headings under the one of its section", async () => {
    const screen = await render(
      <Markdown
        level={3}
        source={
          "# Payer\n\nEncaisse le **paiement**, *vite*, puis émet `order.paid`. [Voir](https://exemple.fr)"
        }
      />,
    );

    await expect.element(screen.getByRole("heading", { level: 3, name: "Payer" })).toBeVisible();
    expect(screen.getByText("paiement").element().tagName).toBe("STRONG");
    expect(screen.getByText("vite").element().tagName).toBe("EM");
    expect(screen.getByText("order.paid").element().tagName).toBe("CODE");
    await expect
      .element(screen.getByRole("link", { name: "Voir" }))
      .toHaveAttribute("href", "https://exemple.fr");
  });

  it("keeps an underscore inside a word as text, as GitHub and Swagger read it", async () => {
    const screen = await render(
      <Markdown source="Sorted by created_at or updated_at, never __init__, but _twice_." />,
    );

    await expect.element(screen.getByText("twice", { exact: true })).toBeVisible();
    expect(screen.getByText("twice", { exact: true }).element().tagName).toBe("EM");
    expect(screen.container.textContent).toBe(
      "Sorted by created_at or updated_at, never __init__, but twice.",
    );
  });

  it("draws a link of a sentence in the blue of a chosen row, underlined, unlike the words around it", async () => {
    const screen = await render(
      <Markdown source="Encaisse le paiement. [Voir](https://exemple.fr)" />,
    );
    const link = screen.getByRole("link", { name: "Voir" });
    await expect.element(link).toBeVisible();
    const probe = document.createElement("span");
    probe.style.color = "var(--selected-border)";
    document.body.append(probe);
    const blue = getComputedStyle(probe).color;
    probe.remove();

    const style = getComputedStyle(link.element());
    expect(style.color).toBe(blue);
    expect(style.color).not.toBe(getComputedStyle(link.element().parentElement!).color);
    expect(style.textDecorationLine).toContain("underline");
  });

  it("draws a # larger than its text, no larger than the heading of its section", async () => {
    const size = (element: Element) => Number.parseFloat(getComputedStyle(element).fontSize);
    const source = "# Expédier une commande\n\n## Ce qu'il fait\n\nPrépare le colis.";
    // On a workflow's page, at h3 under its h2s (in the editor's preview, under the smaller label
    // « Aperçu »): larger than its text, no larger than those h2s.
    const page = await render(
      <>
        <h2 className="text-base font-semibold">Activité</h2>
        <Markdown level={3} source={source} />
      </>,
    );
    const section = page.getByRole("heading", { level: 2 }).element();
    const title = page.getByRole("heading", { level: 3 }).element();
    const part = page.getByRole("heading", { level: 4 }).element();
    const text = page.getByText("Prépare le colis.").element();
    expect(size(title)).toBeGreaterThan(size(part));
    expect(size(title)).toBeLessThanOrEqual(size(section));
    expect(size(part)).toBe(size(text));
    await page.unmount();
    // Under an h3 of the size of its text (a route's documentation): its # is no larger.
    const route = await render(<Markdown level={4} source={source} />);
    expect(size(route.getByRole("heading", { level: 4 }).element())).toBe(
      size(route.getByText("Prépare le colis.").element()),
    );
    await route.unmount();
  });

  it("links the brackets that hold no other opening bracket, as CommonMark does", async () => {
    const screen = await render(
      <Markdown source="Voir [[la doc](https://exemple.fr) et [A](https://fr.wikipedia.org/wiki/A_(b))." />,
    );

    await expect
      .element(screen.getByRole("link", { name: "la doc", exact: true }))
      .toHaveAttribute("href", "https://exemple.fr");
    await expect
      .element(screen.getByRole("link", { name: "A", exact: true }))
      .toHaveAttribute("href", "https://fr.wikipedia.org/wiki/A_(b)");
    expect(screen.container.textContent).toBe("Voir [la doc et A.");
  });

  it("reads a long line of opening marks at once", async () => {
    for (const source of ["[".repeat(200_000), "[a](".repeat(50_000)]) {
      const start = performance.now();
      const screen = await render(<Markdown source={source} />);

      expect(performance.now() - start).toBeLessThan(1000);
      expect(screen.container.textContent).toBe(source);
      await screen.unmount();
    }
  });

  it("keeps a tag as text, and links nowhere but to the web or a mail", async () => {
    const screen = await render(
      <Markdown
        source={'<img src=x onerror="alert(1)"> [ici](javascript:alert(1)) [mail](mailto:a@b.fr)'}
      />,
    );

    expect(document.querySelector("img")).toBeNull();
    await expect.element(screen.getByText(/^<img src=x/)).toBeVisible();
    expect(screen.getByRole("link", { name: "ici" }).elements()).toEqual([]);
    await expect.element(screen.getByText("ici")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "mail" }))
      .toHaveAttribute("href", "mailto:a@b.fr");
  });

  it("draws a link to an element of the project as the element, linked nowhere", async () => {
    const screen = await render(
      <Markdown
        source={
          "Voir [create-order](workflow:create-order), [POST /orders](route:POST:/orders) et [order.paid](event:order.paid)."
        }
      />,
    );
    // Each said with its kind.
    const text = (title: string) => () =>
      screen.getByText(title, { exact: true }).element().textContent;
    await expect.poll(text("Workflow create-order")).toBe("Workflow create-order");
    expect(text("Route POST /orders")()).toBe("Route POST /orders");
    expect(text("Événement order.paid")()).toBe("Événement order.paid");
    expect(screen.getByRole("link").query()).toBeNull();
  });

  it("says the kind of an element to all, its name as it is, and draws it as code: it leads nowhere", async () => {
    const screen = await render(
      <Markdown
        source={
          "Voir [order.refund_failed_notification_sent](event:order.refund_failed_notification_sent), [GET /orders/:order_id/lines/:line_id](route:GET:/orders/:order_id/lines/:line_id) et `code`."
        }
      />,
    );
    // The kind is read with the name, not only in a tooltip.
    const event = screen.getByText("Événement order.refund_failed_notification_sent", {
      exact: true,
    });
    await expect
      .poll(() => event.element().textContent)
      .toBe("Événement order.refund_failed_notification_sent");
    expect(event.element().querySelector(".sr-only")?.textContent).toBe("Événement ");
    // The name is not Markdown: its underscores stay.
    expect(event.element().querySelector("em")).toBeNull();
    const route = screen.getByText("Route GET /orders/:order_id/lines/:line_id", { exact: true });
    expect(route.element().textContent).toBe("Route GET /orders/:order_id/lines/:line_id");
    // Not the look of a link, which it is not: the ground of code, never underlined.
    const chip = getComputedStyle(event.element());
    const code = getComputedStyle(screen.getByText("code", { exact: true }).element());
    expect(chip.backgroundColor).toBe(code.backgroundColor);
    expect(chip.textDecorationLine).not.toContain("underline");
    expect(event.element().querySelector("svg")).not.toBeNull();
  });

  it("draws only the element links it knows, and links nothing else", async () => {
    const screen = await render(
      <Markdown source="[a](workflow:) [b](Workflow:x) [c](route:GET) [d](javascript:alert(1)) [e](event:order.paid) [f](route:GET:/a/:id)" />,
    );
    expect(screen.container.querySelectorAll(".sr-only")).toHaveLength(3);
    // The label is the author's; the tooltip says the kind and the name.
    await screen.getByText("Route c", { exact: true }).hover();
    await expect
      .element(screen.getByText("Route GET", { exact: true }), { timeout: 3000 })
      .toBeInTheDocument();
    await screen.getByText("Route f", { exact: true }).hover();
    await expect
      .element(screen.getByText("Route GET /a/:id", { exact: true }), { timeout: 3000 })
      .toBeInTheDocument();
    await screen.getByText("Événement e", { exact: true }).hover();
    await expect
      .element(screen.getByText("Événement order.paid", { exact: true }), { timeout: 3000 })
      .toBeInTheDocument();
    expect(screen.container.querySelector("a")).toBeNull();
  });

  it("reads lines starting with « > » as one note", async () => {
    expect(blocksOf("> Dev is\n> deployed again.\n\nThen.")).toEqual([
      { kind: "quote", text: "Dev is deployed again." },
      { kind: "paragraph", text: "Then." },
    ]);

    const screen = await render(<Markdown source="> Dev is deployed again." />);

    await expect.element(screen.getByRole("note")).toHaveTextContent("Dev is deployed again.");
  });

  it("draws a list of the guide as cards only when every item is a page and what it is about", async () => {
    const links: InternalLinks = () => undefined;
    // Cards are links of the router: a list that is not cards needs none.
    const screen = await render(
      <Markdown source="- [Other](https://example.com): a site, not a page." links={links} guide />,
    );

    await expect
      .element(screen.getByRole("listitem"))
      .toHaveTextContent("Other: a site, not a page.");
  });
});
