import { servesFeature } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListJobsQueryKey,
  getReadDevQueryKey,
  useReadEnvironmentHealth,
  startMigrations,
  useTryMigrations,
} from "#src/api/generated/api";
import type { Environment } from "#src/api/generated/api.schemas";
import {
  ConfirmActions,
  ConfirmHeading,
  Consequence,
  Consequences,
} from "#src/components/confirmation";
import { FormError } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import {
  actionsOf,
  type Action,
  type Choice,
  type ColumnBlocker,
  defaultChoice,
  fixesOf,
  isColumn,
  keyOf,
  type MigrationBlocker,
  summaryOf,
  valueProblem,
} from "#src/components/migration-fix/fix-choices";
import { FixValueField } from "#src/components/migration-fix/fix-value-field";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Select } from "#src/components/ui/select";
import { TypeBadge } from "#src/components/ui/type-badge";
import { WritersOnly } from "#src/components/writers-only";
import { duplicateRowsLink, type EnvironmentPlace } from "#src/lib/links";

/** The name of a migration, as its folder says it. */
const nameOf = (path: string) => path.split("/").at(-2) ?? path;

/**
 * The page a refused migration leads to (the mockup « Fix the migration »): every column Dev would
 * refuse, found by trying the migrations on its rows, and for each what to do. Nothing is applied:
 * the choices are written on the branch, which is then merged.
 */
export function FixMigration({
  place,
  environment,
  branch,
}: {
  place: EnvironmentPlace;
  environment: Environment;
  branch: string;
}) {
  const { t } = useTranslation(["fixMigration", "common"]);
  const queryClient = useQueryClient();
  const router = useRouter();
  // Read each time: the rows, or a deploy, change what Dev refuses.
  const trial = useTryMigrations(
    place.projectId,
    { branch },
    { query: { staleTime: 0, gcTime: 0, retry: false } },
  );
  // Revision 29 answers the filter that opens the rows: an older project keeps the count, and no link.
  const health = useReadEnvironmentHealth(place.projectId, place.environmentId, {
    query: { retry: false },
  });
  const opensRows = (health.data?.applications ?? []).some(
    (application) =>
      application.state === "up" &&
      application.features !== undefined &&
      servesFeature({ features: application.features }, "rows.duplicates"),
  );
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [sending, setSending] = useState<"fix" | "undo">();
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The branch Dev runs: what is written on it needs no merge, the deploy follows the commit.
  const merged = branch === (environment.branch ?? "dev");
  const context = merged ? "merged" : undefined;

  // Where the person came from: the merge window, a page of the editor.
  const back = () => router.history.back();
  const send = async (kind: "fix" | "undo", fixes: ReturnType<typeof fixesOf>) => {
    setSending(kind);
    setFailure(undefined);
    try {
      await startMigrations(place.projectId, {
        branch,
        fix: { fixes, undoAll: kind === "undo" },
      });
      setSaved(true);
      setConfirming(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(place.projectId) }),
        queryClient.invalidateQueries({
          queryKey: getReadDevQueryKey(place.projectId, environment.id),
        }),
      ]);
    } catch (error) {
      const why = repositoryRefusal(error);
      setFailure(kind === "undo" ? t("undoAll.failed", { why }) : t("saveFailed", { why }));
      setConfirming(false);
    } finally {
      setSending(undefined);
    }
  };

  if (trial.data === undefined) {
    return trial.isError ? (
      <LoadError onRetry={() => void trial.refetch()}>
        {t("loadFailed", { why: repositoryRefusal(trial.error) })}
      </LoadError>
    ) : (
      <Loading>{t("loading", { environment: environment.name })}</Loading>
    );
  }
  const { pending, heldBy } = trial.data;
  const state = trial.data.trial;
  const blockers = state.state === "blocked" ? state.blockers : [];
  const columns = blockers.filter(isColumn);
  const others = blockers.filter((one) => !isColumn(one));
  const choiceOf = (blocker: ColumnBlocker) =>
    choices.get(keyOf(blocker)) ?? defaultChoice(blocker);
  const change = (blocker: ColumnBlocker, next: Partial<Choice>) =>
    setChoices((previous) =>
      new Map(previous).set(keyOf(blocker), { ...choiceOf(blocker), ...next }),
    );
  const problems = columns.filter((blocker) => {
    const choice = choiceOf(blocker);
    return choice.action === "value" && valueProblem(blocker, choice.value) !== undefined;
  });
  const summary = summaryOf(columns, choices);
  const losesRows = columns.some(
    (blocker) => blocker.kind === "reference" && choiceOf(blocker).action === "optional",
  );
  const writesSql = summary.values > 0 || losesRows;
  const canSave = !saved && sending === undefined && others.length === 0 && problems.length === 0;
  const canUndo = !saved && sending === undefined && heldBy === null && pending.length > 0;

  const tables = Map.groupBy(columns, (blocker) => blocker.table);
  const title = t("title", { names: pending.map(nameOf).join(", ") });

  return (
    <>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={back}
          className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" /> {t("back")}
        </button>
        <h2 className="text-xl font-semibold">{title}</h2>
      </div>
      {saved && (
        <p role="status" className="rounded-lg border bg-card p-3 text-sm">
          {t("saved", { branch, environment: environment.name, context })}
        </p>
      )}
      {heldBy !== null && (
        <p role="alert" className="border-warning/40 bg-warning/10 rounded-lg border p-3 text-sm">
          {t("heldBy", { environment: heldBy })}
        </p>
      )}
      {state.state === "untried" && (
        <div
          role="status"
          className="flex flex-col items-start gap-3 rounded-lg border p-3 text-sm"
        >
          <p>{t(`untried.${state.reason}`, { migration: nameOf(state.migration) })}</p>
          {(state.reason === "busy" || state.reason === "too_long") && (
            <Button variant="outline" onClick={() => void trial.refetch()}>
              {t("tryAgain")}
            </Button>
          )}
        </div>
      )}
      {(state.state === "none" || state.state === "passed") && (
        <div role="status" className="rounded-lg border p-3 text-sm">
          <p className="font-medium">{t("none.title")}</p>
          <p className="text-muted-foreground">{t("none.body")}</p>
        </div>
      )}
      {state.state === "blocked" && (
        <>
          <p className="text-sm text-muted-foreground">
            {t(columns.length === 0 ? "introStatement" : "intro", {
              context,
              count: columns.length,
              tables: t("tablesCount", { count: tables.size }),
              environment: environment.name,
              branch,
            })}
          </p>
          {others.length > 0 && (
            <div role="alert" className="flex flex-col gap-1 rounded-lg border p-3 text-sm">
              <p>{t("other")}</p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {others.map((one: MigrationBlocker, place) => (
                  <li key={place}>
                    {t("problem.other", { message: one.kind === "other" ? one.message : "" })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {columns.length > 0 && (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[44rem] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-normal">{t("columns.column")}</th>
                    <th className="px-3 py-2 font-normal">{t("columns.problem")}</th>
                    <th className="w-56 px-3 py-2 font-normal">{t("columns.action")}</th>
                    <th className="w-60 px-3 py-2 font-normal">{t("columns.value")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...tables].map(([table, rows]) => (
                    <Fragment key={table}>
                      <tr className="border-b bg-muted/30">
                        <th
                          scope="colgroup"
                          colSpan={4}
                          className="px-3 py-1.5 text-left text-xs font-normal"
                        >
                          <span className="font-mono font-semibold">{table}</span>
                          <span className="text-muted-foreground">
                            {" · "}
                            {t("tableRows", { count: rows[0]!.tableRows })}
                          </span>
                        </th>
                      </tr>
                      {rows.map((blocker) => {
                        const choice = choiceOf(blocker);
                        const wrong =
                          choice.action === "value" &&
                          valueProblem(blocker, choice.value) !== undefined;
                        return (
                          <tr key={keyOf(blocker)} className="border-b last:border-b-0">
                            <td className="px-3 py-2">
                              <span className="flex items-center gap-2">
                                <span className="font-mono text-xs font-medium">
                                  {blocker.column}
                                </span>
                                {blocker.kind === "duplicate" ? (
                                  <span className="rounded border px-1.5 text-xs text-muted-foreground">
                                    {t("uniqueBadge")}
                                  </span>
                                ) : (
                                  <TypeBadge type={blocker.type} />
                                )}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">
                              {blocker.kind === "duplicate"
                                ? t(
                                    blocker.ignoreCase
                                      ? "problem.duplicateCase"
                                      : "problem.duplicate",
                                    {
                                      count: blocker.rows,
                                    },
                                  )
                                : t(`problem.${blocker.kind}`, {
                                    count: blocker.rows,
                                    type: blocker.type,
                                  })}
                            </td>
                            <td className="px-3 py-2">
                              <Select
                                aria-label={t("action.label", { column: blocker.column })}
                                wrapperClassName="w-full"
                                value={choice.action}
                                disabled={saved || actionsOf(blocker).length === 1}
                                onChange={(event) =>
                                  change(blocker, { action: event.target.value as Action })
                                }
                              >
                                {actionsOf(blocker).map((action) => (
                                  <option key={action} value={action}>
                                    {t(`action.${action}`)}
                                  </option>
                                ))}
                              </Select>
                            </td>
                            <td className="px-3 py-2">
                              {choice.action === "value" && blocker.kind !== "duplicate" ? (
                                <FixValueField
                                  blocker={blocker}
                                  value={choice.value}
                                  invalid={wrong}
                                  onChange={(value) => change(blocker, { value })}
                                />
                              ) : (
                                <span className="flex flex-col gap-1 text-muted-foreground">
                                  {blocker.kind === "duplicate" && opensRows && (
                                    <Link
                                      {...duplicateRowsLink(
                                        place,
                                        blocker.table,
                                        blocker.columns,
                                        blocker.ignoreCase === true,
                                      )}
                                      className="w-fit text-foreground underline underline-offset-2"
                                    >
                                      {t("viewRows")}
                                    </Link>
                                  )}
                                  {choice.action === "undo"
                                    ? t(
                                        blocker.kind === "duplicate"
                                          ? "effect.uniqueUndone"
                                          : "effect.undone",
                                      )
                                    : blocker.kind === "reference" && blocker.rows > 0
                                      ? t("effect.optionalLoses", {
                                          count: blocker.rows,
                                          column: blocker.column,
                                        })
                                      : t("effect.optionalEmpty")}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {writesSql && <p className="text-sm text-muted-foreground">{t("elsewhere")}</p>}
          {problems.length > 0 && (
            <FormError
              message={t("invalid", { why: problems.map((one) => one.column).join(", ") })}
            />
          )}
        </>
      )}
      {failure !== undefined && <FormError message={failure} />}
      <div className="sticky bottom-0 -mx-1 mt-auto flex flex-wrap items-center gap-3 border-t bg-background px-1 py-3">
        {state.state === "blocked" && columns.length > 0 && (
          <p className="mr-auto text-sm text-muted-foreground">
            {t("summary", { ...summary, branch, context })}
          </p>
        )}
        <span className="ml-auto flex items-center gap-2">
          <Button variant="ghost" onClick={back}>
            {t("cancel")}
          </Button>
          <WritersOnly>
            {(state.state === "blocked" || state.state === "untried") && (
              <Button variant="outline" disabled={!canUndo} onClick={() => setConfirming(true)}>
                {t("undoMigration")}
              </Button>
            )}
            {state.state === "blocked" && columns.length > 0 && (
              <Button
                disabled={!canSave}
                onClick={() => void send("fix", fixesOf(columns, choices))}
              >
                {sending === "fix" ? t("saving") : t("save")}
              </Button>
            )}
          </WritersOnly>
        </span>
      </div>
      <DialogShell
        alert
        open={confirming}
        onOpenChange={(next) => {
          if (sending === undefined) setConfirming(next);
        }}
        className="flex w-[min(calc(100vw-2rem),32rem)] flex-col gap-4 p-5"
      >
        <ConfirmHeading title={t("undoAll.title")} risk="warning" />
        <Consequences>
          <Consequence tone="lost" title={t("undoAll.lostTitle")}>
            {t("undoAll.lost", { branch })}
          </Consequence>
          <Consequence tone="kept" title={t("undoAll.keptTitle")}>
            {[t("undoAll.keptChanges"), t("undoAll.keptTables"), t("undoAll.keptRows")]}
          </Consequence>
        </Consequences>
        <ConfirmActions>
          <Button
            variant="ghost"
            disabled={sending !== undefined}
            onClick={() => setConfirming(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={sending !== undefined}
            onClick={() => void send("undo", [])}
          >
            {sending === "undo" ? t("saving") : t("undoAll.confirm")}
          </Button>
        </ConfirmActions>
      </DialogShell>
    </>
  );
}
