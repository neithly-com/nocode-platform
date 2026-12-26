import type { PlaceColor } from "@repo/schemas";
import type { LucideIcon } from "lucide-react";
import { useId } from "react";

import { MethodPill } from "#src/components/routes";
import { Summary } from "#src/components/ui/disclosure";
import { Tooltip } from "#src/components/ui/tooltip";
import { PLACE_COLOR } from "#src/lib/ui/appearance";
import { cn } from "#src/lib/utils";

/** One thing an extension brings: a table, a route, a variable… */
export type BringsItem = {
  key: string;
  name: string;
  /** Read as code (a name, a path), or as words. */
  code?: boolean;
  /** A short line under the name. */
  note?: string;
  /** Where it is written in the extension, said over the line. */
  origin?: string;
  /** An HTTP method, drawn as the routes of the console draw it, before the name. */
  method?: string;
  /** A short tag at the right of the line ("Starts by itself"). */
  tag?: string;
  /** A class that colours the line's text (a file added, changed or removed). */
  tone?: string;
};

/** What an extension brings of one kind, under one heading. */
export type BringsKind = {
  id: string;
  label: string;
  icon: LucideIcon;
  /** The colour of its icon, from the palette of the console. */
  color: PlaceColor;
  /** Folded, whatever the rest: what is only there to be looked up (the files), not counted in the total. */
  folded?: boolean;
  items: BringsItem[];
};

/** Up to this many things in all, every kind is open; past it, one at a time so that nothing scrolls. */
export const ALL_OPEN_UP_TO = 6;

/** How many things the kinds hold, those that stay folded left out. */
export const brought = (kinds: BringsKind[]) =>
  kinds.reduce((sum, kind) => sum + (kind.folded === true ? 0 : kind.items.length), 0);

/**
 * What an extension brings, by kind: a heading with its icon, its count and a chevron, and its
 * things under it. A small extension has every kind open; a large one has the first open and
 * the others folded, one open at a time (the `name` of the `<details>` does it, with no script).
 */
export function BringsList({ kinds }: { kinds: BringsKind[] }) {
  const group = useId();
  const shown = kinds.filter((kind) => kind.items.length > 0);
  const total = brought(shown);
  const together = total <= ALL_OPEN_UP_TO;
  const firstOpen = shown.findIndex((kind) => kind.folded !== true);
  return (
    <ul className="flex flex-col gap-2">
      {shown.map((kind, index) => (
        <li key={kind.id}>
          <details
            className="group rounded-lg border"
            open={kind.folded !== true && (together || index === firstOpen)}
            {...(together || kind.folded ? {} : { name: group })}
          >
            <Summary className="items-center px-3 py-2 text-sm">
              <kind.icon
                aria-hidden
                className={cn("size-4 shrink-0", PLACE_COLOR[kind.color].text)}
              />
              <span className="font-medium">{kind.label}</span>
              <span className="ml-auto text-muted-foreground tabular-nums">
                {kind.items.length}
              </span>
            </Summary>
            <ul className="flex flex-col border-t">
              {kind.items.map((item) => (
                <BringsRow key={item.key} item={item} kind={kind} />
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}

function BringsRow({ item, kind }: { item: BringsItem; kind: BringsKind }) {
  return (
    <li className="border-b py-2 pr-3 pl-9 last:border-b-0">
      <Tooltip content={item.origin}>
        <div className="flex min-w-0 items-center gap-2.5">
          <kind.icon aria-hidden className={cn("size-4 shrink-0", PLACE_COLOR[kind.color].text)} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              {item.method !== undefined && <MethodPill method={item.method} />}
              <span className={cn("truncate text-sm", item.code && "font-mono text-xs", item.tone)}>
                {item.name}
              </span>
            </span>
            {item.note !== undefined && (
              <span className="truncate text-xs text-muted-foreground">{item.note}</span>
            )}
          </div>
          {item.tag !== undefined && (
            <span className="shrink-0 rounded-full border px-2 text-xs leading-5 text-muted-foreground">
              {item.tag}
            </span>
          )}
        </div>
      </Tooltip>
    </li>
  );
}
