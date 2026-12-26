import {
  checkNewFunction,
  createFunction,
  functionPathOf,
  type NewFunction,
  slugOf,
} from "@repo/element-index";
import { SquareFunction } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FolderElementDialog, useModuleElement } from "#src/components/folder-element-dialog";
import { Field, FieldError } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { fileName } from "#src/lib/editor/files";

// « Nouvelle fonction » (mockup V3-nouvel-element, lot 8 of the big test): its file in the folder
// `functions/` of the one chosen, a class of steps (ADR 0023) with a first one, empty, and the
// class in the providers of the nearest module, where the workflows of that module find it.
// Saved as drafts, all or none.

/** The name as it is typed: a slug, with the hyphen of a word still to come. */
const slugTyped = (text: string) => {
  const slug = slugOf(text);
  return slug !== "" && /[^a-z0-9]$/i.test(text) ? `${slug}-` : slug;
};

export function NewFunctionDialog({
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
  const nameId = useId();
  const [typed, setTyped] = useState("");
  const moduleElement = useModuleElement({
    projectId,
    branch,
    folder,
    drafts,
    open,
    nothing: t("function.nothing"),
  });
  const { creation, elementFolder, nameRef, pieces, elements, module, placeProblem } =
    moduleElement;
  const { tried, sending, failure } = creation;
  const { place } = elementFolder;

  const fn: NewFunction = { folder: place, slug: slugOf(typed) };
  const file = functionPathOf(fn);
  // The keys of its steps start with its slug: two functions of a slug would share them.
  const takenBy = elements.find(
    (element) => element.kind === "function" && element.slug === fn.slug,
  );
  const problem =
    checkNewFunction(fn) ??
    (takenBy ? t("nameTaken", { name: fn.slug, path: takenBy.path }) : undefined) ??
    moduleElement.fileTaken(file);

  const reset = () => {
    setTyped("");
    creation.reset();
    elementFolder.reset();
  };

  const submit = () =>
    moduleElement.create({
      problem,
      create: (beside) => createFunction(fn, beside),
      onMade: (made) => {
        reset();
        onCreated(made);
      },
    });

  // A name taken is said under its field, once.
  const shown = moduleElement.folderError ?? (tried && !takenBy ? problem : undefined) ?? failure;
  return (
    <FolderElementDialog
      folder={folder}
      elementFolder={elementFolder}
      nameRef={nameRef}
      icon={SquareFunction}
      title={t("function.title")}
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      sending={sending}
      error={shown}
      disabled={takenBy !== undefined || placeProblem !== undefined || !module.data}
      onSubmit={() => void submit()}
    >
      <Field>
        <RequiredLabel htmlFor={nameId}>{t("name")}</RequiredLabel>
        <Input
          id={nameId}
          ref={nameRef}
          value={typed}
          required
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("function.nameExample")}
          aria-invalid={takenBy !== undefined}
          onChange={(changed) => setTyped(slugTyped(changed.target.value))}
        />
        {takenBy && <FieldError>{t("nameOf", { file: fileName(takenBy.path) })}</FieldError>}
      </Field>
      {pieces.note}
    </FolderElementDialog>
  );
}
