import {
  checkNewTable,
  createTable,
  type NewTable,
  SCHEMA_PATH,
  tablePathOf,
  tableReferenceOf,
  tableVariableOf,
} from "@repo/element-index";
import { useQuery } from "@tanstack/react-query";
import { Table } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useListProjects } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { useMissingPieces } from "#src/components/missing-pieces";
import { readShown } from "#src/components/new-element";
import { ElementDialog, useCreation } from "#src/components/new-element-dialog";
import { repositoryRefusal } from "#src/components/repository-settings";
import { ColumnItem, type ColumnRow, ColumnRows, columnOfRow } from "#src/components/table-columns";
import { Field, FieldError } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { wordsOf } from "#src/lib/data/type-words";
import { fileName } from "#src/lib/editor/files";

// « Nouvelle table » (mockup V3-nouvel-element, lot 8 of the big test): its file where the
// generator writes the tables of a project, whatever the folder chosen, its columns between its
// key and its date, and its export in the schema drizzle-kit reads. Saved as drafts, all or none.
// Its migration is written by the tool after the commit, as after any commit that changes tables.

export function NewTableDialog({
  projectId,
  branch,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder chosen: a table goes in the tables of the project wherever it is asked. */
  folder?: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation(["creating", "common"]);
  const nameId = useId();
  const [name, setName] = useState("");
  const [rows, setRows] = useState<ColumnRow[]>([]);
  const creation = useCreation([name, rows]);
  const { tried, setTried, sending, failure } = creation;
  const pieces = useMissingPieces(projectId, branch, "database", { enabled: open });
  // A table with no API is allowed, and said to be read by nothing (ADR 0025).
  const applications = useListProjects().data?.projects.find((each) => each.id === projectId)
    ?.applications.length;

  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  // The key of the modules the other dialogs read: a creation reads them all again.
  const schema = useQuery({
    queryKey: ["new-workflow-module", projectId, branch, SCHEMA_PATH],
    queryFn: () => readShown(projectId, branch, SCHEMA_PATH),
    enabled: open,
  });

  const elements = useMemo(() => index.data?.elements ?? [], [index.data]);
  // What a relation can point at: the tables of the project with a key id, drafts too.
  const tables = useMemo(
    () =>
      elements
        .flatMap((element) => (element.kind === "table" ? [tableReferenceOf(element)] : []))
        .filter((reference) => reference !== undefined)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [elements],
  );
  const table: NewTable = {
    name: name.trim(),
    columns: rows.map((row) => columnOfRow(row, tables)),
  };
  const file = tablePathOf(table.name);
  const variable = tableVariableOf(table.name);
  const nameValid = checkNewTable({ name: table.name, columns: [] }) === undefined;
  // Said as it is typed, as an event's name is: refused only at « Créer », « Commandes été » went
  // unsaid with a file named after it (first pass of the staging test of 2026-12-13).
  const badName = table.name !== "" && !nameValid;
  // Its name in the database, and the variable the code reads it by: either taken is refused.
  const takenBy = elements.find(
    (element) =>
      element.kind === "table" && (element.name === table.name || element.declaredAs === variable),
  );
  const problem =
    checkNewTable(table) ??
    (takenBy ? t("nameTaken", { name: table.name, path: takenBy.path }) : undefined) ??
    (elements.some((element) => element.path === file) ||
    drafts.drafts.some((draft) => draft.path === file)
      ? t("fileExists", { file: fileName(file) })
      : undefined);
  const placeProblem = schema.isError
    ? t("place.notRead", { path: SCHEMA_PATH, reason: repositoryRefusal(schema.error) })
    : // With no database yet, its schema comes with it.
      schema.data === null && !pieces.isPending && pieces.missing === undefined
      ? t("table.noSchema", { path: SCHEMA_PATH })
      : undefined;

  const reset = () => {
    setName("");
    setRows([]);
    creation.reset();
  };

  const submit = () =>
    creation.create({
      projectId,
      branch,
      drafts,
      pieces,
      path: SCHEMA_PATH,
      problem: placeProblem ?? problem,
      create: (beside) => createTable(table, beside),
      onMade: (made) => {
        reset();
        onCreated(made);
      },
    });

  // A name taken or wrong is said under its field, once.
  const shown = placeProblem ?? (tried && !takenBy && !badName ? problem : undefined) ?? failure;
  return (
    <ElementDialog
      icon={Table}
      title={t("table.title")}
      open={open}
      onOpenChange={(next, details) => {
        // What is typed stays until « Annuler »: closed by Échap or a click beside it, the dialog
        // opens again as it was left (gardening test of 2026-12-14, J5).
        if (!next && details.reason === "close-press") reset();
        onOpenChange(next);
      }}
      // As high as the screen leaves it under its place: its columns scroll, its buttons stay.
      className="flex max-h-[calc(88svh-1rem)] w-[min(calc(100vw-2rem),40rem)] max-w-none flex-col gap-4 p-5"
      formClassName="flex min-h-0 flex-col gap-4"
      sending={sending}
      error={shown}
      disabled={
        takenBy !== undefined ||
        badName ||
        placeProblem !== undefined ||
        (!schema.data && pieces.missing === undefined)
      }
      onSubmit={() => void submit()}
    >
      {/* Its focus rings drawn whole: the scroll would cut them at its edges. */}
      <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1">
        <Field>
          <RequiredLabel htmlFor={nameId}>{t("name")}</RequiredLabel>
          <Input
            id={nameId}
            value={name}
            required
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder={t("table.nameExample")}
            aria-invalid={takenBy !== undefined || badName}
            onChange={(changed) => setName(changed.target.value)}
          />
          {takenBy ? (
            <FieldError>{t("nameOf", { file: fileName(takenBy.path) })}</FieldError>
          ) : (
            badName && <FieldError>{t("table.badName")}</FieldError>
          )}
        </Field>
        <ColumnRows
          rows={rows}
          tables={tables}
          onRowsChange={setRows}
          // A column just added has no name yet: said at the next « Créer », not at once.
          onAdd={() => setTried(false)}
          before={<ColumnItem name="id" summary={`${wordsOf("uuid")} · ${t("table.key")}`} />}
          // Made when the row is: `defaultNow`.
          after={<ColumnItem name="created_at" summary={wordsOf("datetime")} />}
        />
        {pieces.note}
        {applications === 0 && <p className="text-sm text-muted-foreground">{t("table.noApi")}</p>}
      </div>
    </ElementDialog>
  );
}
