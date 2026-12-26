import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { useGetRepository } from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { BranchSelect } from "#src/components/branch-select";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { startBranchOf } from "#src/lib/editor/editor-branch";

/**
 * The branch the changes of the extensions go to, as drafts: the one the editor opens on (Local's),
 * where the work of the person is, not the default branch, which holds none of it (R17). A protected
 * branch receives none (the API refuses it): it stays in the list, greyed.
 */
export function useDraftBranch(project: Project) {
  const repository = useGetRepository(project.id);
  const [chosen, setChosen] = useState<string>();
  const workspace = repository.data?.workspace ?? null;
  const names = workspace?.branches.map((known) => known.name) ?? [];
  const locked = new Set(
    project.environments
      .filter((environment) => environment.protected && environment.branch !== null)
      .map((environment) => environment.branch),
  );
  const open = names.filter((name) => !locked.has(name));
  const start = workspace === null ? undefined : startBranchOf(project, workspace);
  const wanted = [chosen, start].find((name) => name !== undefined && open.includes(name));
  return {
    repository,
    names,
    /** Undefined while the repository is read, without one, or when every branch is protected. */
    branch: wanted ?? open[0],
    field: {
      project,
      names,
      ...(workspace === null ? {} : { defaultBranch: workspace.defaultBranch }),
      isDisabled: (name: string) => locked.has(name),
      onValueChange: setChosen,
    },
  };
}

type DraftBranch = ReturnType<typeof useDraftBranch>;

/** The field of `useDraftBranch`, which says where the changes go. */
export function DraftBranchField({
  branch,
  field,
  disabled,
}: {
  branch: string;
  field: DraftBranch["field"];
  disabled: boolean;
}) {
  const { t } = useTranslation("extensions");
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t("add.branch")}</FieldLabel>
      <BranchSelect
        {...field}
        id={id}
        value={branch}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
      />
      <FieldDescription id={`${id}-hint`}>{t("add.branchHint", { branch })}</FieldDescription>
    </Field>
  );
}

/** Why there is no branch to choose: still read, unreadable, none, or all of them protected. */
export function NoDraftBranch({ repository, names }: Pick<DraftBranch, "repository" | "names">) {
  const { t } = useTranslation("extensions");
  return (
    <p className="text-sm text-muted-foreground">
      {repository.isPending
        ? t("add.reading")
        : repository.data === undefined
          ? t("add.unread")
          : names.length > 0
            ? t("add.allProtected")
            : t("add.noRepository")}
    </p>
  );
}
