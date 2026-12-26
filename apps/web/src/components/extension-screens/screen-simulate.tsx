import { type ExtensionScreenComponent, sayIn } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useSimulateExtension } from "#src/api/generated/api";
import { Consequence } from "#src/components/confirmation";
import { documentQuery, MARKS, type Where } from "#src/components/extension-screens/document-field";
import { usePicked, usePickerRows } from "#src/components/extension-screens/screen-picked";
import { PickerView } from "#src/components/extension-screens/screen-picker";
import { ScenariosView } from "#src/components/extension-screens/screen-scenarios";
import { usePersonRows } from "#src/components/extension-screens/use-person-rows";
import { FormError } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { ToggleChip } from "#src/components/ui/toggle-chip";
import { Tooltip } from "#src/components/ui/tooltip";
import { isInstalled, readAt } from "#src/lib/extension-screens";
import { cn } from "#src/lib/utils";

type Source = NonNullable<Extract<ExtensionScreenComponent, { type: "simulate" }>["profiles"]>;
type Answer = "yes" | "no" | "depends";
type Scope = "group" | "own";
/** The names of the two pickers of `choose`: what is chosen is kept in the address, as a picker's. */
const PERSON = "simulate-person";
const GROUP = "simulate-group";
const ACTIONS = ["read", "create", "update", "delete"] as const;

/** The elements of a list of a document, possibly another extension's (only if it shares it). */
function useChoices(where: Where, source: Source | undefined) {
  const from = { ...where, extension: source?.extension ?? where.extension };
  const shared =
    source?.extension === undefined ||
    source.extension === where.extension ||
    where.documents
      .find((one) => one.extension === source.extension)
      ?.declarations.some((one) => one.file === source.document && one.shared);
  const read = useQuery({
    ...documentQuery(from, source?.document ?? ""),
    enabled: source !== undefined && shared === true,
  });
  const found = source && shared ? readAt(read.data?.value, source.path) : undefined;
  return (Array.isArray(found) ? found : []).flatMap((element) => {
    const value = source ? readAt(element, source.key) : undefined;
    const label = source ? readAt(element, source.title) : undefined;
    return typeof value === "string" && typeof label === "string" ? [{ value, label }] : [];
  });
}

/**
 * The mark of the scope that narrows a right, as in the table of rights (▲ the group, ■ their own
 * rows), said in words by its tooltip and its name: nothing is spelled out beside it.
 */
function ScopeMark({ scope, label }: { scope: Scope; label: string }) {
  return (
    <Tooltip content={label}>
      <span role="img" aria-label={label} className="inline-flex items-center">
        <span
          aria-hidden
          className={cn(
            "size-2 bg-status-waiting",
            MARKS[scope === "group" ? "triangle" : "square"],
          )}
        />
      </span>
    </Tooltip>
  );
}

function Verdict({
  answer,
  scope,
  action,
  label,
}: {
  answer: Answer;
  scope?: Scope | undefined;
  action: string;
  label: string;
}) {
  const { t } = useTranslation("screens");
  // Not settled by the role and the profiles: the scope that narrows the right says it, alone.
  if (answer === "depends" && scope) {
    return (
      <ScopeMark
        scope={scope}
        label={t("simulate.scoped", { action, scope: t(`simulate.scope.${scope}`) })}
      />
    );
  }
  return (
    <span aria-label={label} className={answer === "no" ? "text-muted-foreground" : ""}>
      {t(`simulate.verdict.${answer}`)}
    </span>
  );
}

/**
 * What a role and some profiles could do on Dev, counted there by the code of the extension
 * (ADR 0090): numbers only. It says which rules were counted, and gives up when Dev takes too long.
 */
export function SimulateView({
  component,
  where,
}: {
  component: Extract<ExtensionScreenComponent, { type: "simulate" }>;
  where: Where;
}) {
  const { t, i18n } = useTranslation("screens");
  const roles = useChoices(where, component.roles);
  const profiles = useChoices(where, component.profiles);
  const [role, setRole] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [typedPerson, setPerson] = useState("");
  // The counts are for a user, or for a group where an extension brings groups (`choose`), or for
  // the person the screen's picker holds, else the one typed here.
  const choose = component.choose;
  const withGroups = choose?.group !== undefined && isInstalled(where, choose.group.when);
  const [by, setBy] = useState<"person" | "group">("person");
  const [chosenPerson] = usePicked(choose ? PERSON : undefined);
  const [chosenGroup] = usePicked(withGroups ? GROUP : undefined);
  const [pickedPerson] = usePicked(component.personFrom);
  const looked = usePickerRows(component.personFrom);
  const lookup = choose ? choose.person.rows : looked;
  const person = choose
    ? by === "person"
      ? chosenPerson
      : ""
    : component.personFrom
      ? pickedPerson
      : typedPerson;
  const group = withGroups && by === "group" ? chosenGroup : "";
  const simulate = useSimulateExtension();
  // A replay has its own mutation: starting one on `simulate` would clear the result on screen.
  const replayer = useSimulateExtension();
  // With `roleFrom` / `profilesFrom`, the role and profiles are the person's own, read on Dev.
  const ownRole = usePersonRows(where, component.roleFrom, person);
  const ownProfiles = usePersonRows(where, component.profilesFrom, person);
  const ofPerson = component.roleFrom !== undefined || component.profilesFrom !== undefined;
  const chosen = component.roleFrom ? (ownRole.values[0] ?? "") : role || roles[0]?.value || "";
  const profilesNow = component.profilesFrom ? ownProfiles.values : picked;
  const result = simulate.data;
  // Likewise « Comes from »: only where the simulator says what gives each answer.
  const sourced = result?.rows.some((row) => row.from || row.refused?.length) ?? false;
  const nameOf = (id: string) =>
    id === "role"
      ? t("simulate.from.role")
      : (profiles.find((one) => one.value === id)?.label ?? id);
  const ask = (who: { role: string; profiles: string[]; person?: string }) =>
    replayer.mutateAsync({
      projectId: where.projectId,
      data: {
        branch: where.branch,
        extension: where.extension,
        role: who.role,
        profiles: who.profiles,
        ...(who.person === undefined ? {} : { person: who.person }),
      },
    });
  // The column exists only when the extension's simulator measures a cost.
  const costed = result?.rows.some((row) => row.cost !== undefined) ?? false;
  return (
    <section
      aria-label={sayIn(i18n.language, component.title, where.messages)}
      className="grid items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]"
    >
      <div className="flex flex-col gap-3 rounded-md border p-4">
        <h3 className="text-sm font-semibold">{t("simulate.who")}</h3>
        {choose && (
          <div className="flex flex-col gap-2">
            {withGroups && (
              <Segmented
                label={t("simulate.by.label")}
                size="sm"
                value={by}
                options={[
                  { value: "person", label: t("simulate.by.person") },
                  { value: "group", label: t("simulate.by.group") },
                ]}
                onChange={setBy}
              />
            )}
            {by === "group" && withGroups && choose.group ? (
              <PickerView
                key={GROUP}
                where={where}
                component={{
                  type: "picker",
                  name: GROUP,
                  label: choose.group.label,
                  rows: choose.group.rows,
                }}
              />
            ) : (
              <PickerView
                key={PERSON}
                where={where}
                component={{
                  type: "picker",
                  name: PERSON,
                  label: choose.person.label,
                  rows: choose.person.rows,
                }}
              />
            )}
          </div>
        )}
        {ofPerson && (
          <p className="text-sm text-muted-foreground">
            {person === ""
              ? t("simulate.pickPerson")
              : ownRole.failed || ownProfiles.failed
                ? t("simulate.readFailed")
                : ownRole.loading || ownProfiles.loading
                  ? t("simulate.reading")
                  : component.roleFrom && chosen === ""
                    ? t("simulate.noRole")
                    : t("simulate.ofPerson")}
          </p>
        )}
        {!component.roleFrom && (
          <label className="flex flex-col gap-1 text-sm text-muted-foreground">
            {t("simulate.role")}
            <Select value={chosen} onChange={(event) => setRole(event.target.value)}>
              {roles.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        {profiles.length > 0 && !component.profilesFrom && (
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            {t("simulate.profiles")}
            <div
              role="group"
              aria-label={t("simulate.profiles")}
              className="flex flex-wrap gap-1.5"
            >
              {profiles.map((one) => (
                <ToggleChip
                  key={one.value}
                  pressed={picked.includes(one.value)}
                  onPressedChange={(on) =>
                    setPicked(on ? [...picked, one.value] : picked.filter((x) => x !== one.value))
                  }
                >
                  {one.label}
                </ToggleChip>
              ))}
            </div>
          </div>
        )}
        {component.person && !component.personFrom && (
          <label className="flex flex-col gap-1 text-sm text-muted-foreground">
            {t("simulate.person")}
            <Input value={person} onChange={(e) => setPerson(e.target.value)} />
          </label>
        )}
        <Button
          disabled={
            chosen === "" ||
            (ofPerson && person === "") ||
            ownRole.loading ||
            ownProfiles.loading ||
            ownRole.failed ||
            ownProfiles.failed ||
            simulate.isPending
          }
          onClick={() =>
            simulate.mutate({
              projectId: where.projectId,
              data: {
                branch: where.branch,
                extension: where.extension,
                role: chosen,
                profiles: profilesNow,
                ...(person.trim() === "" ? {} : { person: person.trim() }),
                ...(group === "" ? {} : { group }),
              },
            })
          }
        >
          {t("simulate.run")}
        </Button>
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          <strong className="font-semibold text-foreground">{t("simulate.devData")}</strong>{" "}
          {t("simulate.readOnly")}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {simulate.isError && <FormError message={t("simulate.failed")} />}
        {!result && !simulate.isError && (
          <p className="rounded-md border p-4 text-sm text-muted-foreground">
            {t("simulate.empty")}
          </p>
        )}
        {result && (
          <>
            {result.tooLong ? (
              <Consequence tone="warning">{t("simulate.tooLong")}</Consequence>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-normal">{t("simulate.table")}</th>
                      {ACTIONS.map((action) => (
                        <th key={action} className="px-3 py-2 font-normal">
                          {t(`simulate.actions.${action}`)}
                        </th>
                      ))}
                      {sourced && (
                        <th className="px-3 py-2 font-normal">{t("simulate.from.title")}</th>
                      )}
                      {costed && (
                        <th className="px-3 py-2 font-normal">{t("simulate.cost.title")}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row) => (
                      <tr key={row.table} className="border-t">
                        <td className="px-3 py-2 font-mono">{row.table}</td>
                        {ACTIONS.map((action) => (
                          <td key={action} className="px-3 py-2">
                            {action === "read" ? (
                              <Reading row={row} />
                            ) : (
                              <Verdict
                                answer={row.actions[action]}
                                scope={row.scopes?.[action]}
                                action={t(`simulate.actions.${action}`)}
                                label={t(`simulate.answers.${row.actions[action]}`, {
                                  action: t(`simulate.actions.${action}`),
                                })}
                              />
                            )}
                          </td>
                        ))}
                        {sourced && (
                          <td className="px-3 py-2 text-xs">
                            {ACTIONS.flatMap((action) => {
                              const id = row.from?.[action];
                              return id === undefined
                                ? []
                                : [
                                    <span key={action} className="block whitespace-nowrap">
                                      {t("simulate.from.line", {
                                        action: t(`simulate.actions.${action}`),
                                        source: nameOf(id),
                                      })}
                                    </span>,
                                  ];
                            })}
                            {(row.refused?.length ?? 0) > 0 && (
                              <span className="block whitespace-nowrap text-status-waiting">
                                {t("simulate.from.refused", {
                                  actions: (row.refused ?? [])
                                    .map((action) => t(`simulate.actions.${action}`))
                                    .join(", "),
                                })}
                              </span>
                            )}
                          </td>
                        )}
                        {costed && (
                          <td className="px-3 py-2">{row.cost && <CostBadge cost={row.cost} />}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {component.scenarios && (
              <ScenariosView
                where={where}
                source={component.scenarios}
                lookup={lookup}
                who={{
                  role: chosen,
                  profiles: profilesNow,
                  ...(person.trim() === "" ? {} : { person: person.trim() }),
                }}
                result={result}
                run={ask}
              />
            )}
            {costed && !result.tooLong && (
              <p className="text-xs text-muted-foreground">{t("simulate.cost.note")}</p>
            )}
            <Consequence tone={result.draftChanges > 0 ? "warning" : "note"}>
              {/* One string: a `false` child would draw an empty second bullet (#1903). */}
              {result.draftChanges > 0
                ? `${t("simulate.rules")} ${t("simulate.drafts", { count: result.draftChanges })}`
                : t("simulate.rules")}
            </Consequence>
          </>
        )}
      </div>
    </section>
  );
}

/** « 12 sur 340 », and the words for a count the person decides or Dev could not finish. */
function Reading({
  row,
}: {
  row: {
    count: "exact" | "approximate" | "too-long" | "depends" | "at-most";
    visible: number | null;
    total: number | null;
    actions: { read: Answer };
    scopes?: { read?: Scope | undefined } | undefined;
  };
}) {
  const { t } = useTranslation("screens");
  if (row.count === "depends") {
    // Nobody chosen: the mark of the scope that narrows the read, then the rows there are.
    const scope = row.scopes?.read;
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {scope && (
          <ScopeMark
            scope={scope}
            label={t("simulate.scoped", {
              action: t("simulate.actions.read"),
              scope: t(`simulate.scope.${scope}`),
            })}
          />
        )}
        {row.total !== null && (
          <span>{t(scope ? "simulate.ofTotal" : "simulate.total", { total: row.total })}</span>
        )}
      </span>
    );
  }
  if (row.count === "at-most") {
    return (
      <span className="whitespace-nowrap">
        {t("simulate.atMost", { visible: row.visible, total: row.total })}
      </span>
    );
  }
  if (row.count === "too-long") return <span>{t("simulate.rowTooLong")}</span>;
  const said = t("simulate.visibleOfTotal", { visible: row.visible, total: row.total });
  return (
    <span className="whitespace-nowrap">{row.count === "approximate" ? `≈ ${said}` : said}</span>
  );
}

/** What a count cost, as the accepted mockup: « index ✓ 0,4 ms », or « sans index ⚠ 62 ms ». */
function CostBadge({ cost }: { cost: { index: "used" | "none" | "unknown"; ms: number } }) {
  const { t, i18n } = useTranslation("screens");
  const ms = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(cost.ms);
  return (
    <span
      className={
        cost.index === "none"
          ? "rounded border border-status-waiting px-1.5 py-0.5 text-xs whitespace-nowrap text-status-waiting"
          : cost.index === "used"
            ? "border-status-passed text-status-passed rounded border px-1.5 py-0.5 text-xs whitespace-nowrap"
            : "rounded border px-1.5 py-0.5 text-xs whitespace-nowrap text-muted-foreground"
      }
    >
      {t(`simulate.cost.${cost.index}`, { ms })}
    </span>
  );
}
