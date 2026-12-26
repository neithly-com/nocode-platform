import "../styles.css";
import type { SchemaField } from "@repo/element-index";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { DocumentationButton } from "#src/components/field-documentation";

const field = (description?: string): SchemaField => ({
  name: "amount",
  type: "text",
  code: "z.string()",
  at: { from: 0, to: 10, line: 1, endLine: 1 },
  ...(description === undefined ? {} : { description }),
});

describe("the documentation of a field, typed again before its write is read back (G3)", () => {
  it("keeps what is typed when the reading of the write arrives", async () => {
    const onDescribe = vi.fn(async () => undefined);
    const button = (description?: string) => (
      <DocumentationButton field={field(description)} disabled={false} onDescribe={onDescribe} />
    );
    const screen = await render(button());
    await screen.getByRole("button").click();
    const text = page.getByRole("dialog").getByRole("textbox");
    await text.fill("Le montant");
    await userEvent.keyboard("{Enter}");
    await expect.element(text).not.toHaveAttribute("readonly");
    expect(onDescribe).toHaveBeenCalledWith("Le montant");

    // Typed before the code is read again, which the editor does a moment after the write.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}TTC");
    await screen.rerender(button("Le montant"));
    await expect.element(text).toHaveValue("Le montant\nTTC");
  });

  it("keeps a new line typed alone when the reading of the write arrives", async () => {
    const onDescribe = vi.fn(async () => undefined);
    const button = (description?: string) => (
      <DocumentationButton field={field(description)} disabled={false} onDescribe={onDescribe} />
    );
    const screen = await render(button());
    await screen.getByRole("button").click();
    const text = page.getByRole("dialog").getByRole("textbox");
    await text.fill("Le montant");
    await userEvent.keyboard("{Enter}");
    await expect.element(text).not.toHaveAttribute("readonly");

    // The new line is all that was typed when the code is read again: it is written as nothing,
    // but it is not lost, or the text typed next would join the line before it.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await screen.rerender(button("Le montant"));
    await userEvent.keyboard("TTC");
    await expect.element(text).toHaveValue("Le montant\nTTC");
  });
});
