import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper, useTable } from "@tanstack/react-table";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Lock,
  PanelRight,
  Plus,
  Upload,
  Trash2,
} from "lucide-react";
import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListEnvironmentRowsQueryKey,
  useDeleteEnvironmentRows,
  useInsertEnvironmentRow,
  useInsertEnvironmentRows,
  useListEnvironmentRows,
  useReadSession,
  useUpdateEnvironmentRow,
} from "#src/api/generated/api";
import type {
  AdminRowsRowsItem,
  AdminTablesTablesItem,
  AdminTablesTablesItemColumnsItem,
} from "#src/api/generated/api.schemas";
import { BulkRowsDialog } from "#src/components/database/bulk-rows-dialog";
import { cellText, instantOf } from "#src/components/database/column-kinds";
import { ColumnMenu } from "#src/components/database/column-menu";
import { DeleteRowsDialog } from "#src/components/database/delete-rows-dialog";
import {
  activeFilters,
  type FilterAsked,
  FiltersPanel,
  newFilter,
} from "#src/components/database/filters-panel";
import { InstantValue } from "#src/components/database/instant-value";
import { holdsPeople, PersonAccess } from "#src/components/database/person-access";
import { type Pointing, usePointingRows } from "#src/components/database/pointing-rows";
import { type RelatedRow, RelatedRowPanel } from "#src/components/database/related-row-panel";
import { usePointedLabels } from "#src/components/database/relation-field";
import { type Relation, relationOf } from "#src/components/database/relations";
import {
  keyOf,
  keySaid,
  keyText,
  RowPanel,
  type RowOpened,
  type RowSide,
} from "#src/components/database/row-panel";
import { SavedViews } from "#src/components/database/saved-views";
import { TablesHome } from "#src/components/database/tables-home";
import { ExtensionTag } from "#src/components/extensions/extension-tag";
import { LoadError, StaleNotice } from "#src/components/load-state";
import { ColumnsPanel } from "#src/components/table/columns-panel";
import { ResizeHandle } from "#src/components/table/resize-handle";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { CutText } from "#src/components/ui/cut-text";
import { IconButton } from "#src/components/ui/icon-button";
import { ariaSort, SortButton } from "#src/components/ui/sort-header";
import { textLink } from "#src/components/ui/text-link";
import { TypeBadge } from "#src/components/ui/type-badge";
import { ValueChip } from "#src/components/ui/value-chip";
import { i18n } from "#src/i18n/i18n";
import { answerLost, writeFailure } from "#src/lib/data/data-writes";
import { type DataFilterNode, forTheApi, pruned } from "#src/lib/data/filter-tree";
import {
  clampWidth,
  columnMove,
  layoutFeatures,
  MAX_WIDTH,
  MIN_WIDTH,
  useColumnLayout,
} from "#src/lib/data/table-layout";
import { type EnvironmentPlace, projectEditorLink } from "#src/lib/links";
import { useCanWrite } from "#src/lib/rights";
import { failureOf, retryUnlessEnvironment } from "#src/lib/runs/runs";
import { usePhone } from "#src/lib/ui/media";
import { cn } from "#src/lib/utils";

/** The rows of a page: as many as the admin API gives unasked. */
export const PAGE_ROWS = 50;

export { FILTER_OPS, type DataFilter, type FilterOp } from "#src/lib/data/filter-tree";

/** What the address of the page keeps of the tab Données. */
export interface DataSearch {
  table?: string | undefined;
  page?: number | undefined;
  sort?: string | undefined;
  order?: "asc" | "desc" | undefined;
  filters?: DataFilterNode[] | undefined;
}

const TIME = /^(timestamp|date|time)/;

/** The width a column starts at, by what its type writes. */
function typeWidth(type: string, phone: boolean) {
  // A uuid of 36 characters took a whole phone and pushed the name and the e-mail out of the
  // frame (S2, campaign 3): short there, its full value in the title of the cell.
  if (type === "uuid") return phone ? 120 : 300;
  if (TIME.test(type)) return 220;
  if (/^(integer|smallint|bigint|real|double|numeric|boolean)/.test(type)) return 110;
  if (/^jsonb?$/.test(type)) return 260;
  return 180;
}

/**
 * The width a column starts at: what its type writes, and at least its name on one line beside
 * the button of its menu (`taux_horaire` was cut at 110 px, gardening test of 2026-12-13). A
 * character of the monospace font of 12 px is 7.2 px wide; the padding, the gap and the button
 * take 64.
 */
function widthOf(column: AdminTablesTablesItemColumnsItem, phone: boolean) {
  return Math.min(
    MAX_WIDTH,
    Math.max(typeWidth(column.type, phone), Math.ceil(column.name.length * 7.3) + 64),
  );
}

/** A name of the code that breaks after its underscores, where it reads in words. */
function breakable(name: string) {
  return name.split(/(?<=_)/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** The way a column is sorted, said under its name: a date, recent first; else up or down. */
function orderSaid(type: string, order: "asc" | "desc") {
  return i18n.t(`database:order.${TIME.test(type) ? "time" : "value"}.${order}`);
}

/** What a column is besides its type, under its name: its key. */
function columnNotes(table: AdminTablesTablesItem, column: AdminTablesTablesItemColumnsItem) {
  const key = table.foreignKeys.find((item) => item.columns.includes(column.name));
  const parts: string[] = [];
  if (table.primaryKey.includes(column.name)) parts.push(i18n.t("database:primaryKey"));
  if (key) {
    const index = key.columns.indexOf(column.name);
    parts.push(`→ ${key.table}.${key.foreignColumns[index]}`);
  }
  return parts;
}

/** What a column is, said in words: its type, its key. */
function columnSaid(table: AdminTablesTablesItem, column: AdminTablesTablesItemColumnsItem) {
  return [column.type, ...columnNotes(table, column)].join(" · ");
}

const helper = createColumnHelper<typeof layoutFeatures, AdminRowsRowsItem>();

/** The box of a checkbox of the rows, which its label makes a target. */
const box =
  "flex size-[max(1.5rem,24px)] shrink-0 cursor-pointer items-center justify-center pointer-coarse:size-11";

/** Why the rows of a table are read only here, if they are: the first reason that holds. */
function readOnlyWhy({
  table,
  writes,
  isProtected,
}: {
  table: AdminTablesTablesItem;
  writes: boolean;
  isProtected: boolean;
}) {
  if (isProtected) {
    return i18n.t("database:readOnly.protected");
  }
  if (!writes) {
    return i18n.t("database:readOnly.closed");
  }
  if (table.primaryKey.length === 0) {
    return i18n.t("database:readOnly.noKey", { name: table.name });
  }
  return undefined;
}

/**
 * The rows of a table of the code, a page at a time, as the admin API of the environment reads
 * them: sorted by a column then by the key, kept by filters, in columns each viewer arranges.
 * Where the data is written (not protected, its API writes, the table has a key), a row is added,
 * changed in its panel, and rows chosen are deleted.
 */
export function DataView({
  ids,
  revision,
  project,
  branch,
  environment,
  tables,
  extensionTables,
  writes,
  isProtected,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  /** The revision of the admin API that reads the data. */
  revision: number;
  /** The slug of the project, whose editor a column opens in. */
  project: string;
  /** The branch the environment follows; its default branch when it follows none. */
  branch: string | undefined;
  /** The name of the environment, whose base a deletion says. */
  environment: string;
  tables: readonly AdminTablesTablesItem[];
  /** The extension that brought each table it did, by table name. */
  extensionTables: ReadonlyMap<string, string>;
  /** Whether the API of the project writes its data here (ADMIN_DATA_WRITES, or development). */
  writes: boolean;
  isProtected: boolean;
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
  const { t } = useTranslation("database");
  const admin = useReadSession().data?.account?.role === "admin";
  if (tables.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noTable")}</p>;
  }
  const table = tables.find((item) => item.name === search.table);
  // No table asked, or one gone: the home, a card per table.
  if (!table) {
    return (
      <TablesHome
        tables={tables}
        extensionTables={extensionTables}
        onOpen={(name) => onSearch({ table: name })}
      />
    );
  }
  return (
    // Another table, another grid: its layout, its filters typed, nothing chosen.
    <TableRows
      key={table.name}
      ids={ids}
      revision={revision}
      editor={(column) =>
        projectEditorLink(project, { branch, table: table.name, tableColumn: column })
      }
      environment={environment}
      tables={tables}
      table={table}
      extension={extensionTables.get(table.name)}
      readOnly={readOnlyWhy({ table, writes, isProtected })}
      changesAccess={(isProtected || !writes) && admin && holdsPeople(table, revision)}
      search={search}
      onSearch={onSearch}
    />
  );
}

function TableRows({
  ids,
  revision,
  editor,
  environment,
  tables,
  table,
  extension,
  readOnly,
  changesAccess,
  search,
  onSearch,
}: {
  ids: EnvironmentPlace;
  revision: number;
  /** A column of the table in the editor. */
  editor: (column: string) => ReturnType<typeof projectEditorLink>;
  environment: string;
  tables: readonly AdminTablesTablesItem[];
  table: AdminTablesTablesItem;
  /** The extension that brought the table, when one did. */
  extension: string | undefined;
  /** Why its rows are read only here; none where they are written. */
  readOnly: string | undefined;
  /** Whether its rows are people whose access this admin of the tool may change here all the same. */
  changesAccess: boolean;
  search: DataSearch;
  onSearch: (search: DataSearch) => void;
}) {
  const { t } = useTranslation("database");
  // A reader changes no row, whatever the environment allows: the header says why.
  const canWrite = useCanWrite();
  const writable = readOnly === undefined && canWrite;
  const names = table.columns.map((column) => column.name);
  // What the address asks of another table, or of a column gone, is not asked.
  const sort = search.sort !== undefined && names.includes(search.sort) ? search.sort : undefined;
  const order = search.order ?? "asc";
  const filters = pruned(search.filters ?? [], (filter) => names.includes(filter.column));
  // What asks something of the rows: a filter with no value yet asks of nothing.
  const active = activeFilters(table, filters);
  const page = search.page ?? 1;
  const rows = useListEnvironmentRows(
    ids.projectId,
    ids.environmentId,
    table.name,
    {
      limit: PAGE_ROWS,
      offset: (page - 1) * PAGE_ROWS,
      ...(sort !== undefined && { sort, order }),
      ...(active.length > 0 && { filter: JSON.stringify(forTheApi(active)) }),
    },
    { query: { placeholderData: keepPreviousData, retry: retryUnlessEnvironment } },
  );

  // The relations of the table, and what names the rows a page points at (revision 15).
  const relations = useMemo(
    () =>
      new Map(
        table.columns.flatMap((column) => {
          const relation = relationOf(tables, table, column.name);
          return relation ? [[column.name, relation] as const] : [];
        }),
      ),
    [tables, table],
  );
  const pointed = usePointedLabels(ids, revision, relations, rows.data?.rows);
  // The rows opened one from another, from a value that points at a row: the last is shown.
  const [related, setRelated] = useState<RelatedRow[]>([]);
  const showRelated = useCallback(
    (relation: Relation, value: string) =>
      setRelated([{ table: relation.table, column: relation.column, value }]),
    [],
  );
  const closeRelated = useCallback(() => setRelated([]), []);

  const phone = usePhone();
  const columns = useMemo(
    () =>
      table.columns.map((column) =>
        helper.accessor((row) => row[column.name], {
          id: column.name,
          size: widthOf(column, phone),
          meta: { label: column.name },
          cell: (info) => {
            const text = cellText(info.getValue());
            if (text === null) return <span className="text-muted-foreground italic">null</span>;
            const relation = relations.get(column.name);
            if (relation === undefined && (column.values ?? []).length > 0) {
              return <ValueChip>{text}</ValueChip>;
            }
            if (relation !== undefined) {
              // What names the row it points at, which leads to it in its table.
              const name = pointed.get(column.name)?.get(text);
              return (
                <CutText
                  as="button"
                  type="button"
                  title={i18n.t("database:relation.rowIn", {
                    value: name === undefined ? text : `${name} · ${text}`,
                    table: relation.table.name,
                  })}
                  onClick={() => showRelated(relation, text)}
                  data-relation=""
                  className={cn(
                    // A target of 24 px at least; truncated inside, which would clip the hit area.
                    "hit-area flex max-w-full text-left",
                    textLink,
                    name !== undefined && "font-sans text-sm",
                  )}
                >
                  <span className="truncate">{name ?? text}</span>
                </CutText>
              );
            }
            const instant = instantOf(column.type, info.getValue());
            if (instant !== undefined) return <InstantValue iso={instant} written={text} />;
            return (
              <CutText title={text} className="block truncate">
                {text}
              </CutText>
            );
          },
        }),
      ),
    [table, relations, pointed, showRelated, phone],
  );
  // The columns its code marks private (revision 23) start hidden; the panel of the columns shows
  // them, and a layout once saved keeps the choice.
  const privateColumns = useMemo(
    () => table.columns.filter((column) => column.private).map((column) => column.name),
    [table],
  );
  const layout = useColumnLayout(`data:${ids.projectId}:${table.name}`, names, privateColumns);
  const grid = useTable({
    features: layoutFeatures,
    columns,
    data: rows.data?.rows ?? [],
    columnResizeMode: "onEnd",
    defaultColumn: { minSize: MIN_WIDTH, maxSize: MAX_WIDTH },
    state: layout.state,
    onColumnVisibilityChange: layout.onColumnVisibilityChange,
    onColumnOrderChange: layout.onColumnOrderChange,
    onColumnSizingChange: layout.onColumnSizingChange,
    onColumnPinningChange: layout.onColumnPinningChange,
  });

  const queryClient = useQueryClient();
  const reread = () =>
    queryClient.invalidateQueries({
      queryKey: getListEnvironmentRowsQueryKey(ids.projectId, ids.environmentId, table.name),
    });
  const insert = useInsertEnvironmentRow();
  const insertMany = useInsertEnvironmentRows();
  const [bulkOpen, setBulkOpen] = useState(false);
  const update = useUpdateEnvironmentRow();
  const remove = useDeleteEnvironmentRows();
  const where = { projectId: ids.projectId, environmentId: ids.environmentId, table: table.name };
  // Chosen by their key: a row read again stays chosen, one another page shows is not.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<RowOpened>();
  // The rows a deletion asks of, kept while its dialog closes.
  const [deleting, setDeleting] = useState<AdminRowsRowsItem[]>([]);
  const [asking, setAsking] = useState(false);
  const askDelete = (doomed: AdminRowsRowsItem[]) => {
    setDeleting(doomed);
    setAsking(true);
  };
  const pointing = usePointingRows({
    ids,
    revision,
    tables,
    table,
    rows: deleting,
    enabled: asking,
  });
  /** The rows that point at the one about to be deleted, in their table: the question closes. */
  const showPointing = (item: Pointing) => {
    setAsking(false);
    onSearch({
      table: item.table,
      filters: [{ column: item.columns[0]!, op: "eq", value: cellText(item.value) ?? "" }],
    });
  };
  const [said, setSaid] = useState<string>();
  const shown = rows.data?.rows ?? [];
  const picked = shown.filter((row) => chosen.has(keyText(table, row)));
  const choose = (row: AdminRowsRowsItem, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(keyText(table, row));
    else next.delete(keyText(table, row));
    setChosen(next);
  };
  const close = useCallback(() => setOpened(undefined), []);

  /** Sends the panel's values: a new row, or the changes of the one it shows. */
  const save = async (values: Record<string, unknown>) => {
    try {
      const { row } =
        opened?.mode === "row"
          ? await update.mutateAsync({ ...where, data: { key: keyOf(table, opened.row), values } })
          : await insert.mutateAsync({ ...where, data: { values } });
      setOpened({ mode: "row", row, side: opened?.side ?? "form" });
      return row;
    } catch (error) {
      throw new Error(writeFailure(error, table), { cause: error });
    } finally {
      void reread();
    }
  };

  /** Adds rows pasted, all or none (revision 15), after `before` others of the same paste. */
  const addRows = async (values: Record<string, unknown>[], before: number) => {
    try {
      await insertMany.mutateAsync({ ...where, data: { rows: values } });
    } catch (error) {
      throw new Error(writeFailure(error, table, { before, count: values.length }), {
        cause: error,
      });
    }
  };
  /** Read again once for all the rows pasted, and even with none: an answer may be lost. */
  const onRowsAdded = (added: number) => {
    if (added > 0) setSaid(t("rows.added", { count: added }));
    void reread();
  };

  /** Deletes the rows asked, by their keys: the panel of one of them closes. */
  const deleteRows = async (doomed: readonly AdminRowsRowsItem[]) => {
    try {
      const { deleted } = await remove.mutateAsync({
        ...where,
        data: { keys: doomed.map((row) => keyOf(table, row)) },
      });
      const gone = new Set(doomed.map((row) => keyText(table, row)));
      setChosen(new Set([...chosen].filter((key) => !gone.has(key))));
      if (opened?.mode === "row" && gone.has(keyText(table, opened.row))) setOpened(undefined);
      setSaid(t("rows.deleted", { count: deleted }));
    } catch (error) {
      // A statement refused deleted nothing; only a request left without an answer may have.
      throw new Error(
        answerLost(error)
          ? t("delete.maybe", { why: writeFailure(error, table) })
          : t("delete.failed", { why: writeFailure(error, table) }),
        { cause: error },
      );
    } finally {
      void reread();
    }
  };

  const total = rows.data?.total;
  const pages = total === undefined ? undefined : Math.max(1, Math.ceil(total / PAGE_ROWS));
  const go = (next: Partial<DataSearch>) => onSearch({ ...search, table: table.name, ...next });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterAsked, setFilterAsked] = useState<FilterAsked>();
  const shownColumn = (id: string) => grid.state.columnVisibility[id] !== false;
  const sortBy = (column: string) => {
    // Up, down, then back to the order of the key.
    if (sort !== column) go({ sort: column, order: "asc", page: undefined });
    else if (order === "asc") go({ order: "desc", page: undefined });
    else go({ sort: undefined, order: undefined, page: undefined });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => onSearch({})}>
          <ArrowLeft aria-hidden /> {t("home.back")}
        </Button>
        {/* Its name: the list of the tables, where another is chosen, is one step back. */}
        <h2 className="flex min-w-0 items-center gap-2 font-mono text-sm font-semibold">
          <span className="truncate">{table.name}</span>
          {extension !== undefined && <ExtensionTag id={extension} />}
        </h2>
        <SavedViews
          project={ids.projectId}
          table={table.name}
          current={{ sort, order, filters }}
          onApply={(view) =>
            go({
              sort: view.sort,
              order: view.order,
              filters: view.filters,
              page: undefined,
            })
          }
        />
        <FiltersPanel
          table={table}
          filters={filters}
          onChange={(next) => go({ filters: next.length > 0 ? next : undefined, page: undefined })}
          open={filtersOpen}
          onOpenChange={(open) => {
            setFiltersOpen(open);
            if (!open) setFilterAsked(undefined);
          }}
          asked={filterAsked}
        />
        <ColumnsPanel table={grid} save={layout.save} reset={layout.reset} size="icon" />
        {writable && (
          <>
            <Button
              onClick={() => {
                setSaid(undefined);
                setOpened({ mode: "new", side: opened?.side ?? "form" });
              }}
            >
              <Plus aria-hidden /> {t("rows.add")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setSaid(undefined);
                setBulkOpen(true);
              }}
            >
              <Upload aria-hidden /> {t("rows.import")}
            </Button>
            {picked.length > 0 && (
              <Button variant="destructive" onClick={() => askDelete(picked)}>
                <Trash2 aria-hidden /> {t("rows.delete", { count: picked.length })}
              </Button>
            )}
          </>
        )}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {said}
        </p>
      </div>
      {readOnly !== undefined && canWrite && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{readOnly}</span>
        </p>
      )}
      {!rows.data ? (
        rows.isError ? (
          <LoadError onRetry={rows.refetch}>{failureOf(rows.error)}</LoadError>
        ) : (
          <p className="text-sm text-muted-foreground">{t("rows.loading")}</p>
        )
      ) : (
        <>
          <StaleNotice query={rows}>{t("rows.stale")}</StaleNotice>
          <div className="min-w-0 overflow-x-auto rounded-xl border">
            <table
              aria-label={t("rows.of", { name: table.name })}
              aria-busy={rows.isPlaceholderData}
              className={cn(
                "w-full border-separate border-spacing-0 text-sm transition-opacity duration-base ease-move",
                rows.isPlaceholderData && "opacity-60 delay-wait",
              )}
              style={{ minWidth: grid.getTotalSize() }}
            >
              <thead>
                {grid.getHeaderGroups().map((group) => (
                  <tr key={group.id}>
                    <th
                      scope="col"
                      // Middle, between the name of a column and its type, which fill the other headers.
                      className="sticky left-0 z-1 border-b bg-background px-2 py-1.5 text-left align-middle pointer-coarse:py-3 pointer-coarse:pl-6"
                    >
                      {writable ? (
                        // The label is its target, 24 px (44 under a finger): a pseudo-element
                        // of a checkbox draws in Chromium only.
                        <label className={box}>
                          <Checkbox
                            aria-label={t("rows.pickPage")}
                            checked={shown.length > 0 && picked.length === shown.length}
                            indeterminate={picked.length > 0 && picked.length < shown.length}
                            disabled={shown.length === 0}
                            onChange={(event) =>
                              setChosen(
                                event.target.checked
                                  ? new Set(shown.map((row) => keyText(table, row)))
                                  : new Set(),
                              )
                            }
                          />
                        </label>
                      ) : (
                        <span className="sr-only">{t("rows.one")}</span>
                      )}
                    </th>
                    {group.headers.map((header) => {
                      const column = table.columns.find((item) => item.name === header.column.id)!;
                      const said = columnSaid(table, column);
                      const sorted = sort === column.name;
                      const under = sorted ? `${said} · ${orderSaid(column.type, order)}` : said;
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          aria-sort={ariaSort(sorted, order === "desc")}
                          style={{ width: header.getSize() }}
                          // Room above and below its sort button for a finger, 44 px.
                          className="relative border-b bg-background px-3 py-1.5 text-left align-top font-medium pointer-coarse:py-3"
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            {/* Apart enough that a short name (« id ») keeps the room of a target
                                beside the button of the menu. */}
                            <span className="flex items-start gap-2">
                              {/* A name of the code breaks anywhere rather than be cut: a cut
                                  would clip the target of its button. */}
                              <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                                <SortButton
                                  label={column.name}
                                  direction={ariaSort(sorted, order === "desc")}
                                  onClick={() => sortBy(column.name)}
                                >
                                  {breakable(column.name)}
                                </SortButton>
                              </span>
                              <ColumnMenu
                                name={column.name}
                                sorted={sorted ? order : undefined}
                                onSort={(next) =>
                                  go({ sort: column.name, order: next, page: undefined })
                                }
                                onFilter={(from) => {
                                  // A filter on the column joins the others, its value left to type.
                                  go({
                                    filters: [...filters, newFilter(table, column.name)],
                                    page: undefined,
                                  });
                                  setFilterAsked({ column: column.name, from });
                                  setFiltersOpen(true);
                                }}
                                onHide={() => header.column.toggleVisibility(false)}
                                moves={{
                                  left:
                                    columnMove(grid, column.name, -1, shownColumn) !== undefined,
                                  right:
                                    columnMove(grid, column.name, 1, shownColumn) !== undefined,
                                }}
                                onMove={(by) => {
                                  const change = columnMove(grid, column.name, by, shownColumn);
                                  if (change) layout.save(change);
                                }}
                                editor={editor(column.name)}
                              />
                            </span>
                            <CutText
                              title={under}
                              className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground"
                            >
                              {/* Its icon and its colour say the family; the words stay one text. */}
                              <TypeBadge type={column.type} iconOnly className="shrink-0" />
                              <span className="truncate">{under}</span>
                            </CutText>
                          </span>
                          <ResizeHandle
                            label={column.name}
                            width={header.getSize()}
                            onPointerDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onResize={(width) =>
                              grid.setColumnSizing((old) => ({
                                ...old,
                                [header.column.id]: clampWidth(width),
                              }))
                            }
                            active={header.column.getIsResizing()}
                          />
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {grid.getRowModel().rows.map((row) => {
                  const values = row.original;
                  const named = keySaid(table, values);
                  const open =
                    opened?.mode === "row" && keyText(table, opened.row) === keyText(table, values);
                  const pickedHere = chosen.has(keyText(table, values));
                  const show = (side: RowSide) => {
                    setSaid(undefined);
                    setOpened({ mode: "row", row: values, side });
                  };
                  return (
                    <tr
                      key={row.id}
                      className={
                        // Opaque, as the chosen run: the pinned first cell covers what scrolls.
                        // On a chosen row, the blue of a link is under 4.5:1 in the light
                        // theme: a relation reads in the colour of the text, underlined.
                        open || pickedHere
                          ? "[&_[data-relation]]:text-foreground [&_[data-relation]]:underline [&>td]:bg-selected"
                          : "[&>td]:bg-background hover:[&>td]:bg-row-hover"
                      }
                    >
                      <td className="sticky left-0 z-1 border-b px-2 py-1 pointer-coarse:pl-6">
                        <span className="flex items-center gap-1">
                          {writable && (
                            <label className={box}>
                              <Checkbox
                                aria-label={t("rows.pick", { name: named })}
                                checked={pickedHere}
                                onChange={(event) => choose(values, event.target.checked)}
                              />
                            </label>
                          )}
                          <IconButton
                            label={t("rows.openNamed", { name: named })}
                            title={t("rows.open")}
                            aria-pressed={open && opened.side === "form"}
                            onClick={() => show("form")}
                          >
                            <PanelRight aria-hidden />
                          </IconButton>
                        </span>
                      </td>
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          style={{ width: cell.column.getSize(), maxWidth: cell.column.getSize() }}
                          className="border-b px-3 py-1.5 font-mono text-xs"
                        >
                          <grid.FlexRender cell={cell} />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.data.rows.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                {active.length > 0 ? t("rows.noMatch") : t("emptyTable", { name: table.name })}
              </p>
            )}
          </div>
          <nav aria-label={t("rows.pages")} className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {t("rows.page", { count: total ?? 0, page, pages: pages ?? 1 })}
            </span>
            <IconButton
              size="icon-sm"
              label={t("rows.previous")}
              disabled={page <= 1}
              onClick={() => go({ page: page - 1 > 1 ? page - 1 : undefined })}
            >
              <ChevronLeft aria-hidden />
            </IconButton>
            <IconButton
              size="icon-sm"
              label={t("rows.next")}
              disabled={pages === undefined || page >= pages}
              onClick={() => go({ page: page + 1 })}
            >
              <ChevronRight aria-hidden />
            </IconButton>
          </nav>
        </>
      )}
      {related.length > 0 && (
        <RelatedRowPanel
          ids={ids}
          revision={revision}
          tables={tables}
          stack={related}
          onOpen={(next) => setRelated([...related, next])}
          onBack={() => setRelated(related.slice(0, -1))}
          onOpenTable={(row) => {
            closeRelated();
            onSearch({
              table: row.table.name,
              filters: [{ column: row.column, op: "eq", value: row.value }],
            });
          }}
          onClose={closeRelated}
        />
      )}
      {opened && (
        <RowPanel
          ids={ids}
          tables={tables}
          table={table}
          opened={opened}
          writable={writable}
          said={(column) => columnSaid(table, column)}
          onSide={(side) => setOpened({ ...opened, side })}
          onSave={save}
          onDelete={() => {
            if (opened.mode === "row") askDelete([opened.row]);
          }}
          onClose={close}
          footer={
            changesAccess &&
            opened.mode === "row" && (
              <PersonAccess
                key={keyText(table, opened.row)}
                ids={ids}
                environment={environment}
                table={table}
                row={opened.row}
                onChanged={(row) => {
                  setOpened({ ...opened, row });
                  void reread();
                }}
              />
            )
          }
        />
      )}
      <BulkRowsDialog
        table={table}
        revision={revision}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onAdd={addRows}
        onAdded={onRowsAdded}
      />
      <DeleteRowsDialog
        table={table.name}
        environment={environment}
        keys={deleting.map((row) => keySaid(table, row))}
        pointing={pointing}
        open={asking}
        onOpenChange={setAsking}
        onDelete={() => deleteRows(deleting)}
        onShow={showPointing}
      />
    </div>
  );
}
