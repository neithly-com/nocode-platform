import { createApplicationSchema, MAX_APPLICATIONS, slugOf } from "@repo/schemas";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FolderPlus, Server, Undo2 } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  createApplication,
  getListDraftsQueryKey,
  getReadRepositoryFileQueryOptions,
  getReadRepositoryTreeQueryOptions,
  useGetRepository,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { BranchSelect } from "#src/components/branch-select";
import { FormDialog } from "#src/components/form-dialog";
import type { WriteProject } from "#src/components/project-writes";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Combobox } from "#src/components/ui/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { i18n } from "#src/i18n/i18n";
import { statusOf, answeredProblem, answeredSaid } from "#src/lib/api-error";
import { useAppKinds } from "#src/lib/applications-read";
import { projectEditorLink } from "#src/lib/links";

// « Nouvelle application » (mockup F-application-nouvelle, lot 3 of the big test): the folder
// apps/<dossier> made from the model of an API, as drafts of a branch; the application is « À
// venir » until the default branch has its folder.

/** The tool's own model of an API: offered first, and alone until the kinds are read. */
const NESTJS = { id: "nestjs", label: "NestJS", extension: false };

/** The port where the first application of a project listens on a developer's machine. */
const FIRST_PORT = 3000;

/** The port an `.env.example` gives its application: its line PORT=. */
const portOf = (text: string) => {
  const found = /^PORT=(\d+)\s*$/m.exec(text);
  return found ? Number(found[1]) : undefined;
};

const notFound = (error: unknown) => statusOf(error) === 404;

type FieldName = "name" | "slug" | "port";

/** Why the server refused, said on the field it is about when it is about one. */
export function refusalOf(error: unknown, folder: string, branch: string) {
  const problem = answeredProblem(error);
  switch (problem) {
    case "application_name_taken":
      return { field: "name" as const, text: i18n.t("projects:newApplication.nameTaken") };
    case "application_slug_taken":
      return { field: "slug" as const, text: i18n.t("projects:newApplication.folderOwned") };
    case "applications_limit":
      return { text: i18n.t("projects:newApplication.full", { max: MAX_APPLICATIONS }) };
  }
  if (problem === "file_exists") {
    // A file out of the folder, such as one of the API piece: the folder is not what stops it.
    const said = answeredSaid(error);
    if (said !== undefined && !said.startsWith(`apps/${folder}/`)) {
      return { text: i18n.t("projects:newApplication.fileInTheWay", { file: said }) };
    }
    return {
      field: "slug" as const,
      text: i18n.t("projects:newApplication.folderDrafts", { folder, branch }),
    };
  }
  return { text: i18n.t("projects:newApplication.refused", { reason: repositoryRefusal(error) }) };
}

export function NewApplicationDialog({
  project,
  open,
  onOpenChange,
  write,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  write: WriteProject;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [typedFolder, setTypedFolder] = useState<string>();
  const [typedPort, setTypedPort] = useState<string>();
  const [chosenBranch, setChosenBranch] = useState<string>();
  const [kind, setKind] = useState(NESTJS.id);
  // The models an API is made from (ADR 0032): NestJS, then those the extensions bring.
  const kinds = [
    NESTJS,
    ...(useAppKinds().data?.kinds.filter(
      (each) => each.extension && each.family === "api" && each.newApplication,
    ) ?? []),
  ];
  const chosen = kinds.find((each) => each.id === kind) ?? NESTJS;
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ field?: FieldName; text: string }>();
  const [sending, setSending] = useState(false);

  const repository = useGetRepository(project.id, { query: { enabled: open } });
  const workspace = repository.data?.workspace ?? null;
  // A protected environment's branch is read only: no draft goes there.
  const locked = new Set(
    project.environments.flatMap((environment) =>
      environment.protected && environment.branch !== null ? [environment.branch] : [],
    ),
  );
  const branches = workspace?.branches.map((branch) => branch.name) ?? [];
  const branch =
    chosenBranch ??
    (workspace && !locked.has(workspace.defaultBranch)
      ? workspace.defaultBranch
      : branches.find((candidate) => !locked.has(candidate)));

  const derived = name.trim() === "" ? "" : slugOf(name, "app");
  const folder = typedFolder ?? derived;

  // What apps/ holds on the branch: its folders, and the port each one's .env.example gives.
  const tree = useQuery({
    ...getReadRepositoryTreeQueryOptions(project.id, { branch: branch ?? "", path: "apps" }),
    enabled: open && branch !== undefined,
    retry: false,
  });
  const folders =
    tree.data?.entries.filter((entry) => entry.type === "folder") ??
    (notFound(tree.error) ? [] : undefined);
  const examples = useQueries({
    queries: (folders ?? []).map((entry) => ({
      ...getReadRepositoryFileQueryOptions(project.id, {
        branch: branch ?? "",
        path: `${entry.path}/.env.example`,
      }),
      retry: false,
    })),
  });
  const taken = new Map<number, string>();
  folders?.forEach((entry, index) => {
    const content = examples[index]?.data?.content;
    const port = typeof content === "string" ? portOf(content) : undefined;
    if (port !== undefined && !taken.has(port)) {
      taken.set(
        port,
        project.applications.find((app) => app.slug === entry.name)?.name ?? entry.name,
      );
    }
  });
  const portsRead = folders !== undefined && examples.every((example) => !example.isPending);
  let nextPort = FIRST_PORT;
  while (taken.has(nextPort)) nextPort += 1;
  const port = typedPort ?? (portsRead ? String(nextPort) : "");
  const portOwner = taken.get(Number(port));

  const parsed = createApplicationSchema.safeParse({
    name,
    slug: folder,
    type: "api",
    kind: chosen.id,
    port: port === "" ? Number.NaN : Number(port),
    branch: branch ?? "",
  });
  const issues = new Map<string, string>();
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0]);
      if (!issues.has(field)) issues.set(field, issue.message);
    }
  }
  const ownedBy = project.applications.find((application) => application.slug === folder);
  const onBranch = folders?.some((entry) => entry.name === folder) ?? false;
  const folderTaken = ownedBy
    ? t("newApplication.folderOf", { name: ownedBy.name })
    : onBranch
      ? t("newApplication.folderOnBranch", { folder, branch })
      : undefined;
  const errorOf = (field: FieldName) =>
    (refused?.field === field ? refused.text : undefined) ??
    (tried ? issues.get(field) : undefined);
  const full = project.applications.length >= MAX_APPLICATIONS;
  const noBranch = repository.data !== undefined && branch === undefined;

  const reset = () => {
    setName("");
    setTypedFolder(undefined);
    setTypedPort(undefined);
    setChosenBranch(undefined);
    setKind(NESTJS.id);
    setTried(false);
    setRefused(undefined);
  };

  const submit = async () => {
    setTried(true);
    setRefused(undefined);
    if (!parsed.success || folderTaken !== undefined || full || branch === undefined) {
      return;
    }
    setSending(true);
    try {
      const created = await createApplication(project.id, parsed.data);
      write(project.id, (current) => ({
        ...current,
        applications: [...current.applications, created.application],
      }));
      void queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
      reset();
      onOpenChange(false);
      // Its files are in the changes of the branch: the editor shows them.
      await navigate(projectEditorLink(project.slug, { branch }));
    } catch (error) {
      setRefused(refusalOf(error, folder, branch));
    } finally {
      setSending(false);
    }
  };

  const nameError = errorOf("name");
  // Taken is said as it is typed; what is not a folder name, once « Créer » is pressed.
  const folderState = errorOf("slug") ?? folderTaken;
  const portError = errorOf("port");
  const general = refused?.field === undefined ? refused?.text : undefined;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      onClose={reset}
      icon={FolderPlus}
      title={t("applications.new")}
      actionsClassName="mt-2"
      sending={sending}
      onSubmit={() => void submit()}
      error={full ? t("newApplication.full", { max: MAX_APPLICATIONS }) : general}
      disabled={full || noBranch}
      submitLabel={t("newApplication.create")}
    >
      <Field data-invalid={nameError !== undefined || undefined}>
        <RequiredLabel htmlFor={`${id}-name`}>{t("common:fields.name")}</RequiredLabel>
        <Input
          id={`${id}-name`}
          value={name}
          required
          autoComplete="off"
          placeholder={t("newApplication.namePlaceholder")}
          aria-invalid={nameError !== undefined}
          aria-describedby={nameError === undefined ? undefined : `${id}-name-error`}
          onChange={(changed) => {
            setName(changed.target.value);
            if (refused?.field === "name") setRefused(undefined);
          }}
        />
        {nameError !== undefined && <FieldError id={`${id}-name-error`}>{nameError}</FieldError>}
      </Field>
      <Field data-invalid={folderState !== undefined || undefined}>
        <FieldLabel htmlFor={`${id}-folder`}>{t("newApplication.folder")}</FieldLabel>
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
            <span aria-hidden className="pl-2.5 font-mono text-sm text-muted-foreground">
              apps/
            </span>
            <Input
              id={`${id}-folder`}
              value={folder}
              autoComplete="off"
              spellCheck={false}
              className="border-0 !bg-transparent pl-0.5 font-mono focus-visible:ring-0"
              aria-invalid={folderState !== undefined}
              aria-describedby={folderState === undefined ? undefined : `${id}-folder-state`}
              onChange={(changed) => {
                setTypedFolder(changed.target.value);
                if (refused?.field === "slug") setRefused(undefined);
              }}
            />
          </div>
          {typedFolder !== undefined && typedFolder !== derived && derived !== "" && (
            <IconButton
              label={t("newApplication.folderBack", { folder: derived })}
              variant="ghost"
              onClick={() => setTypedFolder(undefined)}
            >
              <Undo2 aria-hidden />
            </IconButton>
          )}
        </div>
        {folderState !== undefined && (
          <FieldError id={`${id}-folder-state`}>{folderState}</FieldError>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-branch`}>{t("common:fields.branch")}</FieldLabel>
        <BranchSelect
          id={`${id}-branch`}
          value={branch ?? ""}
          names={branches}
          project={project}
          defaultBranch={workspace?.defaultBranch}
          disabled={branches.length === 0}
          isDisabled={(candidate) => locked.has(candidate)}
          aria-describedby={noBranch ? `${id}-branch-hint` : undefined}
          onValueChange={setChosenBranch}
        />
        {noBranch && (
          <FieldDescription id={`${id}-branch-hint`}>
            {t("newApplication.allProtected")}
          </FieldDescription>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-type`}>{t("common:fields.type")}</FieldLabel>
        <Combobox
          id={`${id}-type`}
          value={chosen.id}
          onValueChange={setKind}
          options={kinds.map((each) => ({
            value: each.id,
            label: t("newApplication.kind", { framework: each.label }),
            description: each.extension
              ? t("newApplication.extensionHint", { framework: each.label })
              : t("newApplication.apiHint"),
            icon: <Server />,
          }))}
        />
      </Field>
      <Field data-invalid={portError !== undefined || undefined}>
        <FieldLabel htmlFor={`${id}-port`}>{t("newApplication.port")}</FieldLabel>
        <Input
          id={`${id}-port`}
          value={port}
          inputMode="numeric"
          autoComplete="off"
          className="font-mono"
          aria-invalid={portError !== undefined}
          aria-describedby={portOwner === undefined ? undefined : `${id}-port-taken`}
          onChange={(changed) => setTypedPort(changed.target.value)}
        />
        {/* Said, not refused: two applications may be run one at a time. */}
        {portOwner !== undefined && (
          <p id={`${id}-port-taken`} role="status" className="text-sm text-status-waiting">
            {t("newApplication.portTaken", { name: portOwner })}
          </p>
        )}
        {portError !== undefined && <FieldError>{portError}</FieldError>}
      </Field>
    </FormDialog>
  );
}
