import { Dialog } from "@base-ui/react/dialog";
import type { ControllerEdit, Edit, IndexedTable, RouteColumn } from "@repo/element-index";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { Globe, Workflow } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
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
import { Select } from "#src/components/ui/select";
import { cn } from "#src/lib/utils";

/** Writes an edit of a controller; what refused it, in the language shown, or nothing. */
export type RouteEdit = (edit: Edit) => Promise<string | undefined>;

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
}) {
  const { t } = useTranslation("editor");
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
      <div className="grid grid-cols-2 gap-3">
        <div
          aria-current="true"
          className="flex flex-col gap-1.5 rounded-lg border border-ring p-3 text-left"
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <Globe aria-hidden className="size-4" />
            {t("flows.new.simple")}
          </span>
          <span className="text-xs text-muted-foreground">{t("flows.new.simpleText")}</span>
        </div>
        <button
          type="button"
          disabled={!onNewWorkflow}
          onClick={() => {
            onOpenChange(false);
            onNewWorkflow?.();
          }}
          className="flex flex-col gap-1.5 rounded-lg border p-3 text-left outline-none hover:bg-accent focus-visible:inset-ring-2 focus-visible:inset-ring-ring disabled:opacity-50"
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <Workflow aria-hidden className="size-4" />
            {t("flows.new.withWorkflow")}
          </span>
          <span className="text-xs text-muted-foreground">{t("flows.new.withWorkflowText")}</span>
        </button>
      </div>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) =>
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
          })
        }
      >
        {controller}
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
              <FieldLabel>{t("flows.new.method")}</FieldLabel>
              <span className="flex h-9 items-center font-mono text-sm text-muted-foreground">
                {does === "crud" ? said.crud : METHOD_OF[does]}
              </span>
            </Field>
          )}
          <Field>
            <RequiredLabel htmlFor={ids.path}>{t("flows.new.path")}</RequiredLabel>
            <Input
              id={ids.path}
              value={path}
              placeholder={named?.name ?? "clients"}
              onChange={(event) => setPath(event.target.value)}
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
        {refused !== undefined && <FieldError>{refused}</FieldError>}
        <DialogActions className="mt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("flows.new.cancel")}
          </Button>
          <Button type="submit" disabled={sending || base === "" || (needsTable && table === "")}>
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
