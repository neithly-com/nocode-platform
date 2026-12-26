import type { Tone } from "./fields";
import { made, type Part } from "./json";

/** A dialog or a drawer of the screen, opened by the `id` that a button or a menu names. */
export type Overlay = Part & { readonly id: string };

export type MenuItem = { label: string; tone?: "neutral" | "danger"; opens: Overlay };

const itemOf = (one: MenuItem) => ({
  label: one.label,
  tone: one.tone ?? "neutral",
  opens: one.opens.id,
});

/** Entries for the menu of a tree card, or for a `menu`. */
export const menuItems = (items: readonly MenuItem[]) => items.map(itemOf);

export const button = (
  label: string,
  opens: Overlay,
  options: { tone?: "neutral" | "danger" } = {},
): Part => ({ type: "button", label, tone: options.tone ?? "neutral", opens: opens.id });

export const menu = (label: string, items: readonly MenuItem[]): Part => ({
  type: "menu",
  label,
  items: menuItems(items),
});

export function dialog(
  id: string,
  title: string,
  body: readonly Part[],
  confirm?: { label: string; tone?: Tone & ("neutral" | "danger"); does: "close" | "remove-node" },
): Overlay {
  return made(
    {
      type: "dialog",
      id,
      title,
      body,
      ...(confirm === undefined
        ? {}
        : {
            confirm: { label: confirm.label, tone: confirm.tone ?? "neutral", does: confirm.does },
          }),
    },
    [],
    body,
  );
}

export function drawer(id: string, title: string, body: readonly Part[]): Overlay {
  return made({ type: "drawer", id, title, body }, [], body);
}
