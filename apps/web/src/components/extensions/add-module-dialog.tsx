import { Dialog } from "@base-ui/react/dialog";
import { normalRoute } from "@repo/element-index";
import { addExtensionSchema } from "@repo/schemas";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { ArrowLeftRight, GitBranch, KeyRound, Package, Plug, Route, Table2 } from "lucide-react";
import { type ReactNode, useDeferredValue, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  addProjectExtension,
  previewProjectExtension,
  useGetRepository,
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
import { BranchSelect } from "#src/components/branch-select";
import { Consequence } from "#src/components/confirmation";
import { CommunityNotice } from "#src/components/extensions/community-notice";
import { DependencySet } from "#src/components/extensions/dependency-set";
import { BringsList, type BringsKind } from "#src/components/extensions/extension-brings";
import { isUnmaintained, listingOf } from "#src/components/extensions/listing";
import { MaintenanceNotice } from "#src/components/extensions/maintenance";
import { RemoveModuleForm } from "#src/components/extensions/remove-module-form";
import { RouteOverridesForm } from "#src/components/extensions/route-overrides-form";
import {
  BrokenExtension,
  isBrokenExtension,
  useServerMessages,
} from "#src/components/extensions/server-messages";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { BusyBar, Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { DialogActions, DialogShell } from "#src/components/ui/dialog";
import { Summary } from "#src/components/ui/disclosure";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { RemoveButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { MultiCombobox } from "#src/components/ui/multi-combobox";
import { Select } from "#src/components/ui/select";
import { Steps } from "#src/components/ui/steps";
import { Switch } from "#src/components/ui/switch";
import { textLink } from "#src/components/ui/text-link";
import { useApplicationsRead } from "#src/lib/applications-read";
import { startBranchOf } from "#src/lib/editor/editor-branch";
import { extensionLink, projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

type Settings = Record<string, boolean | string>;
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

/** The settings of a module at their defaults: what the plan is before the person picks. */
const defaultsOf = (extension: ExtensionItem): Settings =>
  Object.fromEntries(extension.planSettings.map((setting) => [setting.name, setting.default]));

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
      className="flex max-h-[min(44rem,calc(100dvh-2rem))] w-[min(40rem,calc(100vw-2rem))] flex-col gap-4 p-5"
    >
      {/* The removal form draws its own heading, with its risk and what it concerns. */}
      {(added || pane?.kind !== "remove") && (
        <Dialog.Title className="text-base font-semibold">
          {pane === undefined
            ? t("add.title", { name: extension.name, project: project.name })
            : t(`${pane.kind}.title`, { name: extension.name, project: project.name })}
        </Dialog.Title>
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
  onAdd: (body: {
    branch: string;
    apps: string[];
    settings: Settings;
    tables?: Renames;
    use?: Record<string, string>;
    allowDeclared?: boolean;
  }) => Promise<void>;
  /** Asks to remove it, or to change its routes, on the branch where it is. */
  onPane: (pane: Pane) => void;
};

type Pane =
  | { kind: "remove"; branch: string }
  | { kind: "routes"; branch: string; installed: ProjectExtensionsExtensionsItem };

/**
 * The form, once the applications of the project and the modules of its default branch are read:
 * a module already there starts from its applications and settings, and is updated.
 */
function AddForm(props: FormProps) {
  const { t } = useTranslation(["extensions", "common"]);
  const id = useId();
  const read = useApplicationsRead(props.project.id);
  const repository = useGetRepository(props.project.id);
  // Said not maintained: the notice comes first, above the branch (the way to its replacement is by the buttons).
  const marketplace = useListMarketplace({ query: { retry: false } });
  const said = listingOf(props.extension, marketplace.data)?.item;
  const notice =
    said !== undefined && isUnmaintained(said) ? (
      <MaintenanceNotice item={said} project={props.project.slug} action={false} />
    ) : null;
  const workspace = repository.data?.workspace ?? null;
  const [chosen, setChosen] = useState<string>();
  const names = workspace?.branches.map((known) => known.name) ?? [];
  // The branch the editor opens on (Local's), where the work of the person is: the module goes
  // there, not on the default branch, which holds none of it (test of 2026-12-21, R17).
  const start = workspace === null ? undefined : startBranchOf(props.project, workspace);
  // A protected branch receives no extension, no update and no setting (the API refuses it): it
  // stays in the list, greyed, as in the other places that ask for a branch.
  const locked = new Set(
    props.project.environments
      .filter((environment) => environment.protected && environment.branch !== null)
      .map((environment) => environment.branch),
  );
  const open = names.filter((name) => !locked.has(name));
  const branch =
    chosen !== undefined && open.includes(chosen)
      ? chosen
      : start !== undefined && !locked.has(start)
        ? start
        : open[0];
  const there = useListProjectExtensions(
    props.project.id,
    { branch: branch ?? "" },
    { query: { enabled: branch !== undefined, retry: false } },
  );
  if (read.data === undefined || (repository.data === undefined && !repository.isError)) {
    return (
      <p className="text-sm text-muted-foreground">
        {read.isError || repository.isError ? t("add.unread") : t("add.reading")}
      </p>
    );
  }
  if (workspace === null || branch === undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        {workspace !== null && names.length > 0 ? t("add.allProtected") : t("add.noRepository")}
      </p>
    );
  }
  const field = (
    <Field>
      <FieldLabel htmlFor={`${id}-branch`}>{t("add.branch")}</FieldLabel>
      <BranchSelect
        id={`${id}-branch`}
        value={branch}
        names={names}
        project={props.project}
        defaultBranch={workspace.defaultBranch}
        disabled={props.busy}
        isDisabled={(candidate) => locked.has(candidate)}
        aria-describedby={`${id}-branch-hint`}
        onValueChange={setChosen}
      />
      <FieldDescription id={`${id}-branch-hint`}>
        {t("add.branchHint", { branch })}
      </FieldDescription>
    </Field>
  );
  if (there.data === undefined && !there.isError) {
    return (
      <>
        {notice}
        {field}
        <p className="text-sm text-muted-foreground">{t("add.reading")}</p>
      </>
    );
  }
  // A lock file that cannot be read is no reason to refuse: the preview says what it finds.
  const installed = there.data?.extensions.find((each) => each.slug === props.extension.id);
  return (
    <Choices
      // What is installed, and so the starting choices, are those of the branch.
      key={branch}
      {...props}
      notice={notice}
      branchField={field}
      branch={branch}
      read={read.data}
      installed={installed}
      initialApps={installed?.apps ?? onlyFitting(read.data, props.extension)}
      initialSettings={{ ...defaultsOf(props.extension), ...installed?.settings }}
    />
  );
}

/**
 * A first add to a project with a single application the module fits: nothing else to choose, so it
 * starts checked. With several, or none that fits, nothing is checked.
 */
function onlyFitting(
  read: NonNullable<ReturnType<typeof useApplicationsRead>["data"]>,
  extension: FormProps["extension"],
): string[] {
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
  read: NonNullable<ReturnType<typeof useApplicationsRead>["data"]>;
  initialApps: string[];
  initialSettings: Settings;
}) {
  const { t, i18n } = useTranslation(["extensions", "common"]);
  const [apps, setApps] = useState<string[]>(initialApps);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [renames, setRenames] = useState<Renames>({});
  // What the person gave to a capability that needs a choice, and an incompatibility passed (ADR 0091).
  const [use, setUse] = useState<Record<string, string>>({});
  const [allowDeclared, setAllowDeclared] = useState(false);
  // An update the person gives up when it drags others along (mockup 5): nothing is written.
  const [stay, setStay] = useState(false);
  // The base address the person typed: undefined keeps the one the project has, an empty text takes it away.
  const [typedBase, setTypedBase] = useState<string>();
  // The same rule as the server's: a wrong address is said at once, under the field.
  const baseWrong =
    typedBase !== undefined &&
    typedBase !== "" &&
    !addExtensionSchema.shape.baseAddress.safeParse(typedBase).success;
  // Only a first add takes names: an update keeps the ones the project's files have.
  const tables = installed === undefined && Object.keys(renames).length > 0 ? renames : undefined;
  const asked = {
    branch,
    apps,
    settings,
    ...(tables === undefined ? {} : { tables }),
    ...(Object.keys(use).length > 0 ? { use } : {}),
    ...(allowDeclared ? { allowDeclared } : {}),
    // A wrong one is not sent: the preview keeps the last it could read while it is corrected.
    ...(typedBase === undefined || baseWrong ? {} : { baseAddress: typedBase }),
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
  const french = i18n.language.startsWith("fr");
  // Said not maintained: the notice and the way to its replacement come first; adding stays possible.
  const marketplace = useListMarketplace({ query: { retry: false } });
  const said = listingOf(extension, marketplace.data)?.item;
  const unmaintained = isUnmaintained(said);
  const replacement = said?.replacement ?? null;

  const kinds = read.kinds;
  const shown = preview.data;
  // A plan with problems lists no table, but the names stay on the screen to be corrected: the last
  // list the plan gave is kept.
  const [known, setKnown] = useState(shown?.renamable ?? []);
  if (shown !== undefined && shown.renamable.length > 0 && shown.renamable !== known) {
    setKnown(shown.renamable);
  }
  // A step is there only when it has something to ask: the settings, the tables, when the module has some to name
  // (a first add; an update keeps the names its files have).
  const steps = [
    { id: "where", label: t("add.steps.where") },
    ...(extension.planSettings.length > 0
      ? [{ id: "settings", label: t("add.steps.settings") }]
      : []),
    ...(installed === undefined && known.length > 0
      ? [{ id: "tables", label: t("add.steps.tables") }]
      : []),
    { id: "brings", label: t("add.steps.brings") },
  ];
  const [at, setAt] = useState(0);
  const index = Math.min(at, steps.length - 1);
  const here = steps[index]!.id;
  const last = index === steps.length - 1;
  const baseAddress = typedBase ?? shown?.baseAddress ?? "";
  const canContinue = here !== "where" || (apps.length > 0 && shown !== undefined && !baseWrong);
  const ready =
    !baseWrong &&
    // With no application, the preview shown is that of the last one picked.
    apps.length > 0 &&
    shown !== undefined &&
    shown.problems.length === 0 &&
    shown.choices.length === 0 &&
    // Staying on the version only matters while there is something to drag along to stay from.
    !(stay && shown.set.some((step) => step.follows.length > 0)) &&
    shown.set.every((step) => step.importFrom === null) &&
    !preview.isFetching;

  return (
    <form
      className="flex min-h-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!last) {
          if (canContinue) setAt(index + 1);
          return;
        }
        if (ready) void onAdd(asked);
      }}
    >
      {notice}
      <Steps label={t("add.stepsLabel")} steps={steps} current={index} />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto" data-scroll="">
        {here === "where" && (
          <>
            <CommunityNotice extension={extension} />
            {branchField}
            <Group title={t("add.apps", { targets: extension.targets.join(", ") })}>
              {read.applications.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("add.noApps")}</p>
              ) : (
                <MultiCombobox
                  aria-label={t("add.apps", { targets: extension.targets.join(", ") })}
                  placeholder={t("add.pickApps")}
                  disabled={busy}
                  options={read.applications.map((application) => {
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
                  onValueChange={setApps}
                />
              )}
            </Group>

            <Group title={t("add.baseAddress")}>
              <Input
                aria-label={t("add.baseAddress")}
                aria-invalid={baseWrong}
                className="font-mono"
                placeholder="/billing"
                disabled={busy}
                value={baseAddress}
                onChange={(event) => setTypedBase(event.target.value.trim())}
              />
              {baseWrong ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("add.baseWrong")}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">{t("add.baseHint")}</p>
              )}
              {!baseWrong && shown !== undefined && shown.takenRoutes.length > 0 && (
                <Consequence
                  tone="warning"
                  alert
                  title={t("add.taken.title", { count: shown.takenRoutes.length })}
                >
                  {shown.takenRoutes.map(({ method, path, project }) => (
                    <span key={`${method} ${path}`}>
                      {t("add.taken.line", {
                        route: `${method} ${path}`,
                        file: project.file,
                      })}
                    </span>
                  ))}
                </Consequence>
              )}
            </Group>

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

        {here === "settings" && (
          <>
            {extension.planSettings.length > 0 && (
              <>
                <ul className="flex flex-col gap-2">
                  {extension.planSettings.map((setting) => {
                    const label =
                      setting.label === null
                        ? setting.name
                        : french
                          ? setting.label.fr
                          : setting.label.en;
                    const value = settings[setting.name];
                    const change = (next: boolean | string) =>
                      setSettings((now) => ({ ...now, [setting.name]: next }));
                    return (
                      <li key={setting.name}>
                        {setting.options.length === 0 ? (
                          <label className="flex items-center justify-between gap-3 text-sm">
                            {label}
                            <Switch
                              checked={value === true}
                              disabled={busy}
                              onCheckedChange={(checked) => change(checked)}
                            />
                          </label>
                        ) : (
                          <label className="flex items-center justify-between gap-3 text-sm">
                            {label}
                            <Select
                              value={String(value)}
                              disabled={busy}
                              onChange={(event) => change(event.target.value)}
                            >
                              {setting.options.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </Select>
                          </label>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}

        {here === "tables" && (
          <>
            <TableNames tables={known} renames={renames} onRename={setRenames} />
            {shown !== undefined && <Problems preview={shown} extensionName={extension.name} />}
          </>
        )}

        {here === "brings" &&
          (shown === undefined ? (
            <p className="text-sm text-muted-foreground">{t("add.previewing")}</p>
          ) : (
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
          ))}
      </div>

      {failure !== undefined && <FormError message={failure} />}
      {busy && <BusyBar />}
      <div className="flex flex-wrap items-center justify-end gap-2">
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
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setAt(index - 1)}>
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

/** What stops the plan, said where it can be corrected: under the tables as well as in the last step. */
function Problems({
  preview,
  extensionName,
}: {
  preview: ExtensionPreview;
  extensionName: string;
}) {
  const { say } = useServerMessages();
  if (preview.problems.length === 0) return null;
  return (
    <ul role="alert" className="flex flex-col gap-1 text-sm text-destructive">
      {preview.problems.map((problem) => (
        <li key={problem}>{say(preview.said, problem, extensionName)}</li>
      ))}
    </ul>
  );
}

/** What the plan writes, by kind, for the last step: the kinds an extension can bring, as the plan reads them. */
function bringsOf(preview: ExtensionPreview, t: TFunction<"extensions">): BringsKind[] {
  return [
    {
      id: "hooks",
      label: t("add.brings.hooks"),
      icon: Plug,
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
      items: preview.tables.map((name) => ({ key: name, name, code: true })),
    },
    {
      id: "routes",
      label: t("add.brings.routes"),
      icon: ArrowLeftRight,
      // Where each answers, under the base address; the ones a route of the project answers first are marked.
      items: preview.routes.map(({ method, path }) => {
        const address = normalRoute(preview.baseAddress ?? "", path);
        const taker = preview.takenRoutes.find(
          (taken) => taken.method === method && taken.path === address,
        );
        return {
          key: `${method} ${path}`,
          name: `${method} ${address}`,
          code: true,
          ...(taker === undefined
            ? {}
            : {
                tag: t("add.taken.tag"),
                alert: true,
                note: t("add.taken.note", { file: taker.project.file }),
              }),
        };
      }),
    },
    {
      id: "env",
      label: t("add.brings.env"),
      icon: KeyRound,
      items: preview.env.map(({ name }) => ({ key: name, name, code: true })),
    },
    {
      id: "packages",
      label: t("add.brings.packages"),
      icon: Package,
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
  const { say } = useServerMessages();
  if (preview.problems.length > 0) {
    return <Problems preview={preview} extensionName={extensionName} />;
  }
  const counted = (change: "added" | "changed" | "removed") =>
    preview.files.filter((file) => file.change === change).length;
  return (
    <div className="flex flex-col gap-2 text-sm">
      {preview.installed !== null && (
        <p>
          {preview.installed === version
            ? t("add.sameVersion", { version, branch })
            : t("add.update", { from: preview.installed, to: version, branch })}
        </p>
      )}
      {preview.conflicts.length > 0 && (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-lg border border-destructive/40 p-2.5"
        >
          <p className="text-destructive">
            {t("add.conflicts", { count: preview.conflicts.length })}
          </p>
          <ul className="font-mono text-xs">
            {preview.conflicts.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      )}
      <p>
        {t("add.files", {
          added: counted("added"),
          changed: counted("changed"),
          removed: counted("removed"),
          branch,
        })}
      </p>
      <BringsList kinds={bringsOf(preview, t)} />
      {preview.warnings.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {preview.warnings.map((warning) => (
            <li key={warning}>{say(preview.said, warning, extensionName)}</li>
          ))}
        </ul>
      )}
      <details className="group text-xs">
        <Summary className={cn(textLink, "cursor-pointer items-center")}>
          {t("add.allFiles")}
        </Summary>
        <ul className="mt-1 flex flex-col gap-0.5 font-mono">
          {preview.files.map((file) => (
            <li key={file.path}>
              {t(`add.change.${file.change}`)} {file.path}
            </li>
          ))}
        </ul>
      </details>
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
  const id = useId();
  const change = (original: string, patch: Renames[string]) =>
    onRename({ ...renames, [original]: { ...renames[original], ...patch } });
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{t("add.tablesHint")}</p>
      <ul className="flex flex-col gap-2">
        {tables.map((table) => (
          <li key={table.original} className="flex flex-col gap-1.5 rounded-lg border p-2.5">
            <label htmlFor={`${id}-${table.original}`} className="text-xs text-muted-foreground">
              {t("add.tableName")}
            </label>
            <Input
              id={`${id}-${table.original}`}
              value={renames[table.original]?.name ?? table.name}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              onChange={(event) => change(table.original, { name: event.target.value })}
            />
            <details className="text-xs">
              <summary className={cn(textLink, "cursor-pointer")}>
                {t("add.columns", { count: table.columns.length })}
              </summary>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {table.columns.map((column) => (
                  <li key={column.key} className="flex items-center gap-2">
                    <CutText
                      as="label"
                      htmlFor={`${id}-${table.original}-${column.key}`}
                      className="w-32 shrink-0 truncate font-mono text-muted-foreground"
                      title={column.key}
                    >
                      {column.key}
                    </CutText>
                    <Input
                      id={`${id}-${table.original}-${column.key}`}
                      value={renames[table.original]?.columns?.[column.key] ?? column.name}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-7 font-mono"
                      onChange={(event) =>
                        change(table.original, {
                          columns: {
                            ...renames[table.original]?.columns,
                            [column.key]: event.target.value,
                          },
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}
