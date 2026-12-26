import { Dialog } from "@base-ui/react/dialog";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { setProjectExtensionOverrides } from "#src/api/generated/api";
import type {
  AddedExtension,
  ExtensionItem,
  Project,
  ProjectExtensionsExtensionsItem,
} from "#src/api/generated/api.schemas";
import { useServerMessages } from "#src/components/extensions/server-messages";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { useOverflowing } from "#src/lib/use-overflowing";
import { cn } from "#src/lib/utils";

type Override = ProjectExtensionsExtensionsItem["overrides"][string];
/** A route as the form holds it: texts, empty for "as the module says". */
type Row = { path: string; access: string; requests: string; seconds: string };

const rowOf = (override: Override | undefined): Row => ({
  path: override?.path ?? "",
  access:
    override?.access === undefined
      ? ""
      : typeof override.access === "string"
        ? override.access
        : `role:${override.access.role}`,
  requests: override?.rateLimit ? String(override.rateLimit.requests) : "",
  seconds: override?.rateLimit ? String(override.rateLimit.seconds) : "",
});

function overrideOf(row: Row): Override {
  const override: Override = {};
  if (row.path.trim() !== "") override.path = row.path.trim();
  if (row.access.startsWith("role:")) override.access = { role: row.access.slice(5) };
  else if (row.access !== "") override.access = row.access as "public" | "key" | "user";
  if (row.requests !== "" && row.seconds !== "") {
    override.rateLimit = { requests: Number(row.requests), seconds: Number(row.seconds) };
  }
  return override;
}

/**
 * The routes of a module on a branch, each with what the person changed (ADR 0051): its path, who
 * may call it, its rate limit. Blank, a field keeps what the module says. Saved on a branch of
 * its own, in `neithly-studio.extensions.json` only, so that an update of the module keeps them.
 */
export function RouteOverridesForm({
  extension,
  project,
  branch,
  installed,
  onSaved,
  onBack,
}: {
  extension: ExtensionItem;
  project: Project;
  branch: string;
  installed: ProjectExtensionsExtensionsItem;
  onSaved: (result: AddedExtension) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const id = useId();
  const scroller = useRef<HTMLUListElement>(null);
  const overflowing = useOverflowing(scroller);
  const { refusal } = useServerMessages();
  const keyOf = (route: { method: string; path: string }) => `${route.method} ${route.path}`;
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(
      installed.routes.map((route) => [keyOf(route), rowOf(installed.overrides[keyOf(route)])]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const change = (key: string, field: keyof Row, value: string) =>
    setRows((now) => ({ ...now, [key]: { ...now[key]!, [field]: value } }));

  const save = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      const overrides = Object.fromEntries(
        Object.entries(rows)
          .map(([key, row]) => [key, overrideOf(row)] as const)
          .filter(([, override]) => Object.keys(override).length > 0),
      );
      onSaved(await setProjectExtensionOverrides(project.id, extension.id, { branch, overrides }));
    } catch (error) {
      const reason = refusal(error, extension.name) ?? repositoryRefusal(error as Error);
      setFailure(t("routes.failed", { reason }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("routes.hint")}</p>
      <ul
        ref={scroller}
        className={cn(
          "-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1",
          overflowing && "pr-3",
        )}
        data-scroll=""
      >
        {installed.routes.map((route, index) => {
          const key = keyOf(route);
          const row = rows[key]!;
          const at = `${id}-${index}`;
          return (
            <li key={key} className="flex flex-col gap-2 rounded-lg border p-2.5">
              <p className="font-mono text-xs font-medium">{key}</p>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
                <label htmlFor={`${at}-path`}>{t("routes.path")}</label>
                <Input
                  id={`${at}-path`}
                  value={row.path}
                  placeholder={route.path}
                  disabled={busy}
                  className="font-mono"
                  onChange={(event) => change(key, "path", event.target.value)}
                />
                <label htmlFor={`${at}-access`}>{t("routes.access")}</label>
                <Select
                  id={`${at}-access`}
                  value={row.access}
                  disabled={busy}
                  onChange={(event) => change(key, "access", event.target.value)}
                >
                  <option value="">{t("routes.accessOwn")}</option>
                  <option value="public">{t("routes.accessPublic")}</option>
                  <option value="key">{t("routes.accessKey")}</option>
                  <option value="user">{t("routes.accessUser")}</option>
                  {row.access.startsWith("role:") && (
                    <option value={row.access}>{row.access.slice(5)}</option>
                  )}
                </Select>
                <span>{t("routes.rateLimit")}</span>
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={t("routes.requests", { route: key })}
                    inputMode="numeric"
                    value={row.requests}
                    disabled={busy}
                    className="w-20"
                    onChange={(event) =>
                      change(key, "requests", event.target.value.replace(/\D/g, ""))
                    }
                  />
                  <span className="text-muted-foreground">{t("routes.per")}</span>
                  <Input
                    aria-label={t("routes.seconds", { route: key })}
                    inputMode="numeric"
                    value={row.seconds}
                    disabled={busy}
                    className="w-20"
                    onChange={(event) =>
                      change(key, "seconds", event.target.value.replace(/\D/g, ""))
                    }
                  />
                  <span className="text-muted-foreground">{t("routes.secondsUnit")}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {failure !== undefined && <FormError message={failure} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
          {t("remove.back")}
        </Button>
        <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
          {t("common:actions.cancel")}
        </Dialog.Close>
        <Button type="submit" disabled={busy}>
          {busy ? t("routes.busy") : t("routes.confirm")}
        </Button>
      </div>
    </form>
  );
}
