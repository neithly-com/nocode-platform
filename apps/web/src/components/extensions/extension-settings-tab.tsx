import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { GitBranch } from "lucide-react";
import { useDeferredValue, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  addProjectExtension,
  previewProjectExtension,
  useGetRepository,
  useListProjectExtensions,
} from "#src/api/generated/api";
import type { AddedExtension, ExtensionItem, Project } from "#src/api/generated/api.schemas";
import { BranchSelect } from "#src/components/branch-select";
import { targetsText } from "#src/components/extensions/extension-names";
import {
  defaultSettings,
  type Settings,
  SettingsFields,
} from "#src/components/extensions/extension-settings";
import { useServerMessages } from "#src/components/extensions/server-messages";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { BusyBar } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { Field, FieldLabel } from "#src/components/ui/field";
import { MultiCombobox } from "#src/components/ui/multi-combobox";
import { WritersOnly } from "#src/components/writers-only";
import { useApplicationsRead } from "#src/lib/applications-read";
import { startBranchOf } from "#src/lib/editor/editor-branch";
import { projectEditorLink } from "#src/lib/links";

/**
 * The tab « Réglages » of an installed extension (mockups R1 to R3): the applications and settings
 * it has on a branch, read from that branch, changed and applied as drafts like any other change of
 * an extension. A protected branch is read here and never written: its settings change on another
 * branch (the API refuses them there too).
 */
export function ExtensionSettingsTab({
  extension,
  project,
}: {
  extension: ExtensionItem;
  project: Project;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const id = useId();
  const repository = useGetRepository(project.id);
  const workspace = repository.data?.workspace ?? null;
  const [chosen, setChosen] = useState<string>();
  const names = workspace?.branches.map((known) => known.name) ?? [];
  const start = workspace === null ? undefined : startBranchOf(project, workspace);
  const branch = chosen !== undefined && names.includes(chosen) ? chosen : (start ?? names[0]);
  const protectedBranch = project.environments.some(
    (environment) => environment.protected && environment.branch === branch,
  );
  const there = useListProjectExtensions(
    project.id,
    { branch: branch ?? "" },
    { query: { enabled: branch !== undefined, retry: false } },
  );

  if (repository.data === undefined || branch === undefined || workspace === null) {
    return (
      <p className="text-sm text-muted-foreground">
        {repository.isError || (repository.data !== undefined && workspace === null)
          ? t("add.noRepository")
          : t("add.reading")}
      </p>
    );
  }
  const installed = there.data?.extensions.find((each) => each.slug === extension.id);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {installed !== undefined && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="rounded-full border border-status-completed/60 px-2 text-xs leading-5 text-status-completed">
            {t("settingsTab.installedOn", { branch })}
          </span>
          {t("settingsTab.read", { version: installed.version })}
        </p>
      )}
      <Field>
        <FieldLabel htmlFor={`${id}-branch`}>{t("add.branch")}</FieldLabel>
        <BranchSelect
          id={`${id}-branch`}
          value={branch}
          names={names}
          project={project}
          defaultBranch={workspace.defaultBranch}
          badge={
            protectedBranch ? (
              <span className="rounded-full border border-status-completed/60 px-2 font-sans text-xs leading-5 text-status-completed">
                {t("settingsTab.protectedTag")}
              </span>
            ) : undefined
          }
          onValueChange={setChosen}
        />
      </Field>
      {there.data === undefined && !there.isError ? (
        <p className="text-sm text-muted-foreground">{t("add.reading")}</p>
      ) : installed === undefined ? (
        <p className="text-sm text-muted-foreground">
          {t("settingsTab.notThere", { name: extension.name, branch })}
        </p>
      ) : (
        // What is on the branch starts the form again with each branch chosen.
        <BranchSettings
          key={branch}
          extension={extension}
          project={project}
          branch={branch}
          protectedBranch={protectedBranch}
          installedApps={installed.apps}
          installedSettings={{ ...defaultSettings(extension), ...installed.settings }}
        />
      )}
    </div>
  );
}

function BranchSettings({
  extension,
  project,
  branch,
  protectedBranch,
  installedApps,
  installedSettings,
}: {
  extension: ExtensionItem;
  project: Project;
  branch: string;
  protectedBranch: boolean;
  installedApps: string[];
  installedSettings: Settings;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const read = useApplicationsRead(project.id);
  const { refusal } = useServerMessages();
  const [apps, setApps] = useState(installedApps);
  const [settings, setSettings] = useState(installedSettings);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [applied, setApplied] = useState<AddedExtension>();
  const changed = Object.keys(settings).filter(
    (name) => settings[name] !== installedSettings[name],
  );
  const appsChanged =
    apps.length !== installedApps.length || apps.some((app) => !installedApps.includes(app));
  const dirty = changed.length > 0 || appsChanged;
  // The files it would write are read again as a setting changes, before anything is written.
  const asked = useDeferredValue({ branch, apps, settings });
  const preview = useQuery({
    queryKey: ["extension-preview", project.id, extension.id, asked],
    queryFn: () => previewProjectExtension(project.id, extension.id, asked),
    enabled: dirty && !protectedBranch && apps.length > 0,
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const reset = () => {
    setApps(installedApps);
    setSettings(installedSettings);
    setFailure(undefined);
  };
  if (read.data === undefined) {
    return <p className="text-sm text-muted-foreground">{t("add.reading")}</p>;
  }
  const kinds = read.data.kinds;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty || protectedBranch || busy) return;
        void (async () => {
          setBusy(true);
          setFailure(undefined);
          try {
            setApplied(
              await addProjectExtension(project.id, extension.id, { branch, apps, settings }),
            );
          } catch (error) {
            const reason = refusal(error, extension.name) ?? repositoryRefusal(error as Error);
            setFailure(t("add.failed", { reason }));
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <Field>
        <FieldLabel>{t("add.apps", { targets: targetsText(extension.targets) })}</FieldLabel>
        <MultiCombobox
          aria-label={t("add.apps", { targets: targetsText(extension.targets) })}
          placeholder={t("add.pickApps")}
          disabled={busy || protectedBranch}
          options={read.data.applications.map((application) => {
            const kind = kinds[application.id];
            const fits = kind !== undefined && extension.targets.includes(kind);
            return {
              value: application.slug,
              label: application.name,
              description: `apps/${application.slug}`,
              disabled: !fits,
              ...(fits ? {} : { hint: t("add.otherKind", { kind: kind ?? "?" }) }),
            };
          })}
          value={apps}
          onValueChange={(next) => {
            setApps(next);
            setApplied(undefined);
          }}
        />
      </Field>
      {protectedBranch && (
        <p className="rounded-lg border px-3 py-2.5 text-sm text-muted-foreground">
          {t("settingsTab.protected", { branch })}
        </p>
      )}
      <section aria-label={t("add.steps.settings")} className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t("add.steps.settings")}
        </h3>
        <SettingsFields
          framed
          extension={extension}
          settings={settings}
          disabled={busy || protectedBranch}
          onChange={(name, next) => {
            setSettings((now) => ({ ...now, [name]: next }));
            // A new change is a new thing to apply: the last result no longer holds.
            setApplied(undefined);
          }}
        />
      </section>
      {dirty && !protectedBranch && applied === undefined && (
        <p
          role="status"
          className="rounded-lg border border-status-waiting/60 px-3 py-2.5 text-sm text-muted-foreground"
        >
          {preview.data === undefined
            ? t("settingsTab.changed", { count: changed.length + (appsChanged ? 1 : 0) })
            : t("settingsTab.pending", {
                count: changed.length + (appsChanged ? 1 : 0),
                files: preview.data.files.length,
                branch,
              })}
        </p>
      )}
      {applied !== undefined && (
        <p role="status" className="flex flex-wrap items-center gap-3 text-sm">
          {t("settingsTab.done", { branch: applied.branch })}
          <Button
            size="sm"
            variant="ghost"
            render={<Link {...projectEditorLink(project.slug, { branch: applied.branch })} />}
          >
            <GitBranch aria-hidden />
            {t("add.openBranch")}
          </Button>
        </p>
      )}
      {failure !== undefined && <FormError message={failure} />}
      {busy && <BusyBar />}
      <WritersOnly>
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy || !dirty} onClick={reset}>
            {t("common:actions.cancel")}
          </Button>
          <Button type="submit" disabled={busy || protectedBranch || !dirty || apps.length === 0}>
            {t("settingsTab.apply")}
          </Button>
        </div>
      </WritersOnly>
    </form>
  );
}
