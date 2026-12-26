import {
  checkNewWorkflow,
  controllerOf,
  createWorkflow,
  defaultStatusOf,
  decoratorPathOf,
  ENGINE_REGISTRY_PATH,
  guardPathOf,
  NEW_ROUTE_METHODS,
  NEW_ROUTE_STATUSES,
  type NewRouteAccess,
  type NewRouteMethod,
  type NewRouteStatus,
  type NewWorkflow,
  sameRoute,
  servesKey,
  servesOperations,
  servesSchedules,
  slugOf,
  workflowPathOf,
} from "@repo/element-index";
import { createApplicationSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, Globe, Workflow, Zap } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  createApplication,
  getListDraftsQueryKey,
  getListProjectsQueryKey,
  useListProjects,
} from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { ElementFolderField, useElementFolder } from "#src/components/element-folder";
import { FolderElementDialog } from "#src/components/folder-element-dialog";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { pieceRefusal, useMissingPieces } from "#src/components/missing-pieces";
import { refusalOf } from "#src/components/new-application-dialog";
import {
  readShown,
  saveCreation,
  settledFile,
  useNearestModule,
  useServesKey,
} from "#src/components/new-element";
import { useFailure, useFolderError } from "#src/components/new-element-dialog";
import { RouteKeyHelp } from "#src/components/organigram/route-key-help";
import { repositoryRefusal } from "#src/components/repository-settings";
import { ScheduleFields } from "#src/components/schedule-fields";
import {
  ACCESS_AND_ROLES,
  addSignedInUsers,
  missingRoles,
  refreshRoles,
  RolesField,
  useRouteAccesses,
} from "#src/components/signed-in-users";
import { Combobox } from "#src/components/ui/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { fileName } from "#src/lib/editor/files";
import { cronOf, defaultSchedule, nextStarts } from "#src/lib/schedule";
import { cn } from "#src/lib/utils";

// « Nouveau workflow » (mockup V3-nouvel-element, lot 8 of the big test): its file in a folder of
// an application, its class in the providers of the nearest module, and, for a request, its route
// in the controller of that module, made when it has none. Started by a request, an event or the
// clock (ADR 0077). Saved as drafts, all or none.

/** Where the first API of a project listens on a developer's machine. */
const FIRST_PORT = 3000;

/** The name of each code a route may answer, as HTTP gives it. */
const STATUS_NAMES: Record<NewRouteStatus, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

export function NewWorkflowDialog({
  projectId,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
  route,
}: {
  projectId: string;
  branch: string;
  /**
   * The folder it goes in at first: the one last gone to in the explorer, or that of the file
   * open. Another of its application can be chosen in the window.
   */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
  /**
   * Made from « Nouvelle route »: the window keeps the head of that one (its two kinds, its
   * controller) and starts by a request; `controller` says which controller the route goes in.
   */
  route?: {
    lead: ReactNode;
    controller: (module: { path: string; text: string }) => ReturnType<typeof controllerOf>;
    /** The path every route of a controller made here starts with. */
    prefix?: string;
  };
}) {
  const { t } = useTranslation(["creating", "common"]);
  const { t: tEditor } = useTranslation("editor");
  const controllerFor = (module: { path: string; text: string }) =>
    route ? route.controller(module) : controllerOf(module);
  const queryClient = useQueryClient();
  const ids = {
    name: useId(),
    slug: useId(),
    method: useId(),
    path: useId(),
    status: useId(),
    access: useId(),
    event: useId(),
    apiName: useId(),
    apiFolder: useId(),
  };
  const elementFolder = useElementFolder({ projectId, branch, folder, drafts, open });
  // With no application at all, the window makes its API in the same gesture (ADR 0025).
  const applications = useListProjects().data?.projects.find((each) => each.id === projectId)
    ?.applications.length;
  const [apiName, setApiName] = useState("API");
  const [typedApiFolder, setTypedApiFolder] = useState<string>();
  const apiFolder = typedApiFolder ?? slugOf(apiName);
  // Kept while it is sending: the API made, the branch has its application.
  const [making, setMaking] = useState(false);
  const bringsApi = making || (elementFolder.noApplication && applications === 0);
  const place = bringsApi ? `apps/${apiFolder}/src` : elementFolder.place;
  const pieces = useMissingPieces(projectId, branch, "engine", { enabled: open, api: bringsApi });
  const [name, setName] = useState("");
  const [typedSlug, setTypedSlug] = useState<string>();
  const [trigger, setTrigger] = useState<"http" | "event" | "cron">("http");
  const [method, setMethod] = useState<NewRouteMethod>("POST");
  // Nest's own until another is chosen: a method changed then gives its own (J41).
  const [chosenStatus, setChosenStatus] = useState<NewRouteStatus>();
  const status = chosenStatus ?? defaultStatusOf(method);
  // The key of the API unless another is chosen (ADR 0041): a route made in the editor is protected.
  const [access, setAccess] = useState<NewRouteAccess>("key");
  const [roles, setRoles] = useState<string[]>([]);
  const [typedPath, setTypedPath] = useState<string>();
  const [eventName, setEventName] = useState<string>();
  const [schedule, setSchedule] = useState(defaultSchedule);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const slug = typedSlug ?? slugOf(name);
  const routePath = typedPath ?? `/${slug}`;
  // A refusal is about what was sent: another folder, name or route makes it stale.
  const [failure, setFailure] = useFailure([place, trigger, method, name, routePath, access]);

  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  const elements = index.data?.elements ?? [];
  const nearest = useNearestModule({
    projectId,
    branch,
    folder: place,
    drafts,
    open: open && !bringsApi,
    nothing: t("workflow.nothing"),
  });
  const { module } = nearest;
  // The API to make has its module at the root of its source, and nothing in it yet.
  const app = bringsApi ? `apps/${apiFolder}` : nearest.app;
  const entries = bringsApi ? undefined : nearest.entries;
  const modulePath = bringsApi ? `${place}/app.module.ts` : nearest.modulePath;
  const placeProblem = bringsApi ? undefined : nearest.placeProblem;
  const newApi = createApplicationSchema.safeParse({
    name: apiName,
    slug: apiFolder,
    type: "api",
    port: FIRST_PORT,
    branch,
  });
  const apiProblem = (field: "name" | "slug") =>
    bringsApi && tried && !newApi.success
      ? newApi.error.issues.find((issue) => issue.path[0] === field)?.message
      : undefined;
  const inApp = (path: string) => app !== undefined && path.startsWith(`${app}/`);
  const workflows = elements.flatMap((element) => (element.kind === "workflow" ? [element] : []));
  // The events of its application: the engine of an application knows only its own.
  const events = elements
    .flatMap((element) =>
      element.kind === "event" &&
      element.name !== undefined &&
      element.declaredAs !== undefined &&
      inApp(element.path)
        ? [
            {
              name: element.name,
              variable: element.declaredAs,
              path: element.path,
              fields: element.fields,
            },
          ]
        : [],
    )
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const event = events.find((known) => known.name === eventName) ?? events[0];

  const controller =
    trigger === "http" && module.data && modulePath
      ? controllerFor({ path: modulePath, text: module.data.text })
      : undefined;

  const workflow: NewWorkflow = {
    folder: place,
    slug,
    name,
    trigger:
      trigger === "http"
        ? { type: "http", method, path: routePath, status, access, roles }
        : trigger === "cron"
          ? { type: "cron", schedule: cronOf(schedule), timezone: schedule.timezone }
          : { type: "event", event: event ?? { name: "", variable: "", path: "" } },
  };
  // Whether the project serves `ForKey`: one made before it has no key to ask for.
  const keyed = useServesKey({
    projectId,
    branch,
    folder: workflow.folder,
    enabled: open && trigger === "http",
  });
  const accesses = useRouteAccesses({
    projectId,
    branch,
    folder: workflow.folder,
    enabled: open && keyed,
    bringsEngine: pieces.missing !== undefined,
  });
  const file = workflowPathOf(workflow);
  const takenBy = workflows.find((known) => known.slug === slug);
  const routeTakenBy =
    trigger === "http"
      ? workflows.find(
          (known) =>
            inApp(known.path) &&
            known.trigger.type === "http" &&
            known.trigger.method === method &&
            known.trigger.path !== undefined &&
            sameRoute(known.trigger.path, routePath),
        )
      : undefined;

  const takenPath = routeTakenBy?.trigger.type === "http" ? routeTakenBy.trigger.path : undefined;

  // Said under its field by `ScheduleFields`.
  const unscheduled =
    trigger === "cron" && nextStarts(cronOf(schedule), schedule.timezone) === undefined;

  // What the fields say wrong: once Créer was asked.
  const problem =
    trigger === "event" && event === undefined
      ? t("workflow.noEvent")
      : ((unscheduled ? undefined : checkNewWorkflow(workflow)) ??
        (takenBy ? t("workflow.slugTaken", { slug, path: takenBy.path }) : undefined) ??
        ((entries ?? []).some((entry) => entry.path === file) ||
        drafts.drafts.some((draft) => draft.path === file)
          ? t("workflow.fileExists", { file: fileName(file) })
          : undefined) ??
        (routeTakenBy
          ? t(takenPath === routePath ? "workflow.routeTaken" : "workflow.sameRoute", {
              route: `${method} ${routePath}`,
              owner: routeTakenBy.slug ?? routeTakenBy.path,
              path: takenPath,
            })
          : undefined) ??
        (controller && "refused" in controller ? controller.refused : undefined));

  const reset = () => {
    elementFolder.reset();
    setName("");
    setTypedSlug(undefined);
    setTrigger("http");
    setMethod("POST");
    setChosenStatus(undefined);
    setAccess("key");
    setRoles([]);
    setTypedPath(undefined);
    setEventName(undefined);
    setSchedule(defaultSchedule());
    setTried(false);
    setFailure(undefined);
    setApiName("API");
    setTypedApiFolder(undefined);
    setMaking(false);
  };

  const submit = async () => {
    setTried(true);
    setFailure(undefined);
    if (placeProblem !== undefined || problem !== undefined || modulePath === undefined) return;
    if (bringsApi && !newApi.success) return;
    if (unscheduled) return;
    setSending(true);
    try {
      if (bringsApi && newApi.success) {
        setMaking(true);
        try {
          await createApplication(projectId, newApi.data);
        } catch (error) {
          setMaking(false);
          setFailure(t("failed", { reason: refusalOf(error, apiFolder, branch).text }));
          return;
        }
        await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
        await queryClient.invalidateQueries({
          queryKey: getListDraftsQueryKey(projectId, { branch }),
        });
      }
      // First: the files of the element are written over what the piece brings.
      try {
        await pieces.add();
      } catch (error) {
        setFailure(t("failed", { reason: pieceRefusal(error) }));
        return;
      }
      // Read as it is now when none was seen: an API made a moment ago, by this window or by an
      // earlier try of it, was not there to be read, and its route would be public.
      const keyedNow =
        keyed ||
        (trigger === "http" &&
          (await readShown(projectId, branch, guardPathOf(workflow.folder)).then(
            (shown) => shown !== null && servesKey(shown.text),
          )));
      // Once the engine is there: one made before schedules would refuse the trigger.
      const scheduled =
        trigger === "cron" &&
        (await readShown(projectId, branch, ENGINE_REGISTRY_PATH).then(
          (shown) => shown !== null && servesSchedules(shown.text),
        ));
      const forUser = trigger === "http" && keyedNow && access === "user";
      const failed = forUser
        ? await addSignedInUsers({ projectId, branch, folder: workflow.folder }, queryClient)
        : undefined;
      if (failed !== undefined) {
        setFailure(failed);
        return;
      }
      // Read again as they are now, once what their panes save is saved: the module may have
      // changed since the window opened, and a save landing after would write over the new list.
      const moduleSettled = await settledFile(projectId, branch, modulePath);
      if ("failure" in moduleSettled) {
        setFailure(moduleSettled.failure);
        return;
      }
      const moduleNow = moduleSettled.shown;
      if (!moduleNow) {
        setFailure(t("gone", { path: modulePath }));
        return;
      }
      const place =
        trigger === "http" ? controllerFor({ path: modulePath, text: moduleNow.text }) : undefined;
      if (place && "refused" in place) {
        setFailure(place.refused);
        return;
      }
      const controllerSettled = place && (await settledFile(projectId, branch, place.path));
      if (controllerSettled && "failure" in controllerSettled) {
        setFailure(controllerSettled.failure);
        return;
      }
      const controllerNow = controllerSettled ? controllerSettled.shown : null;
      // Its route reads its name and documentation in its decorator where the project serves
      // `operationOf`; one made before it, or a decorator that does not read, gets none.
      const documented =
        place !== undefined &&
        (await readShown(projectId, branch, decoratorPathOf(workflow.folder)).then(
          (shown) => shown !== null && servesOperations(shown.text),
          () => false,
        ));
      const created = createWorkflow(
        workflow,
        { path: modulePath, text: moduleNow.text },
        place && { ...place, text: controllerNow?.text },
        { documented, keyed: keyedNow, scheduled, users: forUser },
      );
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      // A controller made here is written without a prefix: the one asked is put in its decorator.
      const prefix = route?.prefix?.trim().replaceAll(/^\/+|\/+$/g, "");
      if (prefix && place) {
        created.files = created.files.map((made) =>
          made.added && made.path === place.path
            ? {
                ...made,
                text: made.text.replace("@Controller()", `@Controller(${JSON.stringify(prefix)})`),
              }
            : made,
        );
      }
      const made = await missingRoles({ projectId, branch }, forUser ? roles : []);
      if ("failure" in made) {
        setFailure(made.failure);
        return;
      }
      const read = new Map([
        ...made.read,
        [modulePath, moduleNow],
        ...(place && controllerNow ? [[place.path, controllerNow] as const] : []),
      ]);
      // Formatted as the project formats its files, as a visual edit is.
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: [...created.files, ...made.files],
        read,
        queryClient,
      });
      await refreshRoles(queryClient, projectId, branch);
      reset();
      onCreated(created.files[0]!.path);
    } catch (error) {
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
      setMaking(false);
    }
  };

  // With no application at all, the window makes one: nothing to say of it.
  const folderError = useFolderError(
    {
      ...elementFolder,
      noApplication: elementFolder.noApplication && applications !== 0 && !bringsApi,
    },
    placeProblem,
  );
  // A slug taken is said under its field, once.
  const shown = folderError ?? (tried && !takenBy ? problem : undefined) ?? failure;
  return (
    <FolderElementDialog
      folder={folder}
      elementFolder={elementFolder}
      nameRef={nameRef}
      icon={route ? Globe : Workflow}
      title={route ? tEditor("flows.new.title") : t("workflow.title")}
      lead={route?.lead}
      className={
        route ? "flex w-[min(calc(100vw-2rem),40rem)] max-w-none flex-col gap-4 p-5" : undefined
      }
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      place={
        route && !bringsApi ? (
          <></>
        ) : bringsApi ? (
          <div className="grid grid-cols-2 items-start gap-x-3">
            <Field>
              <RequiredLabel htmlFor={ids.apiName}>{t("workflow.apiName")}</RequiredLabel>
              <Input
                id={ids.apiName}
                value={apiName}
                required
                autoComplete="off"
                aria-invalid={apiProblem("name") !== undefined}
                onChange={(changed) => setApiName(changed.target.value)}
              />
              {apiProblem("name") && <FieldError>{apiProblem("name")}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor={ids.apiFolder}>{t("workflow.apiFolder")}</FieldLabel>
              <Input
                id={ids.apiFolder}
                value={apiFolder}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={apiProblem("slug") !== undefined}
                onChange={(changed) => setTypedApiFolder(changed.target.value)}
              />
              {apiProblem("slug") && <FieldError>{apiProblem("slug")}</FieldError>}
            </Field>
          </div>
        ) : undefined
      }
      sending={sending}
      error={shown}
      disabled={takenBy !== undefined || placeProblem !== undefined || (!bringsApi && !module.data)}
      onSubmit={() => void submit()}
    >
      <div className={route ? "grid grid-cols-2 items-start gap-x-3" : "contents"}>
        <Field>
          <RequiredLabel htmlFor={ids.name}>{t("name")}</RequiredLabel>
          <Input
            id={ids.name}
            ref={nameRef}
            value={name}
            required
            autoComplete="off"
            placeholder={t("workflow.example")}
            onChange={(changed) => setName(changed.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.slug}>{t("slug")}</FieldLabel>
          <Input
            id={ids.slug}
            value={slug}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={takenBy !== undefined}
            onChange={(changed) => setTypedSlug(changed.target.value)}
          />
          {takenBy && (
            <FieldError>{t("workflow.slugOf", { file: fileName(takenBy.path) })}</FieldError>
          )}
        </Field>
      </div>
      {route && !bringsApi && <ElementFolderField folder={elementFolder} disabled={sending} />}
      {!route && (
        <div className="flex flex-col gap-2">
          {/* The group says its own name: this one is for the eye. */}
          <span aria-hidden className="text-sm font-medium">
            {t("workflow.trigger")}
          </span>
          <Segmented
            label={t("workflow.trigger")}
            value={trigger}
            options={[
              { value: "http", label: t("workflow.request"), icon: <Globe aria-hidden /> },
              { value: "event", label: t("workflow.event"), icon: <Zap aria-hidden /> },
              { value: "cron", label: t("workflow.scheduled"), icon: <Clock aria-hidden /> },
            ]}
            onChange={setTrigger}
          />
        </div>
      )}
      {trigger === "http" ? (
        // The answer beside the path: a row more, and the window went past a screen 800 px high,
        // which it does not scroll.
        <div className="grid grid-cols-[8rem_minmax(0,1fr)_10rem] gap-x-3 gap-y-4">
          <Field>
            <FieldLabel htmlFor={ids.method}>{t("workflow.method")}</FieldLabel>
            <Select
              id={ids.method}
              value={method}
              className="font-mono"
              onChange={(changed) => setMethod(changed.target.value as NewRouteMethod)}
            >
              {NEW_ROUTE_METHODS.map((each) => (
                <option key={each} value={each}>
                  {each}
                </option>
              ))}
            </Select>
          </Field>
          <Field>
            {route ? (
              <RequiredLabel htmlFor={ids.path}>{t("workflow.path")}</RequiredLabel>
            ) : (
              <FieldLabel htmlFor={ids.path}>{t("workflow.path")}</FieldLabel>
            )}
            <Input
              id={ids.path}
              value={routePath}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              onChange={(changed) => setTypedPath(changed.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.status}>{t("workflow.response")}</FieldLabel>
            <Select
              id={ids.status}
              value={String(status)}
              className="font-mono"
              onChange={(changed) =>
                setChosenStatus(Number(changed.target.value) as NewRouteStatus)
              }
            >
              {NEW_ROUTE_STATUSES.map((code) => (
                <option key={code} value={code}>
                  {code} {STATUS_NAMES[code]}
                </option>
              ))}
            </Select>
          </Field>
          {keyed && (
            <div className={cn("col-span-full", access === "user" && ACCESS_AND_ROLES)}>
              <Field>
                <div className="flex items-center gap-1">
                  <FieldLabel htmlFor={ids.access}>{t("workflow.access")}</FieldLabel>
                  {access === "key" && <RouteKeyHelp />}
                </div>
                <Select
                  id={ids.access}
                  value={access}
                  onChange={(changed) => setAccess(changed.target.value as NewRouteAccess)}
                >
                  {accesses.map((one) => (
                    <option key={one} value={one}>
                      {t(`workflow.accesses.${one}`)}
                    </option>
                  ))}
                </Select>
              </Field>
              {access === "user" && (
                <RolesField
                  projectId={projectId}
                  branch={branch}
                  value={roles}
                  onChange={setRoles}
                />
              )}
            </div>
          )}
        </div>
      ) : trigger === "cron" ? (
        <ScheduleFields value={schedule} onChange={setSchedule} refused={tried} />
      ) : (
        <Field>
          <FieldLabel htmlFor={ids.event}>{t("workflow.event")}</FieldLabel>
          <Combobox
            id={ids.event}
            value={event?.name ?? ""}
            mono
            disabled={events.length === 0}
            aria-describedby={event === undefined ? `${ids.event}-hint` : undefined}
            options={events.map((known) => ({ value: known.name }))}
            onValueChange={setEventName}
          />
          {/* Why none can be chosen. */}
          {event === undefined && (
            <FieldDescription id={`${ids.event}-hint`}>
              {index.data ? t("workflow.noEvents") : t("workflow.readingEvents")}
            </FieldDescription>
          )}
        </Field>
      )}
      {pieces.note}
    </FolderElementDialog>
  );
}
