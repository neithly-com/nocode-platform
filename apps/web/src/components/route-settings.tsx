import type { CodeFlow } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panel } from "#src/components/panel";
import {
  prepareSignedInUsers,
  type RouteEdit,
  type RouteUsers,
} from "#src/components/route-dialogs";
import {
  ACCESS_AND_ROLES,
  NoSignInNotice,
  RolesField,
  useRouteAccesses,
} from "#src/components/signed-in-users";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { WritersOnly } from "#src/components/writers-only";
import { cn } from "#src/lib/utils";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const STATUSES = [200, 201, 202, 204] as const;
type Access = "public" | "key" | "user";

/**
 * The Settings tab of a simple route: what it says of itself that is not its code (its address,
 * who may call it, the status of its answer), written in its controller as the other tabs write
 * theirs, and its removal. A reader sees the values and changes none.
 */
export function RouteSettings({
  flow,
  onEdit,
  onRemove,
  users,
}: {
  flow: CodeFlow;
  /** Absent for a reader of the project. */
  onEdit: RouteEdit | undefined;
  onRemove: () => void;
  users?: RouteUsers | undefined;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  const ids = { method: useId(), path: useId(), access: useId(), status: useId() };
  const trigger = flow.trigger;
  const method = trigger.type === "http" ? (trigger.method ?? "GET") : "GET";
  const path = trigger.type === "http" ? (trigger.path ?? "") : "";
  const [typed, setTyped] = useState(path);
  const [refused, setRefused] = useState<{ field: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const access: Access = flow.access ?? "public";
  const offered = useRouteAccesses({
    projectId: users?.project.id ?? "",
    branch: users?.branch ?? "",
    folder: users?.folder ?? "",
    enabled: users !== undefined && onEdit !== undefined,
  });
  const roles = flow.roles ?? [];

  const write = async (
    field: string,
    change: Record<string, unknown>,
    before?: () => Promise<string | undefined>,
  ) => {
    if (!onEdit || busy) return;
    setBusy(true);
    setRefused(undefined);
    try {
      const failure =
        (await before?.()) ?? (await onEdit({ kind: "route-set", route: flow.name, ...change }));
      if (failure !== undefined) setRefused({ field, text: failure });
    } finally {
      setBusy(false);
    }
  };
  const chooseUser = (next: string[]) =>
    write(
      "access",
      { access: "user", roles: next },
      users ? () => prepareSignedInUsers(users, next, queryClient) : undefined,
    );
  const said = (field: string) =>
    refused?.field === field ? <FieldError>{refused.text}</FieldError> : null;
  const statuses = STATUSES.includes(flow.status as (typeof STATUSES)[number])
    ? STATUSES
    : [...STATUSES, flow.status ?? 200].sort((a, b) => a - b);

  return (
    <div className="h-full overflow-auto p-5" data-scroll="">
      <div className="mx-auto flex max-w-[720px] flex-col gap-4">
        <Panel title={t("flows.settings.address")} level={3}>
          <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 p-4">
            <Field>
              <FieldLabel htmlFor={ids.method}>{t("flows.new.method")}</FieldLabel>
              <Select
                id={ids.method}
                value={method}
                disabled={!onEdit || busy}
                onChange={(event) => void write("method", { method: event.target.value })}
              >
                {METHODS.map((each) => (
                  <option key={each} value={each}>
                    {each}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor={ids.path}>{t("flows.new.path")}</FieldLabel>
              <Input
                id={ids.path}
                value={typed}
                className="font-mono"
                disabled={!onEdit || busy}
                onChange={(event) => setTyped(event.target.value)}
                onBlur={() => {
                  if (typed !== path) void write("path", { path: typed });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </Field>
            <div className="col-span-2 empty:hidden">{said("method") ?? said("path")}</div>
          </div>
        </Panel>
        <Panel title={t("flows.settings.access")} level={3}>
          <div className="flex flex-col gap-3 p-4">
            <div className={cn(access === "user" && ACCESS_AND_ROLES)}>
              <Field>
                <FieldLabel htmlFor={ids.access}>{t("flows.new.access")}</FieldLabel>
                <Select
                  id={ids.access}
                  value={access}
                  disabled={!onEdit || busy}
                  onChange={(event) => {
                    const next = event.target.value as Access;
                    if (next === "user") void chooseUser(roles);
                    else void write("access", { access: next });
                  }}
                >
                  <option value="public">{t("flows.new.accesses.public")}</option>
                  <option value="key">{t("flows.new.accesses.key")}</option>
                  {(access === "user" || (users && offered.includes("user"))) && (
                    <option value="user">{t("flows.new.accesses.user")}</option>
                  )}
                </Select>
              </Field>
              {access === "user" && users && (
                <RolesField
                  projectId={users.project.id}
                  branch={users.branch}
                  value={roles}
                  disabled={!onEdit || busy}
                  onChange={(next) => void chooseUser(next)}
                />
              )}
            </div>
            {said("access")}
            {access === "user" && users && (
              <NoSignInNotice project={users.project} branch={users.branch} folder={users.folder} />
            )}
          </div>
        </Panel>
        <Panel title={t("flows.settings.answer")} level={3}>
          <div className="flex flex-col gap-3 p-4">
            <Field>
              <FieldLabel htmlFor={ids.status}>{t("flows.new.answer")}</FieldLabel>
              <Select
                id={ids.status}
                value={flow.status ?? 200}
                disabled={!onEdit || busy}
                onChange={(event) => void write("status", { status: Number(event.target.value) })}
              >
                {statuses.map((each) => (
                  <option key={each} value={each}>
                    {t(`flows.new.status.${each}`, { defaultValue: String(each) })}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-xs text-muted-foreground">{t("flows.settings.answerRead")}</p>
            {said("status")}
          </div>
        </Panel>
        <WritersOnly>
          <section className="flex items-center justify-between gap-3 rounded-xl border border-destructive/40 p-4">
            <div className="flex min-w-0 flex-col">
              <h3 className="text-sm font-semibold">{t("flows.settings.remove")}</h3>
              <p className="text-xs text-muted-foreground">{t("flows.settings.removeText")}</p>
            </div>
            <IconButton label={t("flows.remove.open")} onClick={onRemove}>
              <Trash2 aria-hidden className="size-4 text-destructive" />
            </IconButton>
          </section>
        </WritersOnly>
      </div>
    </div>
  );
}
