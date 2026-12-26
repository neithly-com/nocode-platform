import { type LucideIcon, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { Summary } from "#src/components/ui/disclosure";
import { Tooltip } from "#src/components/ui/tooltip";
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
  /** Something to look at: its group says so in its heading, folded or not. */
  alert?: boolean;
  /** A word at the end of its line (what the alert is). */
  tag?: string;
};

/** What an extension brings of one kind, under one heading. */
export type BringsKind = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: BringsItem[];
};

/** Up to this many things in all, every kind is open; past it, one at a time so that nothing scrolls. */
const ALL_OPEN_UP_TO = 6;

/**
 * What an extension brings, by kind: a heading with its icon, its count and a chevron, and its
 * things under it. A small extension has every kind open; a large one has the first open and
 * the others folded, one open at a time (the `name` of the `<details>` does it, with no script).
 */
export function BringsList({ kinds }: { kinds: BringsKind[] }) {
  const { t } = useTranslation("extensions");
  const group = useId();
  const shown = kinds.filter((kind) => kind.items.length > 0);
  const total = shown.reduce((sum, kind) => sum + kind.items.length, 0);
  const together = total <= ALL_OPEN_UP_TO;
  // The one open when not all are: the first with something to look at, else the first.
  const opened = Math.max(
    0,
    shown.findIndex((kind) => kind.items.some((item) => item.alert)),
  );
  return (
    <ul className="flex flex-col gap-2">
      {shown.map((kind, index) => (
        <li key={kind.id}>
          <details
            className="group rounded-lg border"
            open={together || index === opened}
            {...(together ? {} : { name: group })}
          >
            <Summary className="items-center px-3 py-2 text-sm">
              <kind.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="font-medium">{kind.label}</span>
              {kind.items.some((item) => item.alert) && (
                <span
                  className="ml-auto flex items-center gap-1 text-status-waiting tabular-nums"
                  aria-label={t("add.alerts", {
                    count: kind.items.filter((item) => item.alert).length,
                  })}
                >
                  <TriangleAlert aria-hidden className="size-3.5" />
                  {kind.items.filter((item) => item.alert).length}
                </span>
              )}
              <span
                className={cn(
                  "text-muted-foreground tabular-nums",
                  !kind.items.some((item) => item.alert) && "ml-auto",
                )}
              >
                {kind.items.length}
              </span>
            </Summary>
            <ul className="flex flex-col border-t">
              {kind.items.map((item) => (
                <BringsRow key={item.key} item={item} />
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}

function BringsRow({ item }: { item: BringsItem }) {
  return (
    <li
      className={cn(
        "flex items-center gap-2 border-b px-3 py-1.5 last:border-b-0",
        item.alert && "bg-status-waiting/10",
      )}
    >
      <Tooltip content={item.origin}>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-sm", item.code && "font-mono text-xs")}>
            {item.name}
          </span>
          {item.note !== undefined && (
            <span className="truncate text-xs text-muted-foreground">{item.note}</span>
          )}
        </div>
      </Tooltip>
      {item.tag !== undefined && (
        <span className="shrink-0 rounded-full border border-status-waiting/40 px-2 py-0.5 text-xs text-status-waiting">
          {item.tag}
        </span>
      )}
    </li>
  );
}
