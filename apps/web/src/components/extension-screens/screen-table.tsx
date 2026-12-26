import { type ExtensionScreenComponent, sayIn } from "@repo/schemas";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  DocumentField,
  documentQuery,
  fill,
  ICONS,
  MARKS,
  RowExtension,
  type Where,
} from "#src/components/extension-screens/document-field";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { SearchField } from "#src/components/list-head";
import { UsedBy, UsedByLegend } from "#src/components/permission-uses/used-by";
import { EXTENSION_PACKAGE, filling, readAt } from "#src/lib/extension-screens";
import { fold } from "#src/lib/fold";
import { cn } from "#src/lib/utils";

type TableComponent = Extract<ExtensionScreenComponent, { type: "table" }>;
type ColumnComponent = Extract<ExtensionScreenComponent, { type: "column" }>;

/** One column to draw: its words, its cells, and the extension whose data its cells read. */
interface Drawn {
  key: string;
  title: string;
  badge?: string | undefined;
  /** More badges, from the flags the element holds. */
  badges?: string[] | undefined;
  /** A line before it: where roles end and profiles begin. */
  startsGroup?: boolean | undefined;
  /** Said in place of the cells: this column's role goes beyond every right. */
  bypass?: string | undefined;
  cells: ColumnComponent["cells"];
  /** A slot opened once per cell, before its icons (the scope of the row). */
  extend?: string | undefined;
  where: Where;
}

/** The same screen reading the data of another extension: only to read, never to write. */
const readerOf = (from: Where, extension: string | undefined): Where =>
  extension === undefined ? from : { ...from, extension };

/** The tint of a step of a heat map: a surface and a border, read in light and dark. */
const HEAT = {
  neutral: "border-border bg-muted",
  info: "border-status-running/40 bg-status-running/25",
  success: "border-status-completed/40 bg-status-completed/30",
  warning: "border-status-waiting/40 bg-status-waiting/30",
  danger: "border-status-failed/40 bg-status-failed/30",
} as const;

/** A key that may stand in a path of a document: letters, digits, `_` and `-`. */
const SAFE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * A grid of fields, one cell per row and column (ADR 0090). Rows come from the tables of the
 * project or from an array of a document; columns are written in the screen, made one per element
 * of an array, or brought by other extensions through a slot: each cell reads and writes the data
 * of the extension that brought its column.
 */
export function TableView({ component, where }: { component: TableComponent; where: Where }) {
  const { i18n, t } = useTranslation("screens");
  const [search, setSearch] = useState("");
  const say = (words: Parameters<typeof sayIn>[1], from = where) =>
    sayIn(i18n.language, words, from.messages);

  // Every column, with the extension it comes from.
  const sources: { column: ColumnComponent; from: Where }[] = component.columns.flatMap((each) => {
    if (each.type === "column") return [{ column: each, from: where }];
    return filling(where.screens, each.at, each.mode).flatMap((contribution) =>
      contribution.screen.body.flatMap((part) =>
        part.type === "column"
          ? [
              {
                column: part,
                from: {
                  ...where,
                  extension: contribution.extension,
                  messages: contribution.messages,
                },
              },
            ]
          : [],
      ),
    );
  });

  const wanted = [
    ...sources.flatMap(({ column, from }) =>
      column.each
        ? [{ from: readerOf(from, column.each.extension), file: column.each.document }]
        : [],
    ),
    // A heat map reads the documents of its cells itself, to value each one.
    ...(component.heat
      ? sources.flatMap(({ column, from }) =>
          column.cells.map((cell) => ({ from, file: cell.document })),
        )
      : []),
    ...("document" in component.rows
      ? [{ from: readerOf(where, component.rows.extension), file: component.rows.document }]
      : []),
  ];
  /** The documents of other extensions that a column or the rows read, and that they do not share. */
  const unshared: string[] = [];
  const asked = (extension: string | undefined, file: string) => {
    if (extension === undefined || extension === where.extension) return;
    const declared = where.documents
      .find((one) => one.extension === extension)
      ?.declarations.find((one) => one.file === file);
    if (!declared?.shared) unshared.push(extension);
  };
  for (const { column } of sources)
    if (column.each) asked(column.each.extension, column.each.document);
  if ("document" in component.rows) asked(component.rows.extension, component.rows.document);

  const documents = useQueries({
    queries: wanted.map(({ from, file }) => documentQuery(from, file)),
  });
  const valueOf = (from: Where, file: string) =>
    documents[wanted.findIndex((one) => one.from.extension === from.extension && one.file === file)]
      ?.data?.value;
  /** Only a document the other extension declared shared is read; otherwise there is nothing. */
  const valueRead = (extension: string | undefined, from: Where, file: string) =>
    extension !== undefined && unshared.includes(extension)
      ? undefined
      : valueOf(readerOf(from, extension), file);

  const index = useIndexWithDrafts(where.projectId, where.branch, {
    enabled: "tool" in component.rows || component.usedBy !== undefined,
  });
  // Where the code asks for each permission, and how many apps it lives in (their folder is named
  // in a path only when there are several).
  const uses = index.data?.permissionUses ?? [];
  const apps = new Set(uses.map((use) => /^apps\/([^/]+)\//.exec(use.path)?.[1])).size;

  const extensionTables = "tool" in component.rows && component.rows.extensionTables;
  const allRows: { key: string; title: string; subtitle?: string }[] =
    "tool" in component.rows
      ? (index.data?.elements ?? [])
          .flatMap((element) =>
            element.kind === "table" &&
            element.name !== undefined &&
            // A table an extension brings lives in its package folder, `packages/owner--name/`.
            (extensionTables || !EXTENSION_PACKAGE.test(element.path))
              ? [element.name]
              : [],
          )
          .toSorted((a, b) => a.localeCompare(b))
          .map((name) => ({ key: name, title: name }))
      : (() => {
          const rule = component.rows;
          const found = readAt(valueRead(rule.extension, where, rule.document), rule.path);
          return (Array.isArray(found) ? found : []).flatMap((row) => {
            const key = readAt(row, rule.key);
            const title = readAt(row, rule.title);
            // One muted line under the title: what each path holds, said by its own text if any.
            const subtitle = (rule.subtitle ?? [])
              .flatMap((each) => {
                const value = readAt(row, each.path);
                if (typeof value !== "string" || value === "") return [];
                return [each.text ? say(each.text).replace("{value}", value) : value];
              })
              .join(" · ");
            return typeof key === "string" && typeof title === "string"
              ? [{ key, title, subtitle }]
              : [];
          });
        })();

  const rows = allRows.filter((row) => fold(row.title).includes(fold(search.trim())));

  /** The strongest weight among the options a cell's fields have chosen: what a heat map shows. */
  const weightOf = (row: string, column: Drawn) => {
    let strongest: number | undefined;
    for (const cell of column.cells) {
      const value = readAt(
        valueOf(column.where, cell.document),
        fill(cell.path, { row, column: column.key, field: cell.key }),
      );
      const weight = (cell.options ?? []).find((each) => each.value === value)?.weight;
      if (weight !== undefined && (strongest === undefined || weight > strongest))
        strongest = weight;
    }
    return strongest ?? 0;
  };
  const stepOf = (weight: number) =>
    component.heat?.scale.find((step) => weight <= step.max) ?? component.heat?.scale.at(-1);

  const columns: Drawn[] = sources.flatMap(({ column, from }) => {
    if (column.each) {
      const rule = column.each;
      const found = readAt(valueRead(rule.extension, from, rule.document), rule.path);
      return (Array.isArray(found) ? found : []).flatMap((element) => {
        const key = readAt(element, rule.key);
        const title = readAt(element, rule.title);
        const badge = rule.badge ? readAt(element, rule.badge) : undefined;
        const root = valueRead(rule.extension, from, rule.document);
        return typeof key === "string" && typeof title === "string"
          ? [
              {
                key,
                title,
                // The badge of each element, else the one the column says for all of them.
                badge:
                  typeof badge === "string"
                    ? badge
                    : column.badge
                      ? say(column.badge, from)
                      : undefined,
                badges: (rule.badges ?? [])
                  .filter((each) =>
                    each.when !== undefined
                      ? readAt(element, each.when) === true
                      : each.keyAt !== undefined && readAt(root, each.keyAt) === key,
                  )
                  .map((each) => say(each.text, from)),
                startsGroup: column.startsGroup,
                bypass:
                  rule.bypass &&
                  readAt(element, rule.bypass.when) === true &&
                  (rule.bypass.with === undefined || readAt(root, rule.bypass.with) === true)
                    ? say(rule.bypass.text, from)
                    : undefined,
                cells: column.cells,
                extend: column.extend?.at,
                where: from,
              },
            ]
          : [];
      });
    }
    return column.key
      ? [
          {
            key: column.key,
            title: column.title ? say(column.title, from) : column.key,
            badge: column.badge ? say(column.badge, from) : undefined,
            startsGroup: column.startsGroup,
            cells: column.cells,
            extend: column.extend?.at,
            where: from,
          },
        ]
      : [];
  });

  // The corner marks other extensions give to the icons (the scope of a right), once each, said by
  // the label of the option that carries them: the legend explains them (#1906).
  const marks = [
    ...new Map(
      [
        ...new Set(
          columns.flatMap((column) => [
            ...(column.extend ? [column.extend] : []),
            // The slot of each icon (the scope of one action) carries marks too.
            ...column.cells.flatMap((cell) =>
              cell.type === "field" && cell.extend ? [cell.extend.at] : [],
            ),
          ]),
        ),
      ]
        .flatMap((at) => filling(where.screens, at, "multiple"))
        .flatMap((contribution) =>
          contribution.screen.body.flatMap((part) =>
            part.type === "choice-group"
              ? part.options.flatMap((option) =>
                  option.mark
                    ? [
                        [
                          option.mark,
                          sayIn(i18n.language, option.label, contribution.messages),
                        ] as const,
                      ]
                    : [],
                )
              : [],
          ),
        ),
    ),
  ];
  return (
    <div className="flex flex-col gap-2">
      {[...new Set(unshared)].map((extension) => (
        <div
          key={extension}
          role="note"
          className="rounded-md border px-3 py-2 text-sm text-muted-foreground"
        >
          {t("table.notShared", { extension })}
        </div>
      ))}
      {component.search && (
        <div className="flex w-64">
          <SearchField label={t("table.search")} value={search} onChange={setSearch} />
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="px-3 py-2 font-normal">
                {component.rowTitle ? say(component.rowTitle) : null}
              </th>
              {columns.map((column) => (
                <th
                  key={`${column.where.extension}/${column.key}`}
                  className={cn("px-3 py-2 font-normal", column.startsGroup && "border-l")}
                >
                  <span>{column.title}</span>
                  {[column.badge, ...(column.badges ?? [])]
                    .flatMap((badge) => (badge ? [badge] : []))
                    .map((badge) => (
                      <span key={badge} className="ml-1.5 rounded-md border px-1.5 text-xs">
                        {badge}
                      </span>
                    ))}
                </th>
              ))}
              {component.usedBy && (
                <th className="border-l px-3 py-2 font-normal">{say(component.usedBy.title)}</th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b last:border-b-0">
                <th scope="row" className="px-3 py-2 text-left font-mono font-normal">
                  {row.title}
                  {row.subtitle && (
                    <span className="block font-sans text-xs text-muted-foreground">
                      {row.subtitle}
                    </span>
                  )}
                </th>
                {columns.map((column) => (
                  <td
                    key={`${column.where.extension}/${column.key}`}
                    className={cn("px-3 py-2", column.startsGroup && "border-l")}
                  >
                    {column.bypass ? (
                      <span className="text-xs text-muted-foreground">{column.bypass}</span>
                    ) : component.heat ? (
                      (() => {
                        const step = stepOf(weightOf(row.key, column));
                        const Icon = step?.icon ? ICONS[step.icon] : undefined;
                        return (
                          <span
                            role="img"
                            aria-label={`${row.title}, ${column.title}: ${step ? say(step.label) : ""}`}
                            className={cn(
                              "flex h-6 w-10 items-center justify-center rounded-sm border",
                              HEAT[step?.tone ?? "neutral"],
                            )}
                          >
                            {Icon && <Icon aria-hidden className="size-3.5" />}
                          </span>
                        );
                      })()
                    ) : (
                      <div className="flex items-center gap-1">
                        {column.extend && SAFE_KEY.test(row.key) && SAFE_KEY.test(column.key) && (
                          <RowExtension
                            at={column.extend}
                            where={column.where}
                            vars={{ row: row.key, column: column.key }}
                            context={`${row.title}, ${column.title}`}
                          />
                        )}
                        {SAFE_KEY.test(row.key) && SAFE_KEY.test(column.key)
                          ? column.cells.map((cell) => (
                              <DocumentField
                                key={`${cell.key ?? ""}${cell.path}`}
                                where={column.where}
                                component={cell}
                                vars={{ row: row.key, column: column.key }}
                                context={`${row.title}, ${column.title}`}
                              />
                            ))
                          : null}
                      </div>
                    )}
                  </td>
                ))}
                {component.usedBy && (
                  <td className="border-l px-3 py-2">
                    <UsedBy uses={uses.filter((use) => use.name === row.title)} apps={apps} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {component.heat && (
        <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          {component.heat.scale.map((step, at) => {
            const Icon = step.icon ? ICONS[step.icon] : undefined;
            return (
              // eslint-disable-next-line react/no-array-index-key
              <li key={at} className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "flex items-center justify-center rounded-sm border",
                    Icon ? "h-5 w-7 text-foreground" : "size-3",
                    HEAT[step.tone],
                  )}
                >
                  {Icon && <Icon aria-hidden className="size-3" />}
                </span>
                {say(step.label)}
              </li>
            );
          })}
        </ul>
      )}
      {component.usedBy && <UsedByLegend />}
      {(component.legend || marks.length > 0) && (
        <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          {(component.legend ?? []).map((each, at) => (
            // eslint-disable-next-line react/no-array-index-key
            <li key={at}>{say(each.text)}</li>
          ))}
          {marks.map(([mark, label]) => (
            <li key={mark} className="flex items-center gap-1.5">
              <span aria-hidden className={cn("size-1.5 bg-current", MARKS[mark])} />
              {label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
