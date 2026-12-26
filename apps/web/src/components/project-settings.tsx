import { MAX_PROJECT_TAGS, PROJECT_DESCRIPTION_MAX, renameProjectSchema } from "@repo/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  deleteProject,
  renameProject,
  useGetRepository,
  useListProjects,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { AppearanceFields } from "#src/components/appearance-fields";
import { ConfirmDeletion } from "#src/components/confirm-deletion";
import { ProjectServices } from "#src/components/extensions/services/project-services";
import { FormError } from "#src/components/form";
import { ProjectBannerField, ProjectIconImageField } from "#src/components/project-image-field";
import {
  refusalOf,
  useWriteProject,
  type WriteProject as Write,
} from "#src/components/project-writes";
import { RepositorySection } from "#src/components/repository-settings";
import { useTakenName } from "#src/components/taken-name";
import { ToolCodeSection } from "#src/components/tool-code";
import { Button } from "#src/components/ui/button";
import { Combobox } from "#src/components/ui/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { TagField } from "#src/components/ui/tag-field";
import { Textarea } from "#src/components/ui/textarea";
import { UnrecognisedFolders } from "#src/components/unrecognised-folders";
import { WritersOnly } from "#src/components/writers-only";
import { type ProjectSettingsTab } from "#src/lib/address/tabs";
import { statusOf } from "#src/lib/api-error";
import { useApplicationsRead } from "#src/lib/applications-read";
import { fieldErrors } from "#src/lib/data/field-errors";
import { homeLink } from "#src/lib/links";
import { projectImageUrl } from "#src/lib/project-images";
import { useCanWrite, useIsAdmin } from "#src/lib/rights";

/**
 * The settings of a project, in tabs: « Général » (the project, its deletion),
 * « Dépôt », « Services » and « Mise à jour ». The tabs of the mockup with nothing behind them yet (Variables, IA,
 * Journal) are left out.
 */
export function ProjectSettings({
  project,
  tab,
  onTab,
}: {
  project: Project;
  tab: ProjectSettingsTab;
  onTab: (tab: ProjectSettingsTab) => void;
}) {
  const { t } = useTranslation("projects");
  const id = useId();
  const write = useWriteProject();
  const navigate = useNavigate();
  const read = useApplicationsRead(project.id);
  const isAdmin = useIsAdmin();
  const keys = project.environments.flatMap((environment) =>
    environment.deployments.filter((deployment) => deployment.keySetAt !== null),
  );
  const repository = useGetRepository(project.id).data;
  // Until the repository is read, what it would lose is said all the same.
  const hasRepository = repository === undefined || repository.createdAt !== null;
  const onlyHere = repository !== undefined && hasRepository && repository.remote === null;
  const dev = project.environments.find((environment) => environment.deployedByTool);
  const general = (
    <>
      <NameSection project={project} write={write} />

      <UnrecognisedFolders project={project} read={read.data} />

      {isAdmin && (
        <section
          aria-labelledby={`${id}-danger`}
          className="flex flex-col gap-3 rounded-xl border border-destructive/40 p-4"
        >
          <h2 id={`${id}-danger`} className="text-base font-semibold">
            {t("settings.danger")}
          </h2>
          <p className="text-sm">
            {t(hasRepository ? "settings.deleteHint" : "settings.deleteHintNoRepository", {
              name: project.name,
            })}
          </p>
          <div>
            <ConfirmDeletion
              kind="project"
              name={project.name}
              label={t("settings.delete")}
              deletes={
                hasRepository
                  ? [
                      repository?.remote
                        ? t("settings.deletes.copy", { url: repository.remote.url })
                        : onlyHere
                          ? t("settings.deletes.onlyRepository")
                          : t("settings.deletes.repository"),
                      t("settings.deletes.drafts"),
                      ...(dev ? [t("settings.deletes.dev", { name: dev.name })] : []),
                    ]
                  : []
              }
              forgets={[
                ...(project.environments.length > 0
                  ? [
                      t("settings.forgets.environments", {
                        count: project.environments.length,
                        names: project.environments
                          .map((environment) => environment.name)
                          .join(", "),
                      }),
                    ]
                  : []),
                ...(keys.length > 0 ? [t("settings.forgets.keys", { count: keys.length })] : []),
                ...(project.applications.length > 0
                  ? [
                      t("settings.forgets.applications", {
                        count: project.applications.length,
                        names: project.applications
                          .map((application) => application.name)
                          .join(", "),
                      }),
                    ]
                  : []),
                t("settings.forgets.read"),
              ]}
              keeps={
                <>
                  {t(hasRepository && dev ? "settings.keepsOthers" : "settings.keeps")}
                  {onlyHere && <> {t("settings.downloadFirst")}</>}
                </>
              }
              again={keys.length > 0 ? t("settings.again") : undefined}
              onDelete={async () => {
                // Already gone (another tab): deleted all the same.
                await deleteProject(project.id).catch((error: unknown) => {
                  if (statusOf(error) !== 404) {
                    throw error;
                  }
                });
                write(project.id, () => undefined);
                await navigate(homeLink());
              }}
            />
          </div>
        </section>
      )}
    </>
  );
  const tabs: PageTab<ProjectSettingsTab>[] = [
    { value: "general", label: t("settings.tabs.general"), content: general },
    {
      value: "repository",
      label: t("settings.tabs.repository"),
      content: <RepositorySection project={project} />,
    },
    {
      value: "services",
      label: t("settings.tabs.services"),
      content: <ProjectServices project={project} />,
    },
    // The code the tool wrote in the project, brought up to date: a tab of its own (RG-4).
    {
      value: "update",
      label: t("settings.tabs.update"),
      content: <ToolCodeSection project={project} />,
    },
  ];
  return <PageTabs label={t("settings.tabs.label")} value={tab} onChange={onTab} tabs={tabs} />;
}

/** The tags of the projects other than `own`, each once whatever its case, by name. */
function otherTagsOf(projects: Project[], own: string) {
  const seen = new Map<string, string>();
  for (const project of projects) {
    if (project.id === own) continue;
    for (const tag of project.tags) {
      if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
    }
  }
  return [...seen.values()].toSorted((a, b) => a.localeCompare(b));
}

/** The value of the list of groups that stands for a group to name. */
const NEW_GROUP = "\u0000new";

/** The groups the projects are filed in on the home page, by name. */
function projectGroupsOf(projects: Project[]) {
  return [...new Set(projects.flatMap((project) => project.group ?? []))].toSorted((a, b) =>
    a.localeCompare(b),
  );
}

/**
 * The general settings of a project: its name, its icon and its colour; what its card on the home
 * page says of it, a description, tags, and the group it is filed in.
 */
function NameSection({ project, write }: { project: Project; write: Write }) {
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  const projects = useListProjects();
  const canWrite = useCanWrite();
  const [name, setName] = useState(project.name);
  const [look, setLook] = useState({ icon: project.icon, color: project.color });
  const [description, setDescription] = useState(project.description);
  const [tags, setTags] = useState<string[]>(project.tags);
  const [group, setGroup] = useState(project.group ?? "");
  // The list holds the groups there are; « New group » opens a field to name another.
  const [naming, setNaming] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const taken = useTakenName(name, project);
  const nameError = taken.message ?? errors.name;
  const suggestions = otherTagsOf(projects.data?.projects ?? [], project.id);
  // The group of this project stays in the list when no other project holds it.
  const groups = projectGroupsOf([...(projects.data?.projects ?? []), project]);
  const changed =
    name !== project.name ||
    look.icon !== project.icon ||
    look.color !== project.color ||
    description.trim() !== project.description ||
    tags.join("\u0000") !== project.tags.join("\u0000") ||
    (groupOf(group)?.trim() ?? null) !== project.group;
  const typed =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setSaved(false);
    };
  return (
    <form
      noValidate
      aria-label={t("common:words.project")}
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        setSaved(false);
        const parsed = renameProjectSchema.safeParse({
          name,
          ...look,
          description,
          tags,
          group: groupOf(group),
        });
        if (!parsed.success) {
          const refused = fieldErrors(parsed.error.issues, ([first]) => String(first));
          setErrors(refused);
          if (refused.name !== undefined) {
            field.current?.focus();
          }
          return;
        }
        setErrors({});
        setSending(true);
        try {
          const renamed = await renameProject(project.id, parsed.data);
          write(project.id, (current) => ({
            ...current,
            name: renamed.name,
            icon: renamed.icon,
            color: renamed.color,
            description: renamed.description,
            tags: renamed.tags,
            group: renamed.group,
          }));
          // What was saved, as it was saved: trimmed.
          setDescription(renamed.description);
          setTags(renamed.tags);
          setGroup(renamed.group ?? "");
          setNaming(false);
          setSaved(true);
        } catch (failed) {
          if (taken.refused(failed)) {
            field.current?.focus();
          } else {
            setFailure(refusalOf(failed as Error & { status?: number }));
          }
        } finally {
          setSending(false);
        }
      }}
    >
      {/* A reader reads the fields, which take nothing (`docs/dev/interface.md`). */}
      <fieldset disabled={!canWrite} className="contents">
        <section
          aria-labelledby={`${id}-title`}
          className="flex flex-col gap-4 rounded-xl border bg-card p-4"
        >
          <h2 id={`${id}-title`} className="text-base font-semibold">
            {t("settings.sections.identity")}
          </h2>
          <div className="flex flex-col gap-3">
            <Field data-invalid={nameError !== undefined}>
              <FieldLabel htmlFor={`${id}-name`}>{t("common:fields.name")}</FieldLabel>
              <Input
                ref={field}
                id={`${id}-name`}
                value={name}
                autoComplete="off"
                aria-invalid={nameError !== undefined}
                onChange={(event) => typed(setName)(event.target.value)}
              />
              {nameError !== undefined && <FieldError errors={[{ message: nameError }]} />}
            </Field>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-sm font-medium">{t("settings.slug")}</span>
              <code className="font-mono text-sm break-all">{project.slug}</code>
            </div>
          </div>
        </section>

        <section
          aria-labelledby={`${id}-look`}
          className="flex flex-col gap-4 rounded-xl border bg-card p-4"
        >
          <h2 id={`${id}-look`} className="text-base font-semibold">
            {t("settings.sections.appearance")}
          </h2>
          <WritersOnly>
            <ProjectBannerField project={project} />
          </WritersOnly>
          <AppearanceFields
            of="project"
            name={name}
            image={projectImageUrl(project, "icon")}
            icon={look.icon}
            color={look.color}
            onChange={(value) => {
              setLook(value);
              setSaved(false);
            }}
          />
          <WritersOnly>
            <ProjectIconImageField project={project} />
          </WritersOnly>
        </section>

        <section
          aria-labelledby={`${id}-about`}
          className="flex flex-col gap-4 rounded-xl border bg-card p-4"
        >
          <h2 id={`${id}-about`} className="text-base font-semibold">
            {t("settings.sections.about")}
          </h2>
          <Field data-invalid={errors.description !== undefined}>
            <FieldLabel htmlFor={`${id}-description`}>{t("common:fields.description")}</FieldLabel>
            <Textarea
              id={`${id}-description`}
              value={description}
              rows={2}
              maxLength={PROJECT_DESCRIPTION_MAX}
              placeholder={canWrite ? t("settings.descriptionPlaceholder") : undefined}
              aria-invalid={errors.description !== undefined}
              aria-describedby={canWrite ? `${id}-description-help` : undefined}
              onChange={(event) => typed(setDescription)(event.target.value)}
            />
            <WritersOnly>
              <FieldDescription id={`${id}-description-help`}>
                {t("settings.descriptionHint")}
              </FieldDescription>
            </WritersOnly>
            {errors.description !== undefined && (
              <FieldError errors={[{ message: errors.description }]} />
            )}
          </Field>
          <div className="grid gap-4 @lg/page:grid-cols-2">
            <Field data-invalid={errors.tags !== undefined}>
              <FieldLabel htmlFor={`${id}-tags`}>{t("settings.tags")}</FieldLabel>
              <TagField
                id={`${id}-tags`}
                value={tags}
                known={suggestions}
                max={MAX_PROJECT_TAGS}
                invalid={errors.tags !== undefined}
                placeholder={canWrite ? t("settings.tagsPlaceholder") : undefined}
                disabled={!canWrite}
                describedBy={canWrite ? `${id}-tags-help` : undefined}
                words={{
                  remove: (tag) => t("settings.removeTag", { tag }),
                  propositions: t("settings.tagSuggestions"),
                }}
                onChange={typed(setTags)}
              />
              <WritersOnly>
                <FieldDescription id={`${id}-tags-help`}>
                  {t("settings.tagsHint", { max: MAX_PROJECT_TAGS })}
                </FieldDescription>
              </WritersOnly>
              {errors.tags !== undefined && <FieldError errors={[{ message: errors.tags }]} />}
            </Field>
            <Field data-invalid={errors.group !== undefined}>
              <FieldLabel htmlFor={`${id}-group`}>{t("common:fields.group")}</FieldLabel>
              <Combobox
                id={`${id}-group`}
                value={naming ? NEW_GROUP : group}
                disabled={!canWrite}
                aria-invalid={errors.group !== undefined}
                aria-describedby={canWrite ? `${id}-group-help` : undefined}
                options={[
                  { value: "", label: t("settings.noGroup") },
                  ...groups.map((name) => ({ value: name })),
                  { value: NEW_GROUP, label: t("settings.newGroup") },
                ]}
                onValueChange={(next) => {
                  setSaved(false);
                  setNaming(next === NEW_GROUP);
                  setGroup(next === NEW_GROUP ? "" : next);
                }}
              />
              {naming && (
                <Input
                  aria-label={t("settings.newGroupName")}
                  value={group}
                  autoComplete="off"
                  // The field was opened to be typed in.
                  // oxlint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                  aria-invalid={errors.group !== undefined}
                  aria-describedby={canWrite ? `${id}-group-help` : undefined}
                  onChange={(event) => typed(setGroup)(event.target.value)}
                />
              )}
              <WritersOnly>
                <FieldDescription id={`${id}-group-help`}>
                  {t("settings.groupHint")}
                </FieldDescription>
              </WritersOnly>
              {errors.group !== undefined && <FieldError errors={[{ message: errors.group }]} />}
            </Field>
          </div>
        </section>
      </fieldset>
      <WritersOnly>
        <FormError message={failure} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p role="status" className="text-sm text-muted-foreground">
            {saved ? t("common:saved") : ""}
          </p>
          <Button
            type="submit"
            variant="outline"
            disabled={sending || !changed || taken.message !== undefined}
          >
            {t("common:actions.save")}
          </Button>
        </div>
      </WritersOnly>
    </form>
  );
}

/** What a field of a group says: a name, or none when it is left empty. */
const groupOf = (value: string) => (value.trim() === "" ? null : value);
