import { Menu } from "@base-ui/react/menu";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  Bold,
  Code,
  Globe,
  Heading,
  Italic,
  Link2,
  List,
  ListOrdered,
  Search,
  SquareCode,
} from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ELEMENT_LINKS, elementHref, type LinkTargets } from "#src/components/element-links";
import { buttonVariants } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { Status } from "#src/components/ui/status";
import { i18n } from "#src/i18n/i18n";

// The parts of the documentation's bar: its buttons, and the menu « Lien ».

/** The address a link to the web starts with, chosen for the viewer to type over. */
export const WEB = "https://";

/** A button of the bar: an icon, named by `label`, for a screen reader and a tooltip. */
export function FormatButton({
  label,
  ...props
}: Omit<Toolbar.Button.Props, "className" | "aria-label" | "title"> & { label: string }) {
  return (
    <Toolbar.Button
      aria-label={label}
      title={label}
      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
      {...props}
    />
  );
}

export function BarSeparator() {
  return <Toolbar.Separator className="mx-1 h-4 w-px bg-border" />;
}

/**
 * The marks a bar puts in a Markdown source: at the selection of `field`, as typing would.
 * `change` takes the whole text where the browser cannot type it in.
 */
export function useMarkdownMarks(
  area: RefObject<HTMLTextAreaElement | null>,
  disabled: boolean,
  change: (text: string) => void,
) {
  /** Puts `text` in place of the selection, as typing would: Ctrl Z takes it back. */
  const insert = (text: string, select?: [number, number]) => {
    const field = area.current;
    if (!field || disabled) return;
    const start = field.selectionStart;
    field.focus();
    // `insertText` keeps the history of the field; a browser without it gets the text set.
    if (!document.execCommand("insertText", false, text)) {
      const end = field.selectionEnd;
      change(field.value.slice(0, start) + text + field.value.slice(end));
    }
    if (select) {
      requestAnimationFrame(() => field.setSelectionRange(start + select[0], start + select[1]));
    }
  };
  /** Around the selection: `before` and `after`, or around a word to replace when none. */
  const surround = (before: string, after: string, placeholder: string) => {
    const field = area.current;
    if (!field) return;
    const chosen = field.value.slice(field.selectionStart, field.selectionEnd);
    const inner = chosen || placeholder;
    insert(`${before}${inner}${after}`, [before.length, before.length + inner.length]);
  };
  /** At the start of each line of the selection: `prefix` (`## `, `- `, `1. `). */
  const prefixLines = (prefix: (line: number) => string) => {
    const field = area.current;
    if (!field) return;
    const from = field.value.lastIndexOf("\n", field.selectionStart - 1) + 1;
    const end = field.value.indexOf("\n", field.selectionEnd);
    const to = end === -1 ? field.value.length : end;
    const lines = field.value.slice(from, to).split("\n");
    field.setSelectionRange(from, to);
    insert(lines.map((line, at) => `${prefix(at)}${line}`).join("\n"));
  };
  return { insert, surround, prefixLines };
}

/** The buttons of the marks, in the order of the bar; `link` is what the bar does for a link. */
export function MarkButtons({
  surround,
  prefixLines,
  link,
}: Pick<ReturnType<typeof useMarkdownMarks>, "surround" | "prefixLines"> & { link: ReactNode }) {
  const { t } = useTranslation("parts");
  return (
    <>
      <FormatButton label={t("documentation.heading")} onClick={() => prefixLines(() => "## ")}>
        <Heading aria-hidden />
      </FormatButton>
      <BarSeparator />
      <FormatButton
        label={t("documentation.bold")}
        onClick={() => surround("**", "**", t("documentation.boldText"))}
      >
        <Bold aria-hidden />
      </FormatButton>
      <FormatButton
        label={t("documentation.italic")}
        onClick={() => surround("*", "*", t("documentation.italicText"))}
      >
        <Italic aria-hidden />
      </FormatButton>
      <FormatButton label={t("documentation.code")} onClick={() => surround("`", "`", "code")}>
        <Code aria-hidden />
      </FormatButton>
      {link}
      <BarSeparator />
      <FormatButton label={t("documentation.list")} onClick={() => prefixLines(() => "- ")}>
        <List aria-hidden />
      </FormatButton>
      <FormatButton
        label={t("documentation.numberedList")}
        onClick={() => prefixLines((line) => `${line + 1}. `)}
      >
        <ListOrdered aria-hidden />
      </FormatButton>
      <BarSeparator />
      <FormatButton
        label={t("documentation.codeBlock")}
        onClick={() => surround("```\n", "\n```", "code")}
      >
        <SquareCode aria-hidden />
      </FormatButton>
    </>
  );
}

const GROUP_LABEL =
  "px-2 pt-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase";

/** The row of a link to the web, which the search of elements keeps whatever is typed. */
const webRow = () => i18n.t("parts:links.web");

/** What the search of « Lien » finds a row of an element by: its name, then what tells it apart. */
const rowLabel = (name: string, hint: string | undefined) =>
  hint === undefined ? name : `${name}\n${hint}`;

/**
 * The menu « Lien »: an element of the project, found in a search at its top by its name or by
 * what its row says beside it (a workflow's name, a route's workflow), or an address of the web,
 * in sight under them whatever is typed. What is typed in the search keeps the rows that hold it,
 * in their name or in what tells them apart, not across the two; the first of them is chosen, or
 * « Adresse web… » when no element holds it. The arrows move among them, Entrée puts the link of
 * the one chosen in, Échap closes the menu, Tab leaves it. Closed, it gives the focus back to the
 * source, the caret after the link put in.
 */
export function LinkMenu({
  targets,
  field,
  onLink,
  onOpenChange,
}: {
  targets: LinkTargets;
  /** Where the focus goes back once the menu closes. */
  field: RefObject<HTMLTextAreaElement | null>;
  onLink: (label: string, href: string) => void;
  /** Opened, or closed with a link put in or not. */
  onOpenChange: (open: boolean, linked: boolean) => void;
}) {
  const { t } = useTranslation("parts");
  const headingId = useId();
  // A link put in. Set in the row's click, before Base UI closes the menu (after the row's own
  // handler) and before the link goes in, which may close it as it takes the focus.
  const chosen = useRef(false);
  const pick = (label: string, href: string) => {
    chosen.current = true;
    onLink(label, href);
  };
  // The search, given back empty as the menu closes.
  const [query, setQuery] = useState("");
  // Base UI's own match: case, accents and punctuation aside, a space too. Each part of a row on
  // its own, so that the end of a slug and the start of its name (« order P… ») never make one.
  const { contains } = Menu.useFilter();
  const matches = useCallback(
    (text: string, search: string) => text.split("\n").some((part) => contains(part, search)),
    [contains],
  );
  const filter = useCallback(
    (text: string, search: string) => text === webRow() || matches(text, search),
    [matches],
  );
  const search = query.trim();
  const none =
    search !== "" &&
    !targets.some(({ items }) =>
      items.some(({ name, hint }) => matches(rowLabel(name, hint), search)),
    );
  return (
    <Menu.FilterProvider autoHighlight value={query} onValueChange={setQuery} filter={filter}>
      <MenuRoot
        onOpenChange={(open) => {
          if (open) chosen.current = false;
          onOpenChange(open, chosen.current);
        }}
      >
        <FormatButton label={t("links.link")} render={<Menu.Trigger />}>
          <Link2 aria-hidden />
        </FormatButton>
        <MenuPopup className="flex w-80 flex-col" finalFocus={() => field.current}>
          <p id={headingId} className={GROUP_LABEL}>
            {t("links.toElement")}
          </p>
          <div className="relative mx-1 mb-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Menu.Input
              aria-label={t("links.search")}
              aria-describedby={headingId}
              // Short enough for the field: its label, and the heading above it, say the rest.
              placeholder={t("links.searchHint")}
              className="h-8 w-full rounded-md border border-input bg-transparent pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>
          {/* No element holds what is typed; « Adresse web… » stays. */}
          <Status>
            {none && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("links.none")}</p>}
          </Status>
          {/* The list scrolls, its groups its own rows (a menu holds no other); « Adresse web… »
              stays in sight at its bottom. Base UI makes it no stop of Tab, which leaves the menu:
              the arrows move among its rows, and scroll the one chosen into sight. A row of an
              element keeps a margin as high as that last row, and comes above it; that last row
              has none, in sight already, and scrolls nothing. Above it, a row keeps a margin as
              high as the label of its group: the first row of a group brings its label into sight
              (Home, or back up to the top). */}
          <Menu.List className="max-h-80 overflow-x-hidden overflow-y-auto overscroll-contain">
            {targets.map(({ kind, items }) => {
              const { icon: Icon, group } = ELEMENT_LINKS[kind];
              return (
                <Menu.Group key={kind}>
                  <Menu.GroupLabel className={GROUP_LABEL}>{group}</Menu.GroupLabel>
                  {items.map(({ name, hint }) => {
                    const href = elementHref(kind, name);
                    return (
                      <Menu.Item
                        key={href}
                        // Found by what its row says: its name, and what tells it apart.
                        label={rowLabel(name, hint)}
                        className={`${menuItem} scroll-mt-7 scroll-mb-10 pointer-coarse:scroll-mb-13`}
                        onClick={() => pick(name, href)}
                      >
                        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <CutText className="min-w-0 truncate font-mono text-xs" title={name}>
                          {name}
                        </CutText>
                        {hint && (
                          // The name keeps its width; the hint takes what is left, a few letters
                          // of it at least, the rest in its tooltip.
                          <CutText
                            className="min-w-16 flex-1 truncate text-right text-xs text-muted-foreground"
                            title={hint}
                          >
                            {hint}
                          </CutText>
                        )}
                      </Menu.Item>
                    );
                  })}
                </Menu.Group>
              );
            })}
            <Menu.Group className="sticky bottom-0 mt-1 border-t bg-popover pt-1">
              <Menu.Item
                label={webRow()}
                className={menuItem}
                onClick={() => pick(t("links.text"), WEB)}
              >
                <Globe aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                {webRow()}
              </Menu.Item>
            </Menu.Group>
          </Menu.List>
        </MenuPopup>
      </MenuRoot>
    </Menu.FilterProvider>
  );
}
