import {
  checkNewEvent,
  createEvent,
  eventNameOf,
  eventPathOf,
  isEventName,
  type NewEvent,
} from "@repo/element-index";
import { Zap } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { type FieldRow, FieldRows, type FieldWords } from "#src/components/field-rows";
import { FolderElementDialog, useModuleElement } from "#src/components/folder-element-dialog";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { i18n } from "#src/i18n/i18n";
import { fileName } from "#src/lib/editor/files";

// « Nouvel événement » (mockup V3-nouvel-element, lot 8 of the big test): its file in the folder
// `events/` of the one chosen, its payload from the fields given, and its declaration to the
// engine in the nearest module. Saved as drafts, all or none. Its name is drawn from its label,
// as the slug of a workflow from its name: « Commande créée » was taken for a name, said free,
// and refused on Créer only (test of 2026-12-13).

const PAYLOAD: FieldWords = {
  get title() {
    return i18n.t("creating:event.payload");
  },
  name: (place) => i18n.t("creating:event.fieldName", { place }),
  type: (row) => i18n.t("creating:event.fieldType", { row }),
  remove: (row) => i18n.t("creating:event.removeField", { row }),
  get add() {
    return i18n.t("creating:event.addField");
  },
};

export function NewEventDialog({
  projectId,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder chosen: the one last gone to in the explorer, or that of the file open. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation(["creating", "common"]);
  const labelId = useId();
  const nameId = useId();
  const [label, setLabel] = useState("");
  const [typedName, setTypedName] = useState<string>();
  const [rows, setRows] = useState<FieldRow[]>([]);
  const moduleElement = useModuleElement({
    projectId,
    branch,
    folder,
    drafts,
    open,
    nothing: t("event.nothing"),
  });
  const { creation, elementFolder, nameRef, pieces, elements, module, placeProblem } =
    moduleElement;
  const { tried, setTried, sending, failure } = creation;
  const { place } = elementFolder;

  const name = typedName ?? eventNameOf(label);
  const event: NewEvent = {
    folder: place,
    name: name.trim(),
    description: label.trim(),
    fields: rows.map((row) => ({
      name: row.name.trim(),
      type: row.type,
      ...(row.type === "enum" && { values: row.values }),
    })),
  };
  // The name alone, said as it is typed: the rest waits for Créer.
  const badName = event.name !== "" && !isEventName(event.name);
  const file = eventPathOf(event);
  // An event's name is the project's: two events of a name, and a workflow waits for either.
  const takenBy = elements.find(
    (element) => element.kind === "event" && element.name === event.name,
  );
  const problem =
    checkNewEvent(event) ??
    (takenBy ? t("nameTaken", { name: event.name, path: takenBy.path }) : undefined) ??
    moduleElement.fileTaken(file);

  const reset = () => {
    setLabel("");
    setTypedName(undefined);
    setRows([]);
    creation.reset();
    elementFolder.reset();
  };

  const submit = () =>
    moduleElement.create({
      problem,
      create: (beside) => createEvent(event, beside),
      onMade: (made) => {
        reset();
        onCreated(made);
      },
    });

  // A name taken or wrong is said under its field, once.
  const shown =
    moduleElement.folderError ?? (tried && !takenBy && !badName ? problem : undefined) ?? failure;
  return (
    <FolderElementDialog
      folder={folder}
      elementFolder={elementFolder}
      nameRef={nameRef}
      icon={Zap}
      title={t("event.title")}
      open={open}
      onOpenChange={(next, details) => {
        // What is typed stays until « Annuler »: closed by Échap or a click beside it, the dialog
        // opens again as it was left (gardening test of 2026-12-14, J5).
        if (!next && details.reason === "close-press") reset();
        onOpenChange(next);
      }}
      sending={sending}
      error={shown}
      disabled={takenBy !== undefined || badName || placeProblem !== undefined || !module.data}
      onSubmit={() => void submit()}
    >
      <Field>
        <RequiredLabel htmlFor={labelId}>{t("name")}</RequiredLabel>
        <Input
          id={labelId}
          ref={nameRef}
          value={label}
          required
          autoComplete="off"
          placeholder={t("event.labelExample")}
          onChange={(changed) => setLabel(changed.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={nameId}>{t("slug")}</FieldLabel>
        <Input
          id={nameId}
          value={name}
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("event.nameExample")}
          aria-invalid={takenBy !== undefined || badName}
          onChange={(changed) => setTypedName(changed.target.value)}
        />
        {takenBy ? (
          <FieldError>{t("nameOf", { file: fileName(takenBy.path) })}</FieldError>
        ) : (
          badName && <FieldError>{t("event.badName")}</FieldError>
        )}
      </Field>
      <FieldRows
        words={PAYLOAD}
        rows={rows}
        onRowsChange={setRows}
        // A field just added has no name yet: said on Créer, not before it is typed.
        onAdd={() => setTried(false)}
      />
      {pieces.note}
    </FolderElementDialog>
  );
}
