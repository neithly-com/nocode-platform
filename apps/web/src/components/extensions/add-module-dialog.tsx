import { Dialog } from "@base-ui/react/dialog";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  ArrowLeftRight,
  FileText,
  GitBranch,
  KeyRound,
  Package,
  Plug,
  Route,
  Table2,
} from "lucide-react";
import { type ReactNode, useDeferredValue, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  addProjectExtension,
  previewProjectExtension,
  useListMarketplace,
  useListProjectExtensions,
} from "#src/api/generated/api";
import type {
  AddedExtension,
  ExtensionItem,
  ExtensionPreview,
  Project,
  ProjectExtensionsExtensionsItem,
} from "#src/api/generated/api.schemas";
import { TYPE_NAMES } from "#src/components/column-type";
import { CommunityNotice } from "#src/components/extensions/community-notice";
import { DependencySet } from "#src/components/extensions/dependency-set";
import {
  ALL_OPEN_UP_TO,
  brought,
  BringsList,
  type BringsKind,
} from "#src/components/extensions/extension-brings";
import { isUnmaintained, listingOf } from "#src/components/extensions/listing";
import { MaintenanceNotice } from "#src/components/extensions/maintenance";
import { RemoveModuleForm } from "#src/components/extensions/remove-module-form";
import { RouteOverridesForm } from "#src/components/extensions/route-overrides-form";
import {
  BrokenExtension,
  isBrokenExtension,
  useServerMessages,
} from "#src/components/extensions/server-messages";
import {
  type AskedService,
  NO_CHOICE,
  type ServiceChoice,
  type ServiceChoices,
  servicesSent,
  ServicesStep,
} from "#src/components/extensions/services/services-step";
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
  type Settings,
  SettingsFields,
} from "#src/components/extensions/settings/plan-fields";
import {
  canWritePlan,
  PlanConflicts,
  PlanProblems,
  PlanWarnings,
} from "#src/components/extensions/settings/plan-notices";
import { GoneNamesStep } from "#src/components/extensions/updates/gone-names";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { BusyBar, Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { DialogActions, DialogShell } from "#src/components/ui/dialog";
import { Summary } from "#src/components/ui/disclosure";
import { RemoveButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Steps } from "#src/components/ui/steps";
import { useApplicationsRead } from "#src/lib/applications-read";
import { wordsOf } from "#src/lib/data/type-words";
import { extensionLink, projectEditorLink } from "#src/lib/links";
import { PLACE_COLOR } from "#src/lib/ui/appearance";
import { useOverflowing } from "#src/lib/use-overflowing";
import { cn } from "#src/lib/utils";

/** What the person renamed of the tables, by the name the module gives them. */
type Renames = Record<string, { name?: string; columns?: Record<string, string> }>;

/**
 * What each hook point lets an extension do, and what to know of it before accepting it (ADR 0076).
 * One that is not here, of a newer API, is said by its name.
 */
const HOOK_POINT_TEXTS = {
  "nestjs.imports@1": {
    label: "add.hookPoints.nestjsModule",
    note: "add.hookPoints.nestjsModuleNote",
  },
  "api.request@1": { label: "add.hookPoints.apiRequest", note: undefined },
} as const;

const textsOf = (at: string) =>
  at in HOOK_POINT_TEXTS ? HOOK_POINT_TEXTS[at as keyof typeof HOOK_POINT_TEXTS] : undefined;

/**
 * "Add to…" a module (ADR 0051): the applications of the project, those of a kind it is not made
 * for greyed out with why; the booleans and choices that pick its plan; then what that plan would
 * write, read again as they change, before anything is. Added, it is on a branch of its own, to
 * review and merge from the editor.
 */
export function AddModuleDialog({
  extension,
  project,
  open,
  onOpenChange,
}: {
  extension: ExtensionItem;
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<AddedExtension & { done: "add" | "remove" | "routes" }>();
  const { refusal } = useServerMessages();
  const [failure, setFailure] = useState<string>();
  /** Removing it or changing its routes, on the branch where it is; the form to add it otherwise. */
  const [pane, setPane] = useState<Pane>();

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
        if (!next) {
          setAdded(undefined);
          setFailure(undefined);
          setPane(undefined);
        }
      }}
      className={cn(
        "flex w-[min(61rem,calc(100vw-2rem))] flex-col gap-4 p-5",
        // The add form keeps one height from step to step, so the title, the steps and the buttons
        // stay where they are (the content scrolls only when it overflows); the other panes fit.
        pane === undefined && added === undefined
          ? "h-[min(44rem,calc(100dvh-2rem))] has-[[data-fit]]:h-auto has-[[data-fit]]:max-h-[min(44rem,calc(100dvh-2rem))] has-[[data-fit]]:w-[min(47rem,calc(100vw-2rem))]"
          : "max-h-[min(44rem,calc(100dvh-2rem))]",
      )}
    >
      {/* The removal form draws its own heading, with its risk and what it concerns. */}
      {(added || pane?.kind === "routes") && (
        <Title>
          {t(`${pane?.kind ?? "add"}.title`, { name: extension.name, project: project.name })}
        </Title>
      )}
      {added ? (
        <>
          <p role="status" className="text-sm">
            {t(`${added.done}.done`, { name: extension.name, branch: added.branch })}
          </p>
          <DialogActions>
            <Dialog.Close render={<Button variant="ghost" />}>
              {t("common:actions.close")}
            </Dialog.Close>
            <Button
              render={<Link {...projectEditorLink(project.slug, { branch: added.branch })} />}
            >
              <GitBranch aria-hidden />
              {t("add.openBranch")}
            </Button>
          </DialogActions>
        </>
      ) : pane?.kind === "remove" ? (
        <RemoveModuleForm
          extension={extension}
          project={project}
          branch={pane.branch}
          onRemoved={(result) => setAdded({ ...result, done: "remove" })}
          onBack={() => setPane(undefined)}
        />
      ) : pane?.kind === "routes" ? (
        <RouteOverridesForm
          extension={extension}
          project={project}
          branch={pane.branch}
          installed={pane.installed}
          onSaved={(result) => setAdded({ ...result, done: "routes" })}
          onBack={() => setPane(undefined)}
        />
      ) : (
        <AddForm
          key={extension.id}
          extension={extension}
          project={project}
          busy={busy}
          failure={failure}
          onPane={setPane}
          onAdd={async (body) => {
            setBusy(true);
            setFailure(undefined);
            try {
              setAdded({
                ...(await addProjectExtension(project.id, extension.id, body)),
                done: "add",
              });
            } catch (error) {
              const reason = refusal(error, extension.name) ?? repositoryRefusal(error as Error);
              setFailure(t("add.failed", { reason }));
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </DialogShell>
  );
}

type FormProps = {
  extension: ExtensionItem;
  project: Project;
  busy: boolean;
  failure: string | undefined;
  onAdd: (
    body: {
      branch: string;
      apps: string[];
      settings: Settings;
      tables?: Renames;
      use?: Record<string, string>;
      allowDeclared?: boolean;
    } & ServiceChoices,
  ) => Promise<void>;
  /** Asks to remove it, or to change its routes, on the branch where it is. */
  onPane: (pane: Pane) => void;
};

type Pane =
  | { kind: "remove"; branch: string }
  | { kind: "routes"; branch: string; installed: ProjectExtensionsExtensionsItem };

const Title = ({ children }: { children: ReactNode }) => (
  <Dialog.Title className="text-base font-semibold">{children}</Dialog.Title>
);

/**
 * The form, once the applications of the project and the modules of its default branch are read:
 * a module already there starts from its applications and settings, and is updated.
 */
function AddForm(props: FormProps) {
  const { extension, project } = props;
  const { t } = useTranslation(["extensions", "common"]);
  const read = useApplicationsRead(project.id);
  const { repository, names, branch, field } = useDraftBranch(project);
  // Said not maintained: the notice comes first, above the branch (the way to its replacement is by the buttons).
  const marketplace = useListMarketplace({ query: { retry: false } });
  const said = listingOf(extension, marketplace.data)?.item;
  const notice =
    said !== undefined && isUnmaintained(said) ? (
      <MaintenanceNotice item={said} project={project.slug} action={false} />
    ) : null;
  const there = useListProjectExtensions(
    project.id,
    { branch: branch ?? "" },
    { query: { enabled: branch !== undefined, retry: false } },
  );
  const installed = there.data?.extensions.find((each) => each.slug === extension.id);
  const title = (
    <Title>
      {installed === undefined || installed.version === extension.version
        ? t("add.title", { name: extension.name, project: project.name })
        : t("add.updateTitle", {
            name: extension.name,
            from: installed.version,
            to: extension.version,
          })}
    </Title>
  );
  if (read.data === undefined || (repository.data === undefined && !repository.isError)) {
    return (
      <>
        {title}
        <p className="text-sm text-muted-foreground">
          {read.isError || repository.isError ? t("add.unread") : t("add.reading")}
        </p>
      </>
    );
  }
  if (branch === undefined) {
    return (
      <>
        {title}
        <NoDraftBranch repository={repository} names={names} />
      </>
    );
  }
  const branchField = <DraftBranchField branch={branch} field={field} disabled={props.busy} />;
  if (there.data === undefined && !there.isError) {
    return (
      <>
        {title}
        {notice}
        {branchField}
        <p className="text-sm text-muted-foreground">{t("add.reading")}</p>
      </>
    );
  }
  // A lock file that cannot be read is no reason to refuse: the preview says what it finds.
  return (
    <>
      {title}
      <Choices
        // What is installed, and so the starting choices, are those of the branch.
        key={branch}
        {...props}
        notice={notice}
        branchField={branchField}
        branch={branch}
        read={read.data}
        installed={installed}
        initialApps={installed?.apps ?? onlyFitting(read.data, extension)}
        initialSettings={{ ...defaultsOf(extension), ...installed?.settings }}
      />
    </>
  );
}

/**
 * A first add to a project with a single application the module fits: nothing else to choose, so it
 * starts checked. With several, or none that fits, nothing is checked.
 */
function onlyFitting(read: Applications, extension: FormProps["extension"]): string[] {
  if (read.applications.length !== 1) return [];
  const [only] = read.applications;
  const kind = only ? read.kinds[only.id] : undefined;
  return only && kind !== undefined && extension.targets.includes(kind) ? [only.slug] : [];
}

function Choices({
  extension,
  project,
  busy,
  failure,
  onAdd,
  onPane,
  branch,
  read,
  installed,
  initialApps,
  initialSettings,
  notice,
  branchField,
}: FormProps & {
  /** Said not maintained: above every step. */
  notice: ReactNode;
  /** The branch, asked in the first step. */
  branchField: ReactNode;
  branch: string;
  /** It is on the branch already: it can be removed, its routes changed. */
  installed: ProjectExtensionsExtensionsItem | undefined;
  read: Applications;
  initialApps: string[];
  initialSettings: Settings;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const scroller = useRef<HTMLDivElement>(null);
  const overflowing = useOverflowing(scroller);
  const [apps, setApps] = useState<string[]>(initialApps);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [renames, setRenames] = useState<Renames>({});
  // What the person gave to a capability that needs a choice, and an incompatibility passed (ADR 0091).
  const [use, setUse] = useState<Record<string, string>>({});
  const [allowDeclared, setAllowDeclared] = useState(false);
  // The services asked for as the last preview said them, and what the person chose of them.
  const [asks, setAsks] = useState<AskedService[]>([]);
  const [choice, setChoice] = useState<ServiceChoice>(NO_CHOICE);
  // An update the person gives up when it drags others along (mockup 5): nothing is written.
  const [stay, setStay] = useState(false);
  // Only a first add takes names: an update keeps the ones the project's files have.
  const tables = installed === undefined && Object.keys(renames).length > 0 ? renames : undefined;
  const asked = {
    branch,
    apps,
    settings,
    ...(tables === undefined ? {} : { tables }),
    ...(Object.keys(use).length > 0 ? { use } : {}),
    ...(allowDeclared ? { allowDeclared } : {}),
    ...servicesSent(asks, choice),
  };
  // A key typed does not ask the server at once: the preview follows what is typed, a moment later.
  const body = useDeferredValue(asked);
  const preview = useQuery({
    queryKey: ["extension-preview", project.id, extension.id, body],
    queryFn: () => previewProjectExtension(project.id, extension.id, body),
    enabled: apps.length > 0,
    retry: false,
    staleTime: 30_000,
    // The names being typed stay on the screen while the preview follows them.
    placeholderData: keepPreviousData,
  });
  // Said not maintained: the notice and the way to its replacement come first; adding stays possible.
  const marketplace = useListMarketplace({ query: { retry: false } });
  const said = listingOf(extension, marketplace.data)?.item;
  const unmaintained = isUnmaintained(said);
  const replacement = said?.replacement ?? null;

  const shown = preview.data;
  // A plan with problems lists no table, but the names stay on the screen to be corrected: the last
  // list the plan gave is kept.
  const [known, setKnown] = useState(shown?.renamable ?? []);
  if (shown !== undefined && shown.renamable.length > 0 && shown.renamable !== known) {
    setKnown(shown.renamable);
  }
  // Absent from an API older than this console, as the desktop's may be.
  if (shown?.services !== undefined && shown.services !== asks) setAsks(shown.services);
  // A step is there only when it has something to ask: the settings, the tables, when the module has some to name
  // (a first add; an update keeps the names its files have).
  const steps = [
    { id: "where", label: t("add.steps.where") },
    // Absent from an API older than this console, as the services.
    ...(shown?.updates?.length ? [{ id: "gone", label: t("updates.title") }] : []),
    ...(extension.planSettings.length > 0
      ? [{ id: "settings", label: t("add.steps.settings") }]
      : []),
    ...(installed === undefined && known.length > 0
      ? [{ id: "tables", label: t("add.steps.tables") }]
      : []),
    ...(asks.length > 0 ? [{ id: "services", label: t("services.title") }] : []),
    { id: "brings", label: t("add.steps.brings") },
  ];
  // A small extension with nothing else to ask is one window, with no steps: the branch, the
  // applications and what it brings under them (mockup P4).
  const single =
    shown !== undefined && steps.length === 2 && brought(bringsOf(shown, t)) <= ALL_OPEN_UP_TO;
  if (single) steps.splice(1, 1);

  // By its name: a setting changed may bring a step before the one shown.
  const [at, setAt] = useState("where");
  const found = steps.findIndex(({ id }) => id === at);
  const index = found === -1 ? steps.length - 1 : found;
  const here = steps[index]!.id;
  const last = index === steps.length - 1;
  const canContinue = here !== "where" || (apps.length > 0 && shown !== undefined);
  const ready =
    // With no application, the preview shown is that of the last one picked.
    apps.length > 0 && shown !== undefined && canWritePlan(shown, stay) && !preview.isFetching;

  const bringsPane =
    shown === undefined ? null : (
      <>
        <DependencySet
          preview={shown}
          use={use}
          onUse={setUse}
          allowDeclared={allowDeclared}
          onAllowDeclared={setAllowDeclared}
          stay={stay}
          onStay={setStay}
        />
        <Preview
          extensionName={extension.name}
          preview={shown}
          branch={branch}
          version={extension.version}
        />
      </>
    );
  const brings = single ? <Group title={t("add.steps.brings")}>{bringsPane}</Group> : bringsPane;
  return (
    <form
      data-fit={single ? "" : undefined}
      className="flex min-h-0 flex-1 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!last) {
          if (canContinue) setAt(steps[index + 1]!.id);
          return;
        }
        if (ready) void onAdd(asked);
      }}
    >
      {notice}
      {!single && (
        <div className="-mx-5 border-b px-5 pb-4">
          <Steps label={t("add.stepsLabel")} steps={steps} current={index} />
        </div>
      )}
      <div
        ref={scroller}
        className={cn(
          "-m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1",
          overflowing && "pr-3",
        )}
        data-scroll=""
      >
        {here === "where" && (
          <>
            <CommunityNotice extension={extension} />
            {branchField}
            <ApplicationsField
              extension={extension}
              read={read}
              value={apps}
              onChange={setApps}
              disabled={busy}
            />

            {/* What cannot be read of the plan is said where the applications are picked. */}
            {apps.length > 0 && shown === undefined && (
              <>
                {preview.isError && isBrokenExtension(preview.error) ? (
                  <BrokenExtension error={preview.error} />
                ) : (
                  <p
                    className="text-sm text-muted-foreground"
                    role={preview.isError ? "alert" : undefined}
                  >
                    {preview.isError
                      ? t("add.previewFailed", {
                          reason: repositoryRefusal(preview.error as Error),
                        })
                      : t("add.previewing")}
                  </p>
                )}
              </>
            )}
          </>
        )}

        {here === "gone" && <GoneNamesStep updates={shown?.updates ?? []} />}

        {here === "settings" && (
          <SettingsFields
            extension={extension}
            value={settings}
            onChange={setSettings}
            disabled={busy}
          />
        )}

        {here === "tables" && (
          <>
            <TableNames tables={known} renames={renames} onRename={setRenames} />
            {shown !== undefined && <PlanProblems preview={shown} extensionName={extension.name} />}
          </>
        )}

        {here === "services" && (
          <ServicesStep
            extension={extension}
            installed={installed?.version}
            asks={asks}
            choice={choice}
            onChoice={setChoice}
            disabled={busy}
          />
        )}

        {(here === "brings" || single) &&
          (shown === undefined
            ? here === "brings" && (
                <p className="text-sm text-muted-foreground">{t("add.previewing")}</p>
              )
            : brings)}
      </div>

      {failure !== undefined && <FormError message={failure} />}
      {busy && <BusyBar />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {last && shown !== undefined && (
          <p className="mr-auto text-xs text-muted-foreground">{filesLine(shown.files, t)}</p>
        )}
        {installed && here === "where" && (
          <div className="mr-auto flex items-center gap-1">
            <RemoveButton
              label={t("remove.open", { project: project.name })}
              disabled={busy}
              onClick={() => onPane({ kind: "remove", branch })}
            />
            {installed.routes.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => onPane({ kind: "routes", branch, installed })}
              >
                <Route aria-hidden />
                {t("routes.open")}
              </Button>
            )}
          </div>
        )}
        {index === 0 ? (
          <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
            {t("common:actions.cancel")}
          </Dialog.Close>
        ) : (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => setAt(steps[index - 1]!.id)}
          >
            {t("add.back")}
          </Button>
        )}
        {unmaintained && replacement !== null && (
          <Button
            render={
              <Link
                {...extensionLink(replacement.key, {
                  project: project.slug,
                  view: "discover",
                })}
              />
            }
          >
            {t("maintenance.see", { name: replacement.name })}
          </Button>
        )}
        {last ? (
          <Button
            type="submit"
            variant={unmaintained && replacement !== null ? "outline" : "default"}
            disabled={!ready || busy}
          >
            {busy && <Spinner />}
            {busy
              ? t("add.adding")
              : shown !== undefined && shown.set.filter((step) => step.action !== "keep").length > 1
                ? t(shown.installed ? "add.confirmUpdateMany" : "add.confirmMany", {
                    count: shown.set.filter((step) => step.action !== "keep").length,
                  })
                : shown?.installed
                  ? t("add.confirmUpdate")
                  : unmaintained
                    ? t("maintenance.addAnyway")
                    : t("add.confirm")}
          </Button>
        ) : (
          <Button type="submit" disabled={!canContinue || busy}>
            {t("add.next")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** What the plan writes, by kind, for the last step: the kinds an extension can bring, as the plan reads them. */
/** The count of files in the footer: only the kinds there are, each said in the singular or plural. */
function filesLine(files: ExtensionPreview["files"], t: TFunction<"extensions">) {
  const kinds = [
    ["added", "filesAdded"],
    ["changed", "filesChanged"],
    ["removed", "filesRemoved"],
  ] as const;
  return kinds
    .map(([change, key]) => [key, files.filter((file) => file.change === change).length] as const)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => t(`add.${key}`, { count }))
    .join(", ");
}

/** As the changes of the editor colour them: added green, changed amber, removed red. */
const FILE_TONE = {
  added: "text-status-completed",
  changed: "text-status-waiting",
  removed: "text-destructive",
} as const;

function bringsOf(preview: ExtensionPreview, t: TFunction<"extensions">): BringsKind[] {
  return [
    {
      id: "hooks",
      label: t("add.brings.hooks"),
      icon: Plug,
      color: "amber",
      items: preview.hooks.map(({ at, before, after }) => {
        const texts = textsOf(at);
        const details = [
          ...(texts?.note ? [t(texts.note)] : []),
          // Those that run before it: it comes after them.
          ...(before.length > 0 ? [t("add.hookAfter", { names: before.join(", ") })] : []),
          ...(after.length > 0 ? [t("add.hookBefore", { names: after.join(", ") })] : []),
        ].join(", ");
        return {
          key: at,
          name: texts ? t(texts.label) : at,
          ...(details === "" ? {} : { note: details }),
        };
      }),
    },
    {
      id: "tables",
      label: t("add.brings.tables"),
      icon: Table2,
      color: "green",
      items: preview.tables.map((name) => {
        const columns = preview.renamable.find((table) => table.name === name)?.columns.length;
        return {
          key: name,
          name,
          code: true,
          ...(columns === undefined ? {} : { note: t("add.columns", { count: columns }) }),
        };
      }),
    },
    {
      id: "routes",
      label: t("add.brings.routes"),
      icon: ArrowLeftRight,
      color: "blue",
      items: preview.routes.map(({ method, path }) => ({
        key: `${method} ${path}`,
        name: path,
        method,
        code: true,
      })),
    },
    {
      id: "env",
      label: t("add.brings.env"),
      icon: KeyRound,
      color: "slate",
      items: preview.env.map(({ name }) => ({ key: name, name, code: true })),
    },
    {
      id: "files",
      folded: true,
      label: t("add.brings.files"),
      icon: FileText,
      color: "slate",
      items: preview.files.map((file) => ({
        key: file.path,
        name: `${t(`add.change.${file.change}`)} ${file.path}`,
        code: true,
        tone: FILE_TONE[file.change],
      })),
    },
    {
      id: "packages",
      label: t("add.brings.packages"),
      icon: Package,
      color: "orange",
      items: preview.dependencies.map((name) => ({ key: name, name, code: true })),
    },
  ];
}

/** What the plan would write: its problems first, which stop it, then its warnings and its parts. */
function Preview({
  extensionName,
  preview,
  branch,
  version,
}: {
  extensionName: string;
  preview: ExtensionPreview;
  branch: string;
  version: string;
}) {
  const { t } = useTranslation("extensions");
  if (preview.problems.length > 0) {
    return <PlanProblems preview={preview} extensionName={extensionName} />;
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      {preview.installed !== null && (
        <p>
          {preview.installed === version
            ? t("add.sameVersion", { version, branch })
            : t("add.update", { from: preview.installed, to: version, branch })}
        </p>
      )}
      <PlanConflicts preview={preview} />
      <BringsList kinds={bringsOf(preview, t)} />
      <PlanWarnings preview={preview} extensionName={extensionName} />
    </div>
  );
}

/**
 * The tables it brings, each with its name in the database and its columns as inputs (R17): the
 * names are written into the files before they are added. The code of the module keeps its own names.
 */
function TableNames({
  tables,
  renames,
  onRename,
}: {
  tables: ExtensionPreview["renamable"];
  renames: Renames;
  onRename: (renames: Renames) => void;
}) {
  const { t } = useTranslation("extensions");
  const change = (original: string, patch: Renames[string]) =>
    onRename({ ...renames, [original]: { ...renames[original], ...patch } });
  const form = (table: ExtensionPreview["renamable"][number]) => (
    <TableForm
      table={table}
      rename={renames[table.original]}
      onChange={(patch) => change(table.original, patch)}
    />
  );
  // One table is its form; several are folded, the first open, so that a long list stays short.
  return (
    <div className="flex flex-col gap-3">
      {tables.length === 1 ? (
        form(tables[0]!)
      ) : (
        <ul className="flex flex-col gap-2">
          {tables.map((table, index) => (
            <li key={table.original}>
              <details className="group rounded-lg border" open={index === 0}>
                <Summary className="items-center px-3 py-2 text-sm">
                  <Table2 aria-hidden className={cn("size-4 shrink-0", PLACE_COLOR.green.text)} />
                  <span className="font-mono text-xs font-medium">{table.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                    {t("add.columns", { count: table.columns.length })}
                  </span>
                </Summary>
                <div className="border-t p-3">{form(table)}</div>
              </details>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t("add.tablesHint")}</p>
    </div>
  );
}

/** The name of a table and, column by column, the name each has in the database. */
function TableForm({
  table,
  rename,
  onChange,
}: {
  table: ExtensionPreview["renamable"][number];
  rename: Renames[string] | undefined;
  onChange: (patch: Renames[string]) => void;
}) {
  const { t } = useTranslation("extensions");
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-name`} className="text-xs text-muted-foreground">
          {t("add.tableName")}
        </label>
        <Input
          id={`${id}-name`}
          value={rename?.name ?? table.name}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="pb-1.5 font-normal">{t("add.columnKey")}</th>
            <th className="pb-1.5 font-normal">{t("add.columnType")}</th>
            <th className="pb-1.5 font-normal">{t("add.columnName")}</th>
          </tr>
        </thead>
        <tbody>
          {table.columns.map((column) => (
            <tr key={column.key} className="border-t">
              <td className="w-2/5 py-1.5 pr-2 font-mono text-xs">
                <CutText as="span" className="block truncate" title={column.key}>
                  {column.key}
                </CutText>
              </td>
              <td className="w-1/5 py-1.5 pr-2 font-mono text-xs text-status-completed">
                {typeWords(column.type)}
              </td>
              <td className="py-1.5">
                <Input
                  aria-label={column.key}
                  value={rename?.columns?.[column.key] ?? column.name}
                  autoComplete="off"
                  spellCheck={false}
                  className="h-7 font-mono"
                  onChange={(event) =>
                    onChange({
                      columns: { ...rename?.columns, [column.key]: event.target.value },
                    })
                  }
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The type of a column in words: the function of Drizzle that types it, as « Nouvelle table » says it. */
function typeWords(type: string) {
  const named = TYPE_NAMES[type];
  return named === undefined ? type : wordsOf(named);
}
