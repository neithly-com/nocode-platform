import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpCircle, Check, FolderOpen, Trash2, type LucideIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListAppKindsQueryKey,
  getListExtensionsQueryKey,
  installExtension,
  removeExtension,
  useReadExtensionSources,
} from "#src/api/generated/api";
import type { ExtensionItem } from "#src/api/generated/api.schemas";
import {
  ConfirmActions,
  ConfirmHeading,
  Consequence,
  Consequences,
} from "#src/components/confirmation";
import { projectsOf } from "#src/components/extensions/extension-look";
import { extensionRefusal } from "#src/components/extensions/extension-refusal";
import { errorMessage, FormError } from "#src/components/form";
import { Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { RemoveButton } from "#src/components/ui/icon-button";
import { textLink } from "#src/components/ui/text-link";
import { statusOf } from "#src/lib/api-error";
import { projectLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

/** What changes once an extension is installed, updated or removed: the list, and the kinds. */
export function useExtensionsChanged() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: getListExtensionsQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getListAppKindsQueryKey() }),
    ]);
}

/** A part of a page, under a small heading with its icon. */
export function Part({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3
        id={id}
        className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <Icon aria-hidden className="size-3.5" />
        {title}
      </h3>
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </>
  );
}

/** The applications that use it, under their project, each project a link to it. */
export function Uses({ extension }: { extension: ExtensionItem }) {
  const { t } = useTranslation("extensions");
  if (extension.uses.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("panel.noUses")}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {projectsOf(extension).map((project) => (
        <li key={project.projectId} className="flex flex-col gap-1 rounded-lg border p-2.5">
          <Link
            {...projectLink(project.projectSlug)}
            aria-label={t("panel.openProject", { name: project.projectName })}
            className={cn(textLink, "flex items-center gap-1.5 text-sm font-medium")}
          >
            <FolderOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{project.projectName}</span>
          </Link>
          <ul className="flex flex-col gap-0.5 pl-5.5">
            {extension.uses
              .filter((use) => use.projectId === project.projectId)
              .map((use) => (
                <li key={use.applicationId} className="flex items-baseline gap-2 text-sm">
                  <span className="truncate">{use.applicationName}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    apps/{use.folder}
                  </span>
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * A newer version of the same folder of its repository (its latest tag, else its default branch),
 * read as the panel opens, and the button that installs it in place of this one.
 */
export function Update({
  extension,
  source,
}: {
  extension: ExtensionItem;
  source: ExtensionItem["source"];
}) {
  const { t } = useTranslation("extensions");
  const changed = useExtensionsChanged();
  const latest = useReadExtensionSources(
    { repository: source.repository },
    { query: { retry: false, staleTime: 60_000 } },
  );
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ done: boolean; text: string }>();

  if (latest.isPending) {
    return <p className="text-xs text-muted-foreground">{t("panel.checking")}</p>;
  }
  if (latest.data === undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("panel.checkFailed", { reason: extensionRefusal(latest.error) })}
      </p>
    );
  }
  const found = latest.data.extensions.find(
    (candidate) => candidate.folder === source.folder && candidate.id === extension.id,
  );
  // The latest version, or, when this tool is too old for it, the latest one it accepts.
  const offered =
    found?.version != null && found.problem === null
      ? { ref: latest.data.ref, version: found.version }
      : found?.problem === "tool_too_old"
        ? (found.compatible ?? undefined)
        : undefined;
  const newer =
    offered !== undefined && offered.version !== extension.version ? offered : undefined;

  const update = async () => {
    setBusy(true);
    setSaid(undefined);
    try {
      const installed = await installExtension({
        repository: source.repository,
        folder: source.folder,
        ref: newer!.ref,
      });
      await changed();
      // The answer is the extension as the instance reads it now: if that is not the version
      // asked for, nothing changed, and saying it is done would have the update offered again.
      if (installed.version !== newer!.version) {
        setSaid({
          done: false,
          text: t("panel.notApplied", { asked: newer!.version, read: installed.version }),
        });
        return;
      }
      setSaid({ done: true, text: t("panel.updated", { version: installed.version }) });
    } catch (error) {
      setSaid({ done: false, text: extensionRefusal(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {newer === undefined ? (
        <p className="text-status-success flex items-center gap-1.5 text-xs">
          <Check aria-hidden className="size-3.5" />
          {t("panel.upToDate")}
        </p>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
          <Button size="sm" className="self-start" disabled={busy} onClick={() => void update()}>
            {busy ? <Spinner /> : <ArrowUpCircle aria-hidden />}
            {busy ? t("panel.updating") : t("panel.update", { version: newer.version })}
          </Button>
          <p className="text-xs text-muted-foreground">{t("panel.updateHint")}</p>
        </div>
      )}
      {found?.problem === "tool_too_old" && found.version !== null && (
        <p className="text-xs text-muted-foreground">
          {t("panel.newestNeedsTool", { version: found.version })}
        </p>
      )}
      <p
        role={said?.done === false ? "alert" : "status"}
        className={cn(
          "text-xs empty:hidden",
          said?.done === false ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {said?.text}
      </p>
    </div>
  );
}

/**
 * Its removal: a red trash, refused while an application uses it, with why beside it; asked once in a dialog, since its folder goes (it can be imported again).
 */
export function Uninstall({
  extension,
  onRemoved,
}: {
  extension: ExtensionItem;
  onRemoved: () => void;
}) {
  const { t } = useTranslation(["extensions", "common", "shell"]);
  const changed = useExtensionsChanged();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const why =
    extension.uses.length > 0
      ? t("panel.uninstallUsed", { count: extension.uses.length })
      : undefined;
  const label = t("panel.uninstall", { name: extension.name });

  const remove = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      await removeExtension(extension.id);
      setOpen(false);
      onRemoved();
      await changed();
    } catch (error) {
      if (statusOf(error) === 404) {
        setOpen(false);
        onRemoved();
        await changed();
        return;
      }
      setFailure(t("uninstall.failed", { reason: errorMessage(error as Error) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2 border-t pt-3">
      <RemoveButton
        size="icon-sm"
        label={label}
        disabled={why !== undefined}
        onClick={() => setOpen(true)}
      />
      <span className="text-xs text-muted-foreground">{why ?? label}</span>
      <DialogShell
        alert
        open={open}
        onOpenChange={(next) => {
          if (!busy) {
            setOpen(next);
            setFailure(undefined);
          }
        }}
        className="flex max-w-[27.5rem] flex-col gap-4 p-5"
      >
        <ConfirmHeading
          title={t("uninstall.title", { name: extension.name })}
          target={extension.source.repository}
        />
        <Consequences>
          <Consequence tone="lost" title={t("shell:confirmation.lost")}>
            {t("uninstall.lost")}
          </Consequence>
          <Consequence tone="kept" title={t("shell:confirmation.kept")}>
            {t("uninstall.kept", { repository: extension.source.repository })}
          </Consequence>
        </Consequences>
        {failure !== undefined && <FormError message={failure} />}
        <ConfirmActions>
          <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
            <Trash2 aria-hidden />
            {busy ? t("uninstall.busy") : t("uninstall.confirm")}
          </Button>
        </ConfirmActions>
      </DialogShell>
    </div>
  );
}
