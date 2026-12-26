import { Dialog } from "@base-ui/react/dialog";
import { pathParametersOf } from "@repo/element-index";
import type {
  ControllerEdit,
  Edit,
  IndexedTable,
  IndexedWorkflow,
  RouteColumn,
} from "@repo/element-index";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { Globe, Workflow } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";
import { ChoiceChips } from "#src/components/database/choice-chips";
import { saveCreation } from "#src/components/new-element";
import {
  ACCESS_AND_ROLES,
  addSignedInUsers,
  missingRoles,
  NoSignInNotice,
  refreshRoles,
  RolesField,
  useRouteAccesses,
} from "#src/components/signed-in-users";
import { Button } from "#src/components/ui/button";
import { Combobox } from "#src/components/ui/combobox";
import { DialogActions, DialogShell } from "#src/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { cn } from "#src/lib/utils";

/** Writes an edit of a controller; what refused it, in the language shown, or nothing. */
export type RouteEdit = (edit: Edit) => Promise<string | undefined>;

/** A route that runs a workflow that exists: what the window asks of it. */
export interface WorkflowLink {
  /** The file of the workflow. */
  path: string;
  method: (typeof METHODS)[number];
  route: string;
  status?: number;
  access: "public" | "key";
  summary?: string;
}

/** A path as typed, always with its bar first: `clients` is `/clients`. */
const slashed = (typed: string) => (typed === "" || typed.startsWith("/") ? typed : `/${typed}`);

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** The name the code gives a table: `export const clientsTable`. */
export const exportOf = (table: IndexedTable) => table.declaredAs ?? "";

/** What a route needs to know of the columns of a table: its key, its secret ones (never read nor written). */
export const columnsOf = (table: IndexedTable | undefined): RouteColumn[] | undefined =>
  table?.columns.map((column) => ({
    name: column.name,
    ...(column.primaryKey ? { primaryKey: true } : {}),
    ...(column.private ? { secret: true } : {}),
  }));

const tableOptions = (tables: readonly IndexedTable[]) =>
  tables
    .filter((table) => exportOf(table) !== "")
    .map((table) => ({
      value: exportOf(table),
      label: table.label ?? table.name ?? exportOf(table),
    }));

/** Shared by the dialogs: sends the edit, keeps the dialog open with the refusal when it fails. */
function useSend(onEdit: RouteEdit, close: () => void) {
  const [refused, setRefused] = useState<string>();
  const [sending, setSending] = useState(false);
  const send = async (event: FormEvent, edit: ControllerEdit) => {
    event.preventDefault();
    setSending(true);
    const why = await onEdit(edit);
    setSending(false);
    setRefused(why);
    if (why === undefined) close();
  };
  return { refused, sending, send, reset: () => setRefused(undefined), fail: setRefused };
}

const DOES = ["list", "read", "insert", "update", "delete", "crud", "empty"] as const;
type Does = (typeof DOES)[number];
/** The method each kind of route answers to, when it is the one kind. */
const METHOD_OF: Record<string, (typeof METHODS)[number]> = {
  list: "GET",
  read: "GET",
  insert: "POST",
  update: "PATCH",
  delete: "DELETE",
};

/** Where the controller is: what a route that asks for a signed-in user needs saved first. */
export type RouteUsers = {
  project: { id: string; slug: string };
  branch: string;
  folder: string;
  drafts: Drafts;
};

/**
 * What a route for a signed-in user needs in the project (the sign-in, the roles it names): saved
 * before the route is written. What failed, in the language shown, or nothing.
 */
export async function prepareSignedInUsers(
  users: RouteUsers,
  roles: string[],
  queryClient: QueryClient,
): Promise<string | undefined> {
  const failure = await addSignedInUsers(
    { projectId: users.project.id, branch: users.branch, folder: users.folder },
    queryClient,
  );
  if (failure) return failure;
  const made = await missingRoles({ projectId: users.project.id, branch: users.branch }, roles);
  if ("failure" in made) return made.failure;
  if (made.files.length > 0) {
    await saveCreation({
      projectId: users.project.id,
      branch: users.branch,
      drafts: users.drafts,
      files: made.files,
      read: new Map(made.read),
      queryClient,
    });
    await refreshRoles(queryClient, users.project.id, users.branch);
  }
  return undefined;
}

/**
 * « Nouvelle route »: a simple route, whose own code answers, or the way to a route with a workflow.
 * A simple route does one thing to a table (read rows, one row, add, change, delete: each is the
 * code a developer writes), all five of them, or is empty.
 */
export function NewRouteDialog({
  open,
  onOpenChange,
  tables,
  onEdit,
  onNewWorkflow,
  users,
  controller,
  workflows,
  onLinkWorkflow,
  onNewWorkflowHere,
  initialWorkflow = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tables: readonly IndexedTable[];
  onEdit: RouteEdit;
  /** Where the controller is, to offer a signed-in user and save what it needs. */
  users?: RouteUsers;
  /** Opens the creation of a workflow, for the route that needs one. */
  onNewWorkflow?: (() => void) | undefined;
  /** Asked first, where the route goes in one of several controllers (opened from a folder). */
  controller?: ReactNode;
  /** The workflows of the branch, which a route may run. */
  workflows?: readonly IndexedWorkflow[];
  /** With it, « Route avec workflow » stays in this window and links a workflow that exists. */
  onLinkWorkflow?: (link: WorkflowLink) => Promise<string | undefined>;
  /** « Nouveau workflow » of the link: the caller goes on in its own window, this one stays open. */
  onNewWorkflowHere?: () => void;
  /** Opens on « Route avec workflow ». */
  initialWorkflow?: boolean;
}) {
  const { t } = useTranslation("editor");
  const [withWorkflow, setWithWorkflow] = useState(initialWorkflow);
  const [linked, setLinked] = useState("");
  const [linkMethod, setLinkMethod] = useState<(typeof METHODS)[number]>("POST");
  const [linkPath, setLinkPath] = useState("");
  const [linkStatus, setLinkStatus] = useState(200);
  const [linkAccess, setLinkAccess] = useState<"public" | "key">("key");
  const [linkSummary, setLinkSummary] = useState("");
  const workflowId = useId();
  const ids = {
    method: useId(),
    path: useId(),
    table: useId(),
    summary: useId(),
    status: useId(),
    access: useId(),
  };
  const [does, setDoes] = useState<Does>("list");
  const [method, setMethod] = useState<(typeof METHODS)[number]>("GET");
  const [path, setPath] = useState("");
  const [table, setTable] = useState("");
  const [summary, setSummary] = useState("");
  // What the answer says, and who may call: what the kind of route does by itself until changed.
  const [status, setStatus] = useState<number>();
  const [access, setAccess] = useState<"public" | "key" | "user">();
  const [roles, setRoles] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const offered = useRouteAccesses({
    projectId: users?.project.id ?? "",
    branch: users?.branch ?? "",
    folder: users?.folder ?? "",
    enabled: open && users !== undefined,
  });
  const [preparing, setPreparing] = useState(false);
  const sender = useSend(onEdit, () => onOpenChange(false));
  const { refused, reset } = sender;
  const sending = sender.sending || preparing;
  const send = async (event: FormEvent, edit: ControllerEdit) => {
    if (users && edit.kind === "route-new" && edit.access === "user") {
      event.preventDefault();
      setPreparing(true);
      try {
        const failure = await prepareSignedInUsers(users, roles, queryClient);
        if (failure !== undefined) {
          sender.fail(failure);
          return;
        }
      } finally {
        setPreparing(false);
      }
    }
    return sender.send(event, edit);
  };
  const linkWorkflow = async (link: NonNullable<typeof onLinkWorkflow>) => {
    sender.reset();
    setPreparing(true);
    const why = await link({
      path: linked,
      method: linkMethod,
      route: linkPath.trim().replace(/^\//, ""),
      ...(linkStatus === (linkMethod === "POST" ? 201 : 200) ? {} : { status: linkStatus }),
      access: linkAccess,
      ...(linkSummary.trim() === "" ? {} : { summary: linkSummary }),
    });
    setPreparing(false);
    if (why === undefined) onOpenChange(false);
    else sender.fail(why);
  };
  const named = tables.find((each) => exportOf(each) === table);
  const base = path !== "" ? path : (named?.name ?? "");
  const needsTable = does !== "empty";
  // Stricter by default: the key of the API guards every route. Public is a choice, and the editor
  // refuses it on a table that holds secret columns.
  const chosen = access ?? "key";
  const columns = columnsOf(named);
  const said: Record<Does, string> = {
    list: t("flows.new.kinds.list"),
    read: t("flows.new.kinds.read"),
    insert: t("flows.new.kinds.insert"),
    update: t("flows.new.kinds.update"),
    delete: t("flows.new.kinds.delete"),
    crud: t("flows.new.kinds.crud"),
    empty: t("flows.new.kinds.empty"),
  };
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      placement="top"
      className="flex w-[min(calc(100vw-2rem),40rem)] max-w-none flex-col gap-4 p-5"
    >
      <Dialog.Title className="flex items-center gap-2 text-base font-semibold">
        <Globe aria-hidden className="size-4 text-muted-foreground" />
        {t("flows.new.title")}
      </Dialog.Title>
      <RouteKinds
        workflow={withWorkflow}
        workflowDisabled={!onNewWorkflow && !onLinkWorkflow}
        onChange={(next) => {
          if (next && !onLinkWorkflow) {
            onOpenChange(false);
            onNewWorkflow?.();
            return;
          }
          setWithWorkflow(next);
        }}
      />
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          if (withWorkflow && onLinkWorkflow) {
            event.preventDefault();
            void linkWorkflow(onLinkWorkflow);
            return;
          }
          void send(event, {
            kind: "route-new",
            method: does === "empty" ? method : (METHOD_OF[does] ?? "GET"),
            path: base.replace(/^\//, ""),
            ...(needsTable && table !== "" ? { table } : {}),
            ...(needsTable && columns ? { columns } : {}),
            ...(does === "crud" ? { crud: true } : {}),
            ...(does !== "crud" && does !== "empty" ? { does } : {}),
            ...(summary.trim() === "" ? {} : { summary }),
            ...(does !== "crud" && status !== undefined ? { status } : {}),
            ...(access !== undefined ? { access } : {}),
            ...(access === "user" && roles.length > 0 ? { roles } : {}),
          });
        }}
      >
        {controller}
        {withWorkflow && onLinkWorkflow ? (
          <LinkFields
            workflows={workflows ?? []}
            onNewWorkflow={onNewWorkflowHere ?? onNewWorkflow}
            close={onNewWorkflowHere ? () => undefined : () => onOpenChange(false)}
            ids={{
              workflow: workflowId,
              method: ids.method,
              path: ids.path,
              status: ids.status,
              access: ids.access,
              summary: ids.summary,
            }}
            value={{
              workflow: linked,
              method: linkMethod,
              path: linkPath,
              status: linkStatus,
              access: linkAccess,
              summary: linkSummary,
            }}
            onChange={{
              workflow: setLinked,
              method: setLinkMethod,
              path: setLinkPath,
              status: setLinkStatus,
              access: setLinkAccess,
              summary: setLinkSummary,
            }}
          />
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{t("flows.new.does")}</span>
              <ChoiceChips
                label={t("flows.new.does")}
                value={does}
                choices={DOES}
                said={(choice) => said[choice as Does]}
                onChange={(next) => {
                  if (next === "") return;
                  setDoes(next as Does);
                  setStatus(undefined);
                }}
              />
            </div>
            {needsTable && (
              <Field>
                <RequiredLabel htmlFor={ids.table}>{t("flows.new.table")}</RequiredLabel>
                <Combobox
                  id={ids.table}
                  options={tableOptions(tables)}
                  value={table}
                  onValueChange={(next) => {
                    setTable(next);
                  }}
                />
              </Field>
            )}
            <div
              className={cn(
                "grid gap-4",
                does === "crud"
                  ? "grid-cols-[8rem_minmax(0,1fr)]"
                  : "grid-cols-[8rem_minmax(0,1fr)_10rem]",
              )}
            >
              {does === "empty" ? (
                <Field>
                  <FieldLabel htmlFor={ids.method}>{t("flows.new.method")}</FieldLabel>
                  <Select
                    id={ids.method}
                    value={method}
                    onChange={(event) => setMethod(event.target.value as typeof method)}
                  >
                    {METHODS.map((each) => (
                      <option key={each} value={each}>
                        {each}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field>
                  <FieldLabel htmlFor={ids.method}>{t("flows.new.method")}</FieldLabel>
                  <Select id={ids.method} disabled value="fixed" onChange={() => undefined}>
                    <option value="fixed">{does === "crud" ? said.crud : METHOD_OF[does]}</option>
                  </Select>
                </Field>
              )}
              <Field>
                <RequiredLabel htmlFor={ids.path}>{t("flows.new.path")}</RequiredLabel>
                <Input
                  id={ids.path}
                  value={path}
                  placeholder={`/${named?.name ?? "clients"}`}
                  onChange={(event) => setPath(slashed(event.target.value))}
                  className="font-mono"
                />
              </Field>
              {does !== "crud" && (
                <Field>
                  <FieldLabel htmlFor={ids.status}>{t("flows.new.answer")}</FieldLabel>
                  <Select
                    id={ids.status}
                    value={status ?? (does === "insert" ? 201 : 200)}
                    onChange={(event) => setStatus(Number(event.target.value))}
                  >
                    <option value={200}>{t("flows.new.status.200")}</option>
                    <option value={201}>{t("flows.new.status.201")}</option>
                    <option value={202}>{t("flows.new.status.202")}</option>
                    <option value={204}>{t("flows.new.status.204")}</option>
                  </Select>
                </Field>
              )}
            </div>
            <div className="grid grid-cols-2 items-start gap-4">
              <Field>
                <FieldLabel htmlFor={ids.summary}>{t("flows.doc.summary")}</FieldLabel>
                <Input
                  id={ids.summary}
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                />
              </Field>
              <div className={cn(chosen === "user" && ACCESS_AND_ROLES)}>
                <Field>
                  <FieldLabel htmlFor={ids.access}>{t("flows.new.access")}</FieldLabel>
                  <Select
                    id={ids.access}
                    value={chosen}
                    onChange={(event) => {
                      setAccess(event.target.value as "public" | "key" | "user");
                    }}
                  >
                    <option value="public">{t("flows.new.accesses.public")}</option>
                    <option value="key">{t("flows.new.accesses.key")}</option>
                    {users && offered.includes("user") && (
                      <option value="user">{t("flows.new.accesses.user")}</option>
                    )}
                  </Select>
                </Field>
                {chosen === "user" && users && (
                  <RolesField
                    projectId={users.project.id}
                    branch={users.branch}
                    value={roles}
                    onChange={setRoles}
                  />
                )}
              </div>
            </div>
            {chosen === "user" && users && (
              <NoSignInNotice project={users.project} branch={users.branch} folder={users.folder} />
            )}
          </>
        )}
        {refused !== undefined && <FieldError>{refused}</FieldError>}
        <DialogActions className="mt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("flows.new.cancel")}
          </Button>
          <Button
            type="submit"
            disabled={
              sending ||
              (withWorkflow && onLinkWorkflow
                ? linked === "" || linkPath.trim() === ""
                : base === "" || (needsTable && table === ""))
            }
          >
            {t("flows.new.create")}
          </Button>
        </DialogActions>
      </form>
    </DialogShell>
  );
}

/** « Lire des lignes » added to a route: the table it answers with, and the order of its rows. */
export function ReadRowsDialog({
  open,
  onOpenChange,
  tables,
  route,
  onEdit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tables: readonly IndexedTable[];
  route: string;
  onEdit: RouteEdit;
}) {
  const { t } = useTranslation("editor");
  const ids = { table: useId(), order: useId() };
  const [table, setTable] = useState("");
  const [order, setOrder] = useState("");
  const { refused, sending, send, reset } = useSend(onEdit, () => onOpenChange(false));
  const chosen = tables.find((each) => exportOf(each) === table);
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      placement="top"
      className="flex w-[min(calc(100vw-2rem),32rem)] max-w-none flex-col gap-4 p-5"
    >
      <Dialog.Title className="text-base font-semibold">{t("flows.read.title")}</Dialog.Title>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) =>
          void send(event, {
            kind: "route-read",
            ...(columnsOf(chosen) ? { columns: columnsOf(chosen) } : {}),
            route,
            table,
            ...(order === "" ? {} : { orderBy: order }),
          })
        }
      >
        <Field>
          <RequiredLabel htmlFor={ids.table}>{t("flows.new.table")}</RequiredLabel>
          <Combobox
            id={ids.table}
            options={tableOptions(tables)}
            value={table}
            onValueChange={(next) => {
              setTable(next);
              setOrder("");
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.order}>{t("flows.read.order")}</FieldLabel>
          <Combobox
            id={ids.order}
            mono
            options={[
              { value: "", label: t("flows.read.noOrder") },
              ...(chosen?.columns ?? []).map((column) => ({ value: column.name })),
            ]}
            value={order}
            onValueChange={setOrder}
          />
        </Field>
        {refused !== undefined && <FieldError>{refused}</FieldError>}
        <DialogActions className="mt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("flows.new.cancel")}
          </Button>
          <Button type="submit" disabled={sending || table === ""}>
            {t("flows.read.add")}
          </Button>
        </DialogActions>
      </form>
    </DialogShell>
  );
}

/** Asks before a route is taken out of the controller. */
export function RemoveRouteDialog({
  open,
  onOpenChange,
  route,
  onEdit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  route: string;
  onEdit: RouteEdit;
}) {
  const { t } = useTranslation("editor");
  const { refused, sending, send, reset } = useSend(onEdit, () => onOpenChange(false));
  return (
    <DialogShell
      open={open}
      alert
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),28rem)] max-w-none flex-col gap-4 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        {t("flows.remove.title", { route })}
      </Dialog.Title>
      <p className="text-sm text-muted-foreground">{t("flows.remove.text")}</p>
      {refused !== undefined && <FieldError>{refused}</FieldError>}
      <form onSubmit={(event) => void send(event, { kind: "route-remove", route })}>
        <DialogActions className="mt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("flows.new.cancel")}
          </Button>
          <Button type="submit" variant="destructive" disabled={sending}>
            {t("flows.remove.confirm")}
          </Button>
        </DialogActions>
      </form>
    </DialogShell>
  );
}

/**
 * The two kinds of « Nouvelle route »: a simple route, or one that runs a workflow. Shared by the
 * window of a route and the one that makes the workflow, so that going from one to the other
 * changes what is below and nothing above.
 */
export function RouteKinds({
  workflow,
  workflowDisabled = false,
  onChange,
}: {
  workflow: boolean;
  workflowDisabled?: boolean;
  onChange: (workflow: boolean) => void;
}) {
  const { t } = useTranslation("editor");
  const card = (chosen: boolean, disabled: boolean, onClick: () => void, children: ReactNode) => (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={chosen}
      onClick={onClick}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border p-3 text-left outline-none hover:bg-accent focus-visible:inset-ring-2 focus-visible:inset-ring-ring disabled:opacity-50",
        chosen && "border-ring",
      )}
    >
      {children}
    </button>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {card(
        !workflow,
        false,
        () => onChange(false),
        <>
          <span className="flex items-center gap-2 text-sm font-medium">
            <Globe aria-hidden className="size-4" />
            {t("flows.new.simple")}
          </span>
          <span className="text-xs text-muted-foreground">{t("flows.new.simpleText")}</span>
        </>,
      )}
      {card(
        workflow,
        workflowDisabled,
        () => onChange(true),
        <>
          <span className="flex items-center gap-2 text-sm font-medium">
            <Workflow aria-hidden className="size-4" />
            {t("flows.new.withWorkflow")}
          </span>
          <span className="text-xs text-muted-foreground">{t("flows.new.withWorkflowText")}</span>
        </>,
      )}
    </div>
  );
}

/** The name of the module a workflow is in, as its folder says it: `orders` for `…/orders/workflows/x.workflow.ts`. */
const moduleNameOf = (path: string) => {
  const folders = path.split("/").slice(0, -1);
  if (folders.at(-1) === "workflows") folders.pop();
  return folders.at(-1) ?? "";
};

/** The choice of a route with a workflow: one that exists, or a new one. */
export function WorkflowChoice({
  value,
  onChange,
}: {
  value: "existing" | "new";
  onChange: (value: "existing" | "new") => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <Segmented
      fill
      label={t("flows.new.workflowChoice")}
      value={value}
      options={[
        { value: "existing", label: t("flows.new.workflowExisting") },
        { value: "new", label: t("flows.new.workflowNew") },
      ]}
      onChange={onChange}
    />
  );
}

/**
 * The part of « Nouvelle route » that links a workflow that exists: which one (with the route it
 * already has, if any), the method, the path and the answer of the new route, and who may call it.
 * « Nouveau workflow » goes to the creation of a workflow, as the route with a workflow always did.
 */
function LinkFields({
  workflows,
  onNewWorkflow,
  close,
  ids,
  value,
  onChange,
}: {
  workflows: readonly IndexedWorkflow[];
  onNewWorkflow: (() => void) | undefined;
  close: () => void;
  ids: {
    workflow: string;
    method: string;
    path: string;
    status: string;
    access: string;
    summary: string;
  };
  value: {
    workflow: string;
    method: (typeof METHODS)[number];
    path: string;
    status: number;
    access: "public" | "key";
    summary: string;
  };
  onChange: {
    workflow: (path: string) => void;
    method: (method: (typeof METHODS)[number]) => void;
    path: (path: string) => void;
    status: (status: number) => void;
    access: (access: "public" | "key") => void;
    summary: (summary: string) => void;
  };
}) {
  const { t } = useTranslation("editor");
  const routeOf = (workflow: IndexedWorkflow) =>
    workflow.trigger.type === "http" && workflow.trigger.path
      ? `${workflow.trigger.method ?? "POST"} ${workflow.trigger.path}`
      : undefined;
  const chosen = workflows.find((workflow) => workflow.path === value.workflow);
  const already = chosen ? routeOf(chosen) : undefined;
  const parameters = pathParametersOf(`/${value.path}`);
  return (
    <>
      {onNewWorkflow && (
        <WorkflowChoice
          value="existing"
          onChange={(next) => {
            if (next !== "new") return;
            close();
            onNewWorkflow();
          }}
        />
      )}
      <Field>
        <RequiredLabel htmlFor={ids.workflow}>{t("flows.new.workflow")}</RequiredLabel>
        <Combobox
          id={ids.workflow}
          options={workflows.map((workflow) => ({
            value: workflow.path,
            label: workflow.name ?? workflow.slug ?? workflow.path,
            hint: `${moduleNameOf(workflow.path)} · ${routeOf(workflow) ?? t(workflow.trigger.type === "cron" ? "flows.new.scheduled" : "flows.new.noRoute")}`,
          }))}
          value={value.workflow}
          placeholder={t("flows.new.searchWorkflow")}
          onValueChange={onChange.workflow}
        />
      </Field>
      {already !== undefined && (
        <Consequence tone="warning">{t("flows.new.alreadyRouted", { route: already })}</Consequence>
      )}
      {chosen?.input && chosen.input.fields.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border px-3 py-2.5">
          <span className="text-sm font-medium">{t("flows.new.inputs")}</span>
          <ul className="flex flex-col gap-0.5 text-xs">
            {chosen.input.fields
              .filter((field) => field.parent === undefined)
              .map((field) => (
                <li key={field.name} className="grid grid-cols-[minmax(0,12rem)_1fr] gap-3">
                  <span className="font-mono">{field.name}</span>
                  <span className="text-muted-foreground">
                    {parameters.includes(field.name)
                      ? t("flows.new.inputPath", { name: field.name })
                      : t(
                          value.method === "GET" || value.method === "DELETE"
                            ? "flows.new.inputQuery"
                            : "flows.new.inputBody",
                        )}
                  </span>
                </li>
              ))}
          </ul>
        </div>
      )}
      <div className="grid grid-cols-[8rem_minmax(0,1fr)_10rem] gap-4">
        <Field>
          <FieldLabel htmlFor={ids.method}>{t("flows.new.method")}</FieldLabel>
          <Select
            id={ids.method}
            value={value.method}
            onChange={(event) => onChange.method(event.target.value as typeof value.method)}
          >
            {METHODS.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </Select>
        </Field>
        <Field>
          <RequiredLabel htmlFor={ids.path}>{t("flows.new.path")}</RequiredLabel>
          <Input
            id={ids.path}
            className="font-mono"
            value={value.path}
            placeholder={`/${chosen?.slug ?? "checkout"}`}
            onChange={(event) => onChange.path(slashed(event.target.value))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.status}>{t("flows.new.answer")}</FieldLabel>
          <Select
            id={ids.status}
            value={value.status}
            onChange={(event) => onChange.status(Number(event.target.value))}
          >
            <option value={200}>{t("flows.new.status.200")}</option>
            <option value={201}>{t("flows.new.status.201")}</option>
            <option value={202}>{t("flows.new.status.202")}</option>
            <option value={204}>{t("flows.new.status.204")}</option>
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-2 items-start gap-4">
        <Field>
          <FieldLabel htmlFor={ids.summary}>{t("flows.doc.summary")}</FieldLabel>
          <Input
            id={ids.summary}
            value={value.summary}
            onChange={(event) => onChange.summary(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.access}>{t("flows.new.access")}</FieldLabel>
          <Select
            id={ids.access}
            value={value.access}
            onChange={(event) => onChange.access(event.target.value as "public" | "key")}
          >
            <option value="public">{t("flows.new.accesses.public")}</option>
            <option value="key">{t("flows.new.accesses.key")}</option>
          </Select>
        </Field>
      </div>
    </>
  );
}
