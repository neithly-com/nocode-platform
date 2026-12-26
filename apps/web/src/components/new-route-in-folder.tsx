import {
  applyChanges,
  controllerPlaceOf,
  controllersOf,
  createController,
  decoratorPathOf,
  editWorkflow,
  guardPathOf,
  type IndexedTable,
  type IndexedWorkflow,
  type NewRouteStatus,
  routeToWorkflow,
  servesKey,
  servesOperations,
} from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import {
  readShown,
  saveCreation,
  settledFile,
  useNearestModule,
} from "#src/components/new-element";
import { NewWorkflowDialog } from "#src/components/new-workflow-dialog";
import { repositoryRefusal } from "#src/components/repository-refusal";
import {
  NewRouteDialog,
  type RouteEdit,
  RouteKinds,
  type WorkflowLink,
  WorkflowChoice,
} from "#src/components/route-dialogs";
import { Combobox } from "#src/components/ui/combobox";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { fileName, folderOf } from "#src/lib/editor/files";

/** The choice of the field that makes a controller instead of picking one. */
const NEW_CONTROLLER = "\u0000new";

/** The name of a controller as typed: `catalog`, `catalog.controller` or `catalog.controller.ts`. */
const nameOfController = (typed: string) => typed.trim().replace(/(\.controller)?(\.ts)?$/, "");

/**
 * « Nouvelle route » from a folder (the « + » menu, the right click of a folder): the window of a
 * route, with the controller it goes in asked first. The controllers are those of the module that
 * lists the folder, as a new workflow finds its own; the route is written in the one chosen, as a
 * draft, as the editor writes it in a controller that is open.
 */
export function NewRouteInFolderDialog({
  project,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  project: { id: string; slug: string };
  branch: string;
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Written: the path of the controller. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  const controllerId = useId();
  const index = useIndexWithDrafts(project.id, branch, { enabled: open });
  const elements = index.data?.elements ?? [];
  // The folder of a controller to make: that of the click, which it may change.
  const [typedFolder, setTypedFolder] = useState<string>();
  const where = typedFolder ?? folder;
  const nearest = useNearestModule({
    projectId: project.id,
    branch,
    folder: where,
    drafts,
    open,
    nothing: t("flows.new.noModule"),
  });
  const module = nearest.module.data;
  // A controller goes beside the module that lists it, not in the folder of a workflow below it.
  const controllerFolder =
    typedFolder ?? (nearest.modulePath ? folderOf(nearest.modulePath) : folder);
  const found =
    module && nearest.modulePath
      ? controllersOf({ path: nearest.modulePath, text: module.text })
      : undefined;
  // One to create (the module lists none) is a later step: nothing is offered to write in yet.
  const controllers = Array.isArray(found) ? found.filter((place) => place.listed) : [];
  // Why there is nothing to choose, said under the field, not only once Create is pressed.
  const problem =
    nearest.placeProblem ?? (found && !Array.isArray(found) ? found.refused : undefined);
  const [newWorkflow, setNewWorkflow] = useState(false);
  const [back, setBack] = useState(false);
  const [backKey, setBackKey] = useState(0);
  const [picked, setPicked] = useState<string>();
  const [newName, setNewName] = useState("");
  const [prefix, setPrefix] = useState("");
  // A folder whose module lists no controller has nothing to pick: one is made.
  const making = picked === NEW_CONTROLLER || (picked === undefined && controllers.length === 0);
  const chosen = making
    ? undefined
    : (controllers.find((place) => place.path === picked) ?? controllers[0]);
  const nameId = useId();
  const prefixId = useId();
  const folderId = useId();

  const onEdit: RouteEdit = async (edit) => {
    if (making) return makeController(edit);
    if (!chosen) return t("flows.new.noController");
    try {
      const settled = await settledFile(project.id, branch, chosen.path);
      if ("failure" in settled) return settled.failure;
      if (!settled.shown) return t("flows.new.noController");
      const done = editWorkflow(chosen.path, settled.shown.text, edit, elements);
      if ("refused" in done) return done.refused;
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: [
          {
            path: chosen.path,
            text: applyChanges(settled.shown.text, done.changes),
            added: false,
          },
        ],
        read: new Map([[chosen.path, settled.shown]]),
        queryClient,
      });
      onCreated(chosen.path);
      return undefined;
    } catch (error) {
      return repositoryRefusal(error);
    }
  };

  /** A controller made, listed in its module, with the route in it: two files, as one draft each. */
  const makeController: RouteEdit = async (edit) => {
    const place = controllerPlaceOf(controllerFolder, nameOfController(newName));
    if (!place) return t("flows.new.controllerNameMissing");
    if (!module || !nearest.modulePath) return problem ?? t("flows.new.noController");
    try {
      const [settledModule, settledOwn] = await Promise.all([
        settledFile(project.id, branch, nearest.modulePath),
        settledFile(project.id, branch, place.path),
      ]);
      if ("failure" in settledModule) return settledModule.failure;
      if ("failure" in settledOwn) return settledOwn.failure;
      if (!settledModule.shown) return t("flows.new.noController");
      if (settledOwn.shown) return t("flows.new.controllerExists", { path: place.path });
      const made = createController(
        { path: nearest.modulePath, text: settledModule.shown.text },
        place,
        prefix,
      );
      if ("refused" in made) return made.refused;
      const done = editWorkflow(place.path, made.controller.text, edit, elements);
      if ("refused" in done) return done.refused;
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: [
          { path: nearest.modulePath, text: made.moduleText, added: false },
          { ...made.controller, text: applyChanges(made.controller.text, done.changes) },
        ],
        read: new Map([[nearest.modulePath, settledModule.shown]]),
        queryClient,
      });
      onCreated(place.path);
      return undefined;
    } catch (error) {
      return repositoryRefusal(error);
    }
  };

  /** A route that runs a workflow that exists, in the controller chosen or made. */
  const linkWorkflow = async (link: WorkflowLink) => {
    const place = making ? controllerPlaceOf(controllerFolder, nameOfController(newName)) : chosen;
    if (!place) return making ? t("flows.new.controllerNameMissing") : t("flows.new.noController");
    if (!module || !nearest.modulePath) return problem ?? t("flows.new.noController");
    const modulePath = nearest.modulePath;
    try {
      const [settledModule, settledOwn, documented, keyed] = await Promise.all([
        settledFile(project.id, branch, modulePath),
        settledFile(project.id, branch, place.path),
        readShown(project.id, branch, decoratorPathOf(where)).then(
          (shown) => shown !== null && servesOperations(shown.text),
          () => false,
        ),
        readShown(project.id, branch, guardPathOf(where)).then(
          (shown) => shown !== null && servesKey(shown.text),
        ),
      ]);
      if ("failure" in settledModule) return settledModule.failure;
      if ("failure" in settledOwn) return settledOwn.failure;
      if (!settledModule.shown) return t("flows.new.noController");
      let moduleText = settledModule.shown.text;
      let controllerText = settledOwn.shown?.text;
      if (making) {
        if (controllerText !== undefined)
          return t("flows.new.controllerExists", { path: place.path });
        const made = createController({ path: modulePath, text: moduleText }, place, prefix);
        if ("refused" in made) return made.refused;
        moduleText = made.moduleText;
        controllerText = made.controller.text;
      } else if (controllerText === undefined) {
        return t("flows.new.noController");
      }
      const done = routeToWorkflow(
        {
          path: link.path,
          method: link.method,
          route: `/${link.route}`,
          access: link.access,
          ...(link.status === undefined ? {} : { status: link.status as NewRouteStatus }),
          ...(link.summary === undefined ? {} : { summary: link.summary }),
        },
        { path: modulePath, text: moduleText },
        { ...place, listed: true, text: controllerText },
        { documented, keyed },
      );
      if ("refused" in done) return done.refused;
      const read = new Map([[modulePath, settledModule.shown]]);
      if (settledOwn.shown) read.set(place.path, settledOwn.shown);
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: [
          ...(moduleText === settledModule.shown.text
            ? []
            : [{ path: modulePath, text: moduleText, added: false }]),
          done.controller,
        ],
        read,
        queryClient,
      });
      onCreated(place.path);
      return undefined;
    } catch (error) {
      return repositoryRefusal(error);
    }
  };

  const controllerField = (
    <Field>
      <RequiredLabel htmlFor={controllerId}>{t("flows.new.controller")}</RequiredLabel>
      <Combobox
        id={controllerId}
        mono
        options={[
          ...controllers.map((place) => ({
            value: place.path,
            label: fileName(place.path),
            fieldLabel: `${fileName(place.path)} · ${folderOf(place.path)}`,
            hint: folderOf(place.path),
          })),
          { value: NEW_CONTROLLER, label: t("flows.new.newController"), icon: <Plus /> },
        ]}
        value={making ? NEW_CONTROLLER : (chosen?.path ?? "")}
        onValueChange={setPicked}
      />
      {problem && <FieldError>{problem}</FieldError>}
      {making && (
        <div className="mt-3 grid grid-cols-2 gap-3 rounded-lg border border-dashed p-3">
          <Field>
            <RequiredLabel htmlFor={nameId}>{t("flows.new.controllerName")}</RequiredLabel>
            <Input
              id={nameId}
              className="font-mono"
              value={newName}
              placeholder="catalog.controller.ts"
              onChange={(event) => setNewName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={prefixId}>{t("flows.new.controllerPrefix")}</FieldLabel>
            <Input
              id={prefixId}
              className="font-mono"
              value={prefix}
              placeholder="/catalog"
              onChange={(event) => setPrefix(event.target.value)}
            />
          </Field>
          <Field className="col-span-2">
            <RequiredLabel htmlFor={folderId}>{t("flows.new.controllerFolder")}</RequiredLabel>
            <Input
              id={folderId}
              className="font-mono"
              value={controllerFolder}
              onChange={(event) => setTypedFolder(event.target.value)}
            />
          </Field>
        </div>
      )}
    </Field>
  );
  const backToRoute = (workflow: boolean) => {
    setNewWorkflow(false);
    setBack(workflow);
    setBackKey((key) => key + 1);
  };

  return (
    <>
      <NewRouteDialog
        key={backKey}
        workflows={elements.filter(
          (element): element is IndexedWorkflow => element.kind === "workflow",
        )}
        onLinkWorkflow={linkWorkflow}
        open={open && !newWorkflow}
        onOpenChange={onOpenChange}
        tables={elements.filter((element): element is IndexedTable => element.kind === "table")}
        onEdit={onEdit}
        users={{ project, branch, folder, drafts }}
        controller={controllerField}
        onNewWorkflowHere={() => setNewWorkflow(true)}
        initialWorkflow={back}
      />
      {open && newWorkflow && (
        <NewWorkflowDialog
          projectId={project.id}
          branch={branch}
          folder={where}
          drafts={drafts}
          open
          onOpenChange={(next) => {
            if (!next) setNewWorkflow(false);
            onOpenChange(next);
          }}
          onCreated={onCreated}
          route={{
            prefix: making ? prefix : undefined,
            lead: (
              <>
                <RouteKinds workflow onChange={(workflow) => !workflow && backToRoute(false)} />
                {controllerField}
                <WorkflowChoice
                  value="new"
                  onChange={(next) => next === "existing" && backToRoute(true)}
                />
              </>
            ),
            controller: (moduleFile) => {
              if (making) {
                return (
                  controllerPlaceOf(controllerFolder, nameOfController(newName)) ?? {
                    refused: t("flows.new.controllerNameMissing"),
                  }
                );
              }
              const listed = controllersOf(moduleFile);
              if (!Array.isArray(listed)) return listed;
              return (
                listed.find((place) => place.path === chosen?.path) ?? {
                  refused: t("flows.new.noController"),
                }
              );
            },
          }}
        />
      )}
    </>
  );
}
