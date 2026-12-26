import {
  type Edit,
  editWorkflow,
  type IndexedTable,
  type IndexedWorkflow,
  type NewPart,
  type PartPlace,
  type RouteBlock,
  type BlockPlace,
} from "@repo/element-index";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { AddPartMenu, worksIn } from "#src/components/organigram/add-part-menu";
import type { KnownTable } from "#src/components/organigram/part-values";
import type { AddPreview } from "#src/components/organigram/use-visual-edits";
import { columnsOf, exportOf } from "#src/components/route-dialogs";

// Adding a block to a route is adding a part to a workflow: the menu is the workflows' own
// (`AddPartMenu`), and what a route cannot hold is refused by the preview, so the menu leaves it
// out. A query of a table, or a workflow run, is a block of the route writer (it knows the
// columns that are secret); the conditions and loops are parts written as in a workflow.

type DatabaseBlock = Extract<RouteBlock, { table: string }>;

/** The parts a route writes as a plain statement: conditions and loops. */
const PLAIN = new Set(["if", "for", "while", "switch", "try"]);

/**
 * The module a controller imports a workflow from: `#src/…` inside one application, as the
 * generated projects write it; none from another application, which cannot import it.
 */
export function moduleOf(controller: string, workflow: string): string | undefined {
  const own = /^apps\/([^/]+)\/src\/(.+)\.ts$/.exec(workflow);
  return own && controller.startsWith(`apps/${own[1]}/src/`) ? `#src/${own[2]}` : undefined;
}

/** Where a block goes in the code of a route, as the writer of the parts says it. */
const placeOf = (place: BlockPlace, route: number): PartPlace =>
  place === "first"
    ? { first: "run", route }
    : place === "last"
      ? { last: "run", route }
      : "first" in place
        ? { first: place.first }
        : { after: place.after };

/** The menu that adds a block to a route, opened by a « + » of its chart. */
export function RoutePartMenu({
  open,
  onOpenChange,
  anchor,
  where,
  path,
  text,
  route,
  place,
  tables,
  known,
  workflows,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: HTMLElement | undefined;
  where: string;
  /** The file of the controller, its text, and where the route starts in it. */
  path: string;
  text: string;
  /** The route: its name (`GET /clients`), and where its method starts in the file. */
  route: { name: string; at: number };
  place: BlockPlace;
  tables: readonly IndexedTable[];
  /** The tables as the add menu of the workflows knows them. */
  known: readonly KnownTable[];
  workflows: readonly IndexedWorkflow[];
  /** Writes what the choice gives; what refused it, or nothing. */
  onAdd: (edit: Edit) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const launchable = useCallback(
    (slug: string) => {
      const found = workflows.find((each) => each.slug === slug);
      const from = found && moduleOf(path, found.path);
      return found?.declaredAs && from ? { workflow: found.declaredAs, from } : undefined;
    },
    [workflows, path],
  );
  const blockOf = useCallback(
    (part: NewPart): RouteBlock | undefined => {
      if (part.kind === "launch") {
        const found = launchable(part.workflow);
        return found && { does: "launch", ...found };
      }
      if (part.kind === "transaction") return { does: "transaction" };
      if (part.kind !== "step") return undefined;
      if (part.does === "http") return { does: "http", method: part.method, url: part.url };
      if (part.does === "code") return { does: "code" };
      if (!("table" in part)) return undefined;
      const columns = columnsOf(tables.find((each) => exportOf(each) === part.table.local));
      return {
        does:
          part.does === "insert" && part.upsert ? "upsert" : (part.does as DatabaseBlock["does"]),
        table: part.table.local,
        ...(part.does === "sum" ? { column: part.column } : {}),
        ...(columns ? { columns } : {}),
      };
    },
    [launchable, tables],
  );
  const editOf = useCallback(
    (part: NewPart): Edit | undefined => {
      if (!worksIn(part, "route")) return undefined;
      const block = blockOf(part);
      if (block) return { kind: "route-block-add", route: route.name, place, block };
      return PLAIN.has(part.kind)
        ? { kind: "insert", place: placeOf(place, route.at), part }
        : undefined;
    },
    [blockOf, place, route],
  );
  const preview = useCallback(
    (part: NewPart): AddPreview => {
      const edit = editOf(part);
      if (!edit) return { refused: t("add.noRoute") };
      const result = editWorkflow(path, text, edit);
      if ("refused" in result) return result;
      return {
        part,
        node: undefined,
        before: undefined,
        next: undefined,
        code: result.changes
          .map((change) => change.insert.trim())
          .filter(Boolean)
          .join("\n\n"),
      };
    },
    [editOf, path, t, text],
  );
  return (
    <AddPartMenu
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      where={where}
      events={[]}
      tables={known}
      workflows={workflows.flatMap((each) =>
        each.slug && launchable(each.slug) ? [{ slug: each.slug }] : [],
      )}
      functions={[]}
      preview={preview}
      onAdd={async (part) => {
        const edit = editOf(part);
        return edit ? onAdd(edit) : t("add.noRoute");
      }}
    />
  );
}
