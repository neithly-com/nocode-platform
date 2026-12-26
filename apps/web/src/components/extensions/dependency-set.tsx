import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Ban, GitBranch, Link2, Puzzle, Sparkles } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  installExtension,
  useGetRepository,
  useListProjectExtensions,
} from "#src/api/generated/api";
import type {
  ExtensionItem,
  ExtensionPreview,
  Marketplace,
  Project,
} from "#src/api/generated/api.schemas";
import { DependencyList } from "#src/components/dependency-list";
import { detailColumn } from "#src/components/detail-layout";
import { Part } from "#src/components/extensions/extension-parts";
import { UnmaintainedMark, useListedById } from "#src/components/extensions/maintenance";
import { useServerMessages } from "#src/components/extensions/server-messages";
import { errorMessage, FormError } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { startBranchOf } from "#src/lib/editor/editor-branch";
import { extensionLink } from "#src/lib/links";

/**
 * What an extension brings with it and what stands in its way (ADR 0091): the extensions added
 * together, dependencies first; a capability the person has to give to one of several; an
 * incompatibility its author declared, passable when the extension is not a verified one; a
 * version the instance has to import before its files can be written.
 */
export function DependencySet({
  preview,
  use,
  onUse,
  allowDeclared,
  onAllowDeclared,
  stay,
  onStay,
}: {
  preview: ExtensionPreview;
  /** The person keeps the version in the project: nothing is written (mockup 5). */
  stay: boolean;
  onStay: (stay: boolean) => void;
  /** The extension chosen for each capability that needs the person to. */
  use: Record<string, string>;
  onUse: (use: Record<string, string>) => void;
  allowDeclared: boolean;
  onAllowDeclared: (allowed: boolean) => void;
}) {
  const { t, i18n } = useTranslation("extensions");
  const french = i18n.language.startsWith("fr");
  const namesByKey = new Map(preview.set.map((step) => [step.key, step.name]));
  const { nameOf: importedName } = useServerMessages();
  const nameOf = (key: string) => namesByKey.get(key) ?? importedName(key);
  const hasChoice = preview.choices.length > 0;
  const importable = preview.set.filter((step) => step.importFrom !== null);
  const followers = preview.set.filter((step) => step.follows.length > 0);
  // An update that leaves what others of the project expect (mockup 5, ADR 0091).
  const breaks =
    preview.installed !== null && (followers.length > 0 || preview.problems.length > 0);
  const worth =
    breaks ||
    preview.set.length > 1 ||
    hasChoice ||
    preview.declaredConflicts.length > 0 ||
    preview.satisfied.length > 0 ||
    preview.adaptations.length > 0;
  if (!worth) return null;
  return (
    <div className="flex flex-col gap-3 text-sm">
      {breaks && followers.length > 0 && (
        <div className="flex flex-col gap-2">
          <p
            role="status"
            className="rounded-lg border border-status-waiting/40 p-2.5 text-status-waiting"
          >
            {t("add.changesWhatIsExpected", {
              names: followers.map((step) => step.name).join(", "),
            })}
          </p>
          <fieldset className="flex flex-col gap-1.5 rounded-lg border p-2.5">
            <legend className="px-1 text-xs text-muted-foreground">{t("add.proposes")}</legend>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="update-choice"
                className="mt-1 accent-primary"
                checked={!stay}
                onChange={() => onStay(false)}
              />
              <span className="flex flex-col">
                <span>{t("add.updateTogether")}</span>
                <span className="text-xs text-muted-foreground">
                  {t("add.updateTogetherHint", {
                    names: preview.set
                      .filter((step) => step.action === "update" || step.follows.length > 0)
                      .map((step) => `${step.name} ${step.version}`)
                      .join(", "),
                  })}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="update-choice"
                className="mt-1 accent-primary"
                checked={stay}
                onChange={() => onStay(true)}
              />
              <span className="flex flex-col">
                <span>{t("add.stay", { version: preview.installed })}</span>
                <span className="text-xs text-muted-foreground">{t("add.stayHint")}</span>
              </span>
            </label>
          </fieldset>
        </div>
      )}
      {breaks && preview.problems.length > 0 && (
        <FormError
          className="rounded-lg border border-destructive/40 p-2.5"
          message={t("add.updateRefused", { version: preview.installed })}
        />
      )}
      {preview.set.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <p>{t("add.setCount", { count: preview.set.length })}</p>
          <ul className="flex flex-col gap-1 rounded-lg border p-2.5">
            {preview.set.map((step) => (
              <li key={step.key} className="flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  {step.follows.length > 0
                    ? t("add.setFollows", {
                        name: step.name,
                        version: step.version,
                        by: step.follows.map((key) => namesByKey.get(key) ?? key).join(", "),
                      })
                    : step.reason === "dependency"
                      ? t("add.setDependency", {
                          name: step.name,
                          version: step.version,
                          by: step.requiredBy.map((key) => namesByKey.get(key) ?? key).join(", "),
                        })
                      : t("add.setChosen", { name: step.name, version: step.version })}
                  <UnmaintainedMark id={step.id} />
                </span>
                <span className="text-xs text-muted-foreground">
                  {[
                    step.action === "keep" ? t("add.setKeep") : undefined,
                    step.action === "update" ? t("add.setUpdate") : undefined,
                    step.verified ? t("add.setVerified") : undefined,
                  ]
                    .filter((word) => word !== undefined)
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {preview.choices.map((choice) => (
        <fieldset key={choice.capability} className="flex flex-col gap-1.5 rounded-lg border p-2.5">
          <legend className="px-1 text-xs text-muted-foreground">
            {t("add.chooseTitle", { name: choice.capability })}
          </legend>
          <p>{t("add.choose", { capability: choice.capability })}</p>
          {choice.options.map((option) => (
            <label key={option.id} className="flex items-center gap-2">
              <input
                type="radio"
                name={`use-${choice.capability}`}
                className="accent-primary"
                checked={use[choice.capability] === option.id}
                onChange={() => onUse({ ...use, [choice.capability]: option.id })}
              />
              <span>
                {option.name} {option.version}
              </span>
              <span className="text-xs text-muted-foreground">
                {[
                  option.installed ? t("add.chooseInstalled") : undefined,
                  option.verified ? t("add.setVerified") : undefined,
                ]
                  .filter((word) => word !== undefined)
                  .join(" · ")}
              </span>
            </label>
          ))}
        </fieldset>
      ))}

      {preview.satisfied.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {preview.satisfied.map((each) => (
            <li key={each.capability}>
              {t("add.satisfied", {
                capability: each.capability,
                name: namesByKey.get(each.by) ?? each.by,
                version: each.version,
              })}
            </li>
          ))}
        </ul>
      )}

      {preview.declaredConflicts.map((conflict) => (
        <div
          key={`${conflict.by}-${conflict.against}`}
          role="alert"
          className="flex flex-col gap-1.5 rounded-lg border border-destructive/40 p-2.5"
        >
          <p className="text-destructive">
            {t("add.excludes", { by: conflict.by, against: conflict.against })}
          </p>
          <p>{french ? conflict.reason.fr : conflict.reason.en}</p>
          {conflict.overridable ? (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={allowDeclared}
                onChange={(event) => onAllowDeclared(event.target.checked)}
              />
              {t("add.excludesRead")}
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">{t("add.excludesBlocked")}</p>
          )}
        </div>
      ))}

      {preview.adaptations.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {preview.adaptations.map((each) => (
            <li key={`${each.extension}-${each.to}`}>
              {t("add.adapts", { extension: nameOf(each.extension), to: nameOf(each.to) })}
            </li>
          ))}
        </ul>
      )}

      {importable.map((step) => (
        <ImportStep key={step.key} step={step} />
      ))}
    </div>
  );
}

/** A version of the set the instance does not hold yet: imported from the registry, on a click. */
function ImportStep({ step }: { step: ExtensionPreview["set"][number] }) {
  const { t } = useTranslation("extensions");
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const from = step.importFrom;
  if (from === null) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border p-2.5">
      <p>{t("add.importNeeded", { name: step.name, version: step.version })}</p>
      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setFailure(undefined);
            try {
              await installExtension(from);
              await queryClient.invalidateQueries();
            } catch (error) {
              setFailure(
                t("add.importFailed", { name: step.name, reason: errorMessage(error as Error) }),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t("add.importing") : t("add.importAction", { name: step.name })}
        </Button>
      </div>
      <FormError message={failure} size="xs" />
    </div>
  );
}

type Listed = Marketplace["extensions"][number];

/**
 * What the project does with an extension: its entry in the lock of the branch the editor opens
 * on, the version the page is about, and the other extensions there that need it (by its id or by
 * what it gives).
 */
export function useProjectNeeds(
  extension: ExtensionItem | undefined,
  listed: Listed | undefined,
  project: Project | undefined,
) {
  const version = listed?.versions.find(
    (each) => each.version === (extension?.version ?? listed.offered ?? listed.latest),
  );
  const repository = useGetRepository(project?.id ?? "", {
    query: { enabled: project !== undefined, retry: false },
  });
  const workspace = repository.data?.workspace ?? null;
  const branch =
    project !== undefined && workspace !== null ? startBranchOf(project, workspace) : undefined;
  const there = useListProjectExtensions(
    project?.id ?? "",
    { branch: branch ?? "" },
    { query: { enabled: project !== undefined && branch !== undefined, retry: false } },
  );
  const id = extension?.id ?? listed?.id ?? "";
  const here = there.data?.extensions.find((each) => each.id === id);
  const others = there.data?.extensions.filter((each) => each.id !== id) ?? [];
  const provides = version?.provides ?? here?.provides ?? [];
  const givesOf = (provided: readonly string[]) => new Set(provided);
  const mine = givesOf(provides);
  // The extensions of the project that need this one, by its id or by what it gives.
  const neededBy = others.filter((other) =>
    other.requires.some(
      (each) =>
        each.extension === id || (each.capability !== undefined && mine.has(each.capability)),
    ),
  );
  return { id, version, here, provides, neededBy, others };
}

/**
 * The tab "Dependencies" of the page of an extension (ADR 0091): why it is in the project, what it
 * gives, what it needs, what it does not go with and what it adapts to, in one place. What the
 * version says comes from the registry; why it is there, from the lock of the branch the editor
 * opens on.
 */
export function DependenciesTab({
  extension,
  listed,
  project,
}: {
  extension: ExtensionItem | undefined;
  listed: Listed | undefined;
  project: Project | undefined;
}) {
  const { t, i18n } = useTranslation("extensions");
  const french = i18n.language.startsWith("fr");
  const { version, here, provides, neededBy, others } = useProjectNeeds(extension, listed, project);
  const navigate = useNavigate();
  const byId = useListedById();
  const requires = version?.requires ?? here?.requires ?? [];
  const conflicts = (version?.conflicts ?? []) as {
    extension?: string;
    capability?: string;
    range?: string;
    reason?: { en?: string; fr?: string };
  }[];
  const integrates = version?.integrates ?? [];
  const label = (each: Record<string, string>) =>
    each.extension !== undefined
      ? `${each.extension}${each.range ? ` ${each.range}` : ""}`
      : (each.capability ?? "");
  const empty = <p className="text-sm text-muted-foreground">{t("dependencies.none")}</p>;
  return (
    <div className={detailColumn}>
      {here !== undefined && (
        <Part title={t("dependencies.why")} icon={GitBranch}>
          {here.reason === "dependency" ? (
            <p className="text-sm">
              {t("dependencies.because", { names: neededBy.map((other) => other.id).join(", ") })}
            </p>
          ) : (
            <p className="text-sm">{t("dependencies.chosen")}</p>
          )}
        </Part>
      )}
      {neededBy.length > 0 && (
        <Part title={t("dependencies.neededBy")} icon={Link2}>
          <ul className="flex flex-col gap-1 text-sm">
            {neededBy.map((other) => (
              <li key={other.slug}>
                {other.id} <span className="text-muted-foreground">{other.version}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part title={t("dependencies.gives")} icon={Sparkles}>
        {provides.length === 0 ? (
          empty
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {provides.map((capability) => (
              <li key={capability}>
                <code className="font-mono text-xs">{capability}</code>
              </li>
            ))}
          </ul>
        )}
      </Part>
      <Part title={t("dependencies.needs")} icon={Link2}>
        {requires.length === 0 ? (
          empty
        ) : (
          <DependencyList
            label={t("dependencies.needs")}
            rows={requires.map((each) => {
              const id = each.extension;
              const there =
                id !== undefined
                  ? others.find((other) => other.id === id)
                  : others.find((other) => other.provides.includes(each.capability ?? ""));
              const item = id !== undefined ? byId.get(id.toLowerCase()) : undefined;
              return {
                name: item?.name ?? id ?? each.capability ?? "",
                ...(id !== undefined
                  ? { ...(item ? { note: id } : {}), mark: <UnmaintainedMark id={id} /> }
                  : {}),
                requested: each.range ?? "—",
                ...(there ? { installed: there.version } : {}),
                // Only what the project has or lacks is said: nothing without a project open.
                ...(project === undefined
                  ? {}
                  : {
                      state: there
                        ? { tone: "ok" as const, text: t("dependencies.present") }
                        : { tone: "warning" as const, text: t("dependencies.missing") },
                    }),
                ...(item
                  ? {
                      onOpen: () =>
                        void navigate(extensionLink(item.key, { project: project?.slug })),
                    }
                  : {}),
              };
            })}
          />
        )}
      </Part>
      <Part title={t("dependencies.conflicts")} icon={Ban}>
        {conflicts.length === 0 ? (
          empty
        ) : (
          <ul className="flex flex-col gap-1.5 text-sm">
            {conflicts.map((each, index) => (
              <li key={`${index}-${each.extension ?? each.capability}`}>
                <code className="font-mono text-xs">
                  {each.extension ?? each.capability}
                  {each.range ? ` ${each.range}` : ""}
                </code>
                {each.reason && (
                  <p className="text-xs text-muted-foreground">
                    {french ? each.reason.fr : each.reason.en}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Part>
      {integrates.length > 0 && (
        <Part title={t("dependencies.integrates")} icon={Puzzle}>
          <ul className="flex flex-col gap-1 text-sm">
            {integrates.map((each) => (
              <li key={label(each)}>
                <code className="font-mono text-xs">{label(each)}</code>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t("dependencies.integratesHint")}</p>
        </Part>
      )}
    </div>
  );
}
