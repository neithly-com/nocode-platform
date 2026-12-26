import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  addProjectExtension,
  previewProjectExtension,
  setProjectServices,
  useListProjectExtensions,
  useListProjectServices,
} from "#src/api/generated/api";
import type {
  AddedExtension,
  ExtensionItem,
  Project,
  ProjectExtensionsExtensionsItem,
} from "#src/api/generated/api.schemas";
import { DependencySet } from "#src/components/extensions/dependency-set";
import { useServerMessages } from "#src/components/extensions/server-messages";
import { ServiceRows } from "#src/components/extensions/services/service-rows";
import {
  type AskedService,
  isAllowed,
  NO_CHOICE,
  servicesSent,
  withSwitch,
} from "#src/components/extensions/services/services-step";
import {
  useExtensionsWritten,
  WrittenDrafts,
} from "#src/components/extensions/services/written-drafts";
import {
  DraftBranchField,
  NoDraftBranch,
  useDraftBranch,
} from "#src/components/extensions/settings/draft-branch";
import {
  type Applications,
  ApplicationsField,
  defaultsOf,
  Group,
  SettingsFields,
} from "#src/components/extensions/settings/plan-fields";
import {
  canWritePlan,
  PlanConflicts,
  PlanProblems,
  PlanWarnings,
} from "#src/components/extensions/settings/plan-notices";
import { FormError } from "#src/components/form";
import { LoadError } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { useApplicationsRead } from "#src/lib/applications-read";
import { useCanWrite } from "#src/lib/rights";

/**
 * What the person chose of an extension on a branch, to change after the add: its applications, its
 * settings and the services it may use (ADR 0104), written as drafts.
 */
export function ExtensionSettings({
  extension,
  project,
}: {
  extension: ExtensionItem;
  project: Project;
}) {
  const { t } = useTranslation("extensions");
  const { repository, names, branch, field } = useDraftBranch(project);
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState<AddedExtension>();
  const onWritten = useExtensionsWritten(project);
  const read = useApplicationsRead(project.id);
  const asked = { query: { enabled: branch !== undefined } };
  const there = useListProjectExtensions(project.id, { branch: branch ?? "" }, asked);
  const services = useListProjectServices(project.id, { branch: branch ?? "" }, asked);
  if (branch === undefined) return <NoDraftBranch repository={repository} names={names} />;

  const queries = [read, there, services];
  const installed = there.data?.extensions.find((each) => each.slug === extension.id);
  const asks = (services.data?.services ?? []).flatMap(({ service, who, options, askedBy }) =>
    askedBy
      .filter((by) => by.key === extension.id)
      .map(({ key, name, allowed, unanswered }) => ({
        extension: key,
        extensionName: name,
        service,
        who,
        options,
        allowed,
        unanswered,
      })),
  );
  const isRead = queries.every((query) => query.data !== undefined);
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <DraftBranchField
        branch={branch}
        field={{
          ...field,
          onValueChange: (next) => {
            field.onValueChange(next);
            setWritten(undefined);
          },
        }}
        disabled={busy}
      />
      {isRead ? (
        installed === undefined ? (
          <p className="text-sm">{t("settingsTab.absent", { name: extension.name, branch })}</p>
        ) : (
          <Fields
            // What the branch says is where the form starts from, again once it is written.
            key={JSON.stringify([branch, installed, asks])}
            extension={extension}
            project={project}
            branch={branch}
            installed={installed}
            asks={asks}
            read={read.data!}
            busy={busy}
            onBusy={setBusy}
            onWritten={async (result) => {
              setWritten(result);
              await onWritten(result);
            }}
          />
        )
      ) : queries.some((query) => query.isError) ? (
        <LoadError onRetry={() => queries.forEach((query) => void query.refetch())}>
          {t("settingsTab.unread")}
        </LoadError>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {t("settingsTab.reading")}
        </p>
      )}
      <WrittenDrafts project={project} written={written} />
    </div>
  );
}

function Fields({
  extension,
  project,
  branch,
  installed,
  asks,
  read,
  busy,
  onBusy,
  onWritten,
}: {
  extension: ExtensionItem;
  project: Project;
  branch: string;
  installed: ProjectExtensionsExtensionsItem;
  asks: AskedService[];
  read: Applications;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onWritten: (result: AddedExtension) => Promise<void>;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const canWrite = useCanWrite();
  const { refusal } = useServerMessages();
  const start = {
    apps: installed.apps,
    settings: { ...defaultsOf(extension), ...installed.settings },
  };
  const [apps, setApps] = useState(start.apps);
  const [settings, setSettings] = useState(start.settings);
  const [choice, setChoice] = useState(NO_CHOICE);
  /** The person tried to take it out of an application: said why it stays. */
  const [stays, setStays] = useState(false);
  const [failure, setFailure] = useState<string>();
  // Its files are those of the version this tool has: changing them would update it unasked.
  const older = installed.version !== extension.version;
  const planChanged =
    apps.length !== start.apps.length ||
    Object.entries(settings).some(([name, value]) => start.settings[name] !== value);
  const servicesChanged = asks.some((asked) => isAllowed(asked, choice) !== asked.allowed);
  const disabled = busy || !canWrite;
  // Its files are written again: what that would do is said before, as the dialog of the add does.
  const [use, setUse] = useState<Record<string, string>>({});
  const [allowDeclared, setAllowDeclared] = useState(false);
  const [stay, setStay] = useState(false);
  const chosen = servicesSent(asks, choice);
  const install = {
    branch,
    apps,
    settings,
    ...(Object.keys(use).length > 0 ? { use } : {}),
    ...(allowDeclared ? { allowDeclared } : {}),
    ...chosen,
  };
  const preview = useQuery({
    queryKey: ["extension-preview", project.id, extension.id, install],
    queryFn: () => previewProjectExtension(project.id, extension.id, install),
    enabled: planChanged && canWrite,
    retry: false,
    staleTime: 30_000,
  });
  const plan = planChanged ? preview.data : undefined;
  const ready = planChanged
    ? plan !== undefined && canWritePlan(plan, stay) && !preview.isFetching
    : servicesChanged;

  const apply = async () => {
    onBusy(true);
    setFailure(undefined);
    try {
      await onWritten(
        planChanged
          ? await addProjectExtension(project.id, extension.id, install)
          : await setProjectServices(project.id, { branch, ...chosen }),
      );
    } catch (error) {
      const reason = refusal(error, extension.name) ?? repositoryRefusal(error as Error);
      setFailure(t("settingsTab.failed", { reason }));
    } finally {
      onBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
    >
      {older && (
        <p className="text-sm">
          {t("settingsTab.installedVersion", {
            installed: installed.version,
            version: extension.version,
          })}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <ApplicationsField
          extension={extension}
          read={read}
          value={apps}
          disabled={disabled || older}
          onChange={(next) => {
            // An install only adds applications: those that have it stay.
            const removed = start.apps.filter((app) => !next.includes(app));
            setStays(removed.length > 0);
            setApps([...start.apps, ...next.filter((app) => !start.apps.includes(app))]);
          }}
        />
        {stays && (
          <p role="status" className="text-xs text-muted-foreground">
            {t("settingsTab.kept")}
          </p>
        )}
      </div>
      {extension.planSettings.length > 0 && (
        <Group title={t("add.settings")}>
          <SettingsFields
            framed
            extension={extension}
            value={settings}
            onChange={setSettings}
            disabled={disabled || older}
          />
        </Group>
      )}
      {asks.length > 0 && (
        <Group title={t("settingsTab.services")}>
          <ServiceRows
            rows={asks.map((asked) => ({
              ...asked,
              on: isAllowed(asked, choice),
              nobody: t("services.page.nobody"),
            }))}
            onAllow={(row, on) => setChoice(withSwitch(choice, row, on))}
            disabled={disabled}
          />
        </Group>
      )}
      {planChanged && plan === undefined && canWrite && (
        <p role={preview.isError ? "alert" : "status"} className="text-sm text-muted-foreground">
          {preview.isError
            ? t("add.previewFailed", {
                reason:
                  refusal(preview.error, extension.name) ??
                  repositoryRefusal(preview.error as Error),
              })
            : t("add.previewing")}
        </p>
      )}
      {plan !== undefined && (
        <div className="flex flex-col gap-2 text-sm">
          {/* Beside a reason to stop, it would speak of an update refused. */}
          {(plan.problems.length === 0 || plan.declaredConflicts.length > 0) && (
            <DependencySet
              preview={plan}
              use={use}
              onUse={setUse}
              allowDeclared={allowDeclared}
              onAllowDeclared={setAllowDeclared}
              stay={stay}
              onStay={setStay}
            />
          )}
          <PlanProblems preview={plan} extensionName={extension.name} />
          <PlanConflicts preview={plan} />
          <PlanWarnings preview={plan} extensionName={extension.name} />
        </div>
      )}
      {failure !== undefined && <FormError message={failure} />}
      {canWrite && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={busy || !(planChanged || servicesChanged)}
            onClick={() => {
              setApps(start.apps);
              setSettings(start.settings);
              setChoice(NO_CHOICE);
              setStays(false);
              setUse({});
              setAllowDeclared(false);
              setStay(false);
              setFailure(undefined);
            }}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button type="submit" disabled={busy || !ready}>
            {t(busy ? "settingsTab.applying" : "settingsTab.apply")}
          </Button>
        </div>
      )}
    </form>
  );
}
