import { Dialog } from "@base-ui/react/dialog";
import {
  changeStart,
  controllerOf,
  decoratorPathOf,
  ENGINE_REGISTRY_PATH,
  eventsOfApp,
  guardPathOf,
  type IndexedWorkflow,
  type NewTrigger,
  sameRoute,
  servesKey,
  servesOperations,
  servesSchedules,
} from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, Globe, Zap } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { discardDraft, getListDraftsQueryKey, getReadDraftQueryKey } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import {
  ConfirmActions,
  ConfirmHeading,
  Consequence,
  Consequences,
} from "#src/components/confirmation";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import {
  readShown,
  saveCreation,
  settledFile,
  type Shown,
  useNearestModule,
} from "#src/components/new-element";
import type { MakeWorkflowEdit } from "#src/components/organigram/workflow-settings";
import { repositoryRefusal } from "#src/components/repository-settings";
import { ScheduleFields } from "#src/components/schedule-fields";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { FieldError } from "#src/components/ui/field";
import { Segmented } from "#src/components/ui/segmented";
import { cronOf, defaultSchedule, nextStarts, type Schedule, scheduleOf } from "#src/lib/schedule";

type Kind = NewTrigger["type"];

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/**
 * What starts a workflow, chosen among the same three as at its creation (ADR 0077): a request,
 * an event or the clock, then when for the clock. The route is added to or taken off the
 * controller of its module, saved as a draft, and the workflow written as an edit of its pane.
 */
export function StartField({
  projectId,
  branch,
  drafts,
  workflow,
  locked,
  onEdit,
}: {
  projectId: string;
  branch: string;
  drafts: Drafts;
  workflow: IndexedWorkflow;
  locked: boolean;
  onEdit: MakeWorkflowEdit;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const { t: creating } = useTranslation("creating");
  const queryClient = useQueryClient();
  const id = useId();
  const folder = folderOf(workflow.path);
  const { app, modulePath } = useNearestModule({
    projectId,
    branch,
    folder,
    drafts,
    open: true,
    nothing: creating("workflow.nothing"),
  });
  const index = useIndexWithDrafts(projectId, branch, { enabled: true });
  const [asked, setAsked] = useState<NewTrigger>();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { trigger, declaredAs: className, slug } = workflow;
  const current: Kind | undefined =
    trigger.type === "http" || trigger.type === "event" || trigger.type === "cron"
      ? trigger.type
      : undefined;

  const written =
    trigger.type === "cron" && trigger.schedule !== undefined && trigger.timezone !== undefined
      ? scheduleOf(trigger.schedule, trigger.timezone)
      : undefined;
  // What the fields hold, taken again from the code when the code changes.
  const [held, setHeld] = useState<{ from: string; schedule: Schedule }>();
  const [refused, setRefused] = useState(false);
  const from = written ? `${cronOf(written)}|${written.timezone}` : "";
  const schedule = held?.from === from ? held.schedule : written;

  if (current === undefined || className === undefined || slug === undefined) return null;

  const elements = index.data?.elements ?? [];
  const inApp = (path: string) => app !== undefined && path.startsWith(`${app}/`);
  const events = eventsOfApp(elements, workflow.path);

  const apply = async (wanted: NewTrigger) => {
    if (modulePath === undefined) return creating("workflow.nothing");
    setSending(true);
    try {
      // As they are now, once what their panes save is saved.
      const own = await settledFile(projectId, branch, workflow.path);
      if ("failure" in own) return own.failure;
      if (!own.shown) return creating("gone", { path: workflow.path });
      const module = await settledFile(projectId, branch, modulePath);
      if ("failure" in module) return module.failure;
      if (!module.shown) return creating("gone", { path: modulePath });
      const place = controllerOf({ path: modulePath, text: module.shown.text });
      // A module with no place for a controller matters only where a route is written or taken.
      const needed = wanted.type === "http" || trigger.type === "http";
      if ("refused" in place && needed) return place.refused;
      const controller =
        "refused" in place ? undefined : await settledFile(projectId, branch, place.path);
      if (controller && "failure" in controller) return controller.failure;
      const served = controller?.shown ?? undefined;
      const reads = (path: string, serves: (text: string) => boolean) =>
        readShown(projectId, branch, path).then(
          (shown) => shown !== null && serves(shown.text),
          () => false,
        );
      const changed = changeStart({
        workflow: { path: workflow.path, text: own.shown.text },
        className,
        trigger: wanted,
        module: { path: modulePath, text: module.shown.text },
        controller: "refused" in place ? undefined : { ...place, text: served?.text },
        documented:
          wanted.type === "http" && (await reads(decoratorPathOf(folder), servesOperations)),
        // Read now, and a read that fails stops the change: a route written without the key of
        // its API would be open to all.
        keyed:
          wanted.type === "http" &&
          (await readShown(projectId, branch, guardPathOf(folder)).then(
            (shown) => shown !== null && servesKey(shown.text),
          )),
        scheduled: wanted.type === "cron" && (await reads(ENGINE_REGISTRY_PATH, servesSchedules)),
      });
      if ("refused" in changed) return changed.refused;
      const others = changed.files.filter((file) => file.path !== workflow.path);
      const read = new Map<string, Shown>([[modulePath, module.shown]]);
      if (served && !("refused" in place)) read.set(place.path, served);
      // The route first: should it not be saved, nothing has changed.
      if (others.length > 0) {
        await saveCreation({ projectId, branch, drafts, files: others, read, queryClient });
      }
      const why = await onEdit({ kind: "workflow-start", trigger: wanted });
      if (why !== undefined && others.length > 0) {
        // The workflow keeps its start: the files changed are given their text back.
        for (const file of others) {
          // A controller made for this change goes: left there, the next try would refuse it.
          if (file.added) {
            await discardDraft(projectId, { branch, path: file.path });
            queryClient.removeQueries({
              queryKey: getReadDraftQueryKey(projectId, { branch, path: file.path }),
            });
            await queryClient.invalidateQueries({
              queryKey: getListDraftsQueryKey(projectId, { branch }),
            });
            continue;
          }
          const before = read.get(file.path);
          const now = await settledFile(projectId, branch, file.path);
          if (!before || "failure" in now || !now.shown) continue;
          await saveCreation({
            projectId,
            branch,
            drafts,
            files: [{ path: file.path, text: before.text, added: false }],
            read: new Map([[file.path, now.shown]]),
            queryClient,
          });
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["route-access", projectId, branch] });
      return why;
    } catch (error) {
      return creating("failed", { reason: repositoryRefusal(error) });
    } finally {
      setSending(false);
    }
  };

  const run = async (wanted: NewTrigger) => {
    setFailure(undefined);
    setFailure(await apply(wanted));
  };

  const choose = (kind: Kind) => {
    setFailure(undefined);
    if (kind === current) return;
    let wanted: NewTrigger;
    if (kind === "cron") {
      const first = defaultSchedule();
      wanted = { type: "cron", schedule: cronOf(first), timezone: first.timezone };
    } else if (kind === "http") {
      const path = `/${slug}`;
      const owner = elements.find(
        (known) =>
          known.kind === "workflow" &&
          inApp(known.path) &&
          known.trigger.type === "http" &&
          known.trigger.method === "POST" &&
          known.trigger.path !== undefined &&
          sameRoute(known.trigger.path, path),
      );
      if (owner?.kind === "workflow") {
        setFailure(
          creating("workflow.routeTaken", {
            route: `POST ${path}`,
            owner: owner.slug ?? owner.path,
          }),
        );
        return;
      }
      wanted = { type: "http", method: "POST", path, access: "key" };
    } else {
      const event = events[0];
      if (!event) {
        setFailure(creating("workflow.noEvents"));
        return;
      }
      wanted = { type: "event", event };
    }
    // Asked when something is lost: a route others call, or an input the code reads.
    if (trigger.type === "cron") void run(wanted);
    else setAsked(wanted);
  };

  const commit = (next: Schedule) => {
    const expression = cronOf(next);
    const readable = nextStarts(expression, next.timezone) !== undefined;
    setRefused(!readable);
    if (
      !readable ||
      (trigger.type === "cron" &&
        expression === trigger.schedule &&
        next.timezone === trigger.timezone)
    ) {
      return;
    }
    void run({ type: "cron", schedule: expression, timezone: next.timezone });
  };

  const disabled = locked || sending;
  const route = trigger.type === "http" ? `${trigger.method} ${trigger.path}` : "";
  const event = trigger.type === "event" ? (trigger.event ?? "") : "";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span id={id} className="text-xs font-medium text-muted-foreground">
          {t("workflow.startedBy")}
        </span>
        <Segmented
          label={t("workflow.startedBy")}
          value={current}
          disabled={disabled}
          options={[
            { value: "http", label: creating("workflow.request"), icon: <Globe aria-hidden /> },
            { value: "event", label: creating("workflow.event"), icon: <Zap aria-hidden /> },
            { value: "cron", label: creating("workflow.scheduled"), icon: <Clock aria-hidden /> },
          ]}
          onChange={choose}
        />
        <FieldError className="text-xs">{failure}</FieldError>
      </div>
      {schedule && (
        <fieldset
          disabled={disabled}
          className="contents"
          // What is typed is written once its field is left, or on Enter.
          onBlur={() => held?.from === from && commit(held.schedule)}
          onKeyDown={(pressed) => {
            if (pressed.key === "Enter" && held?.from === from) commit(held.schedule);
          }}
        >
          <ScheduleFields
            value={schedule}
            refused={refused}
            onChange={(next) => {
              setHeld({ from, schedule: next });
              // A choice in a list is written at once.
              if (next.time === schedule.time && next.expression === schedule.expression) {
                commit(next);
              }
            }}
          />
        </fieldset>
      )}
      {current === "cron" && !written && (
        <p className="text-xs text-muted-foreground">{t("start.inCode")}</p>
      )}
      {current === "cron" && <p className="text-xs text-muted-foreground">{t("start.noInput")}</p>}
      <DialogShell
        open={asked !== undefined}
        onOpenChange={(open) => !open && setAsked(undefined)}
        className="flex w-[min(calc(100vw-2rem),30rem)] max-w-none flex-col gap-3 p-5"
      >
        {asked && (
          <>
            <ConfirmHeading
              risk="warning"
              title={t(`start.confirmTitle.${asked.type}`, { name: slug })}
            />
            <Consequences>
              <Consequence tone="warning">
                {trigger.type === "http"
                  ? asked.type === "event"
                    ? t("start.losesRouteForEvent", { route, event: asked.event.name })
                    : t("start.losesRoute", { route })
                  : t("start.losesEvent", { event })}
              </Consequence>
            </Consequences>
            <ConfirmActions>
              <Dialog.Close render={<Button variant="ghost" />}>
                {t("common:actions.cancel")}
              </Dialog.Close>
              <Button
                onClick={() => {
                  setAsked(undefined);
                  void run(asked);
                }}
              >
                {t("start.change")}
              </Button>
            </ConfirmActions>
          </>
        )}
      </DialogShell>
    </div>
  );
}
