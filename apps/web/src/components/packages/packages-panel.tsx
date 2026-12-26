import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getPopularPackagesQueryOptions,
  getSearchPackagesQueryOptions,
} from "#src/api/generated/api";
import type {
  PopularPackages200HitsItem as PopularHit,
  Project,
} from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { SearchField } from "#src/components/list-head";
import { PackageLogo } from "#src/components/packages/package-logo";
import { frameworksOf } from "#src/components/packages/popular";
import { useInstalled } from "#src/components/packages/use-installed";
import { useDebounced } from "#src/lib/ui/debounced";

/** What the panel and the page of a package agree on: which package, read where. */
export interface PackageChoice {
  name: string;
  /** The version a result of the search names; none for an installed package: the latest. */
  version?: string | undefined;
  /** The name the manifest gives it when that is an alias: `name` is the one of the registry. */
  installedAs?: string | undefined;
  /** Set when the package is not from the registry: its page says where it comes from. */
  source?: string | undefined;
  /** The page this one was opened from (a dependency of it), to go back to. */
  back?: PackageChoice | undefined;
}

/** « 1,2 M » for a figure of downloads, in the language of the console. */
const compact = (value: number, language: string) =>
  new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: 1 }).format(value);

function PopularRow({
  projectId,
  hit,
  chosen,
  onChoose,
}: {
  projectId: string;
  hit: PopularHit;
  chosen: boolean;
  onChoose: (choice: PackageChoice) => void;
}) {
  const { t, i18n } = useTranslation("packages");
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        className={row}
        onClick={() => onChoose({ name: hit.name, version: hit.version })}
      >
        <PackageLogo projectId={projectId} name={hit.name} className="mt-0.5 size-4" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{hit.name}</span>
          <span className="line-clamp-3 text-xs text-muted-foreground">
            {hit.description}
            {hit.weeklyDownloads !== null && (
              <span className="whitespace-nowrap">
                {hit.description ? " · " : ""}
                {t("popular.downloads", { amount: compact(hit.weeklyDownloads, i18n.language) })}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

const row =
  "flex w-full items-start gap-2 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:inset-ring-2 focus-visible:inset-ring-ring aria-pressed:bg-accent";

/**
 * The « Paquets » side of the editor (ADR 0089): the search in npm above, the packages of each
 * manifest of the branch below. A package opens as a page where the code is, as an extension does
 * in VS Code.
 */
export function PackagesPanel({
  projectId,
  branch,
  project,
  chosen,
  onChoose,
}: {
  projectId: string;
  branch: string;
  project: Pick<Project, "applications">;
  chosen: PackageChoice | undefined;
  onChoose: (choice: PackageChoice) => void;
}) {
  const { t } = useTranslation("packages");
  const [typed, setTyped] = useState("");
  const text = useDebounced(typed.trim(), 300);
  const found = useQuery({
    ...getSearchPackagesQueryOptions(projectId, { text }),
    enabled: text.length >= 2,
    placeholderData: keepPreviousData,
  });
  const installed = useInstalled(projectId, branch);
  const listId = useId();
  const names = new Set(
    installed.targets.flatMap((entry) => entry.dependencies.map((d) => d.name)),
  );
  const frameworks = frameworksOf(project.applications.map((application) => application.type));
  const popular = useQuery({
    ...getPopularPackagesQueryOptions(projectId, { frameworks: frameworks.join(",") }),
    enabled: frameworks.length > 0,
    staleTime: 3_600_000,
  });
  const hits = (popular.data?.hits ?? []).filter((hit) => !names.has(hit.name));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 p-2">
        <SearchField
          label={t("search.label")}
          placeholder={t("search.placeholder")}
          value={typed}
          onChange={setTyped}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto" data-scroll="">
        {text.length >= 2 && (
          <section aria-labelledby={`${listId}-found`} className="border-b pb-1">
            <h3
              id={`${listId}-found`}
              className="px-3 pt-1 pb-1 text-xs font-medium text-muted-foreground"
            >
              {t("search.results")}
            </h3>
            {found.data ? (
              found.data.hits.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">{t("search.none")}</p>
              ) : (
                <ul>
                  {found.data.hits.map((hit) => (
                    <li key={hit.name}>
                      <button
                        type="button"
                        aria-pressed={chosen?.name === hit.name}
                        className={row}
                        onClick={() => onChoose({ name: hit.name, version: hit.version })}
                      >
                        <PackageLogo
                          projectId={projectId}
                          name={hit.name}
                          className="mt-0.5 size-4"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{hit.name}</span>
                          {hit.description && (
                            <span className="line-clamp-2 text-xs text-muted-foreground">
                              {hit.description}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">
                          {hit.version}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : found.isError ? (
              <FormError className="px-3 py-2" message={t("search.failed")} />
            ) : (
              <p className="px-3 py-2 text-sm text-muted-foreground">{t("search.reading")}</p>
            )}
          </section>
        )}
        {text.length < 2 && frameworks.length > 0 && (
          <section aria-labelledby={`${listId}-popular`} className="pb-2">
            <h3
              id={`${listId}-popular`}
              className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground"
            >
              {t("popular.heading")}
            </h3>
            {popular.isError ? (
              <FormError className="px-3 py-2" message={t("popular.failed")} />
            ) : popular.data === undefined || installed.loading ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">{t("search.reading")}</p>
            ) : (
              <ul>
                {hits.map((hit) => (
                  <PopularRow
                    key={hit.name}
                    projectId={projectId}
                    hit={hit}
                    chosen={chosen?.name === hit.name}
                    onChoose={onChoose}
                  />
                ))}
              </ul>
            )}
            <p className="px-3 pt-1 text-xs text-muted-foreground">
              {t("popular.note", {
                frameworks: frameworks.map((name) => t(`popular.names.${name}`)).join(", "),
              })}
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
