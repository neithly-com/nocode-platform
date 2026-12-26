import { Popover } from "@base-ui/react/popover";
import { Link, type LinkProps, useParams, useRouter } from "@tanstack/react-router";
import {
  CircleX,
  CloudCheck,
  FolderGit2,
  Laptop,
  Server,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useGetRepository, useListProjects } from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { useLocalKey } from "#src/components/local-link";
import { RemoteStateBadge } from "#src/components/remote-state-badge";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { CutText } from "#src/components/ui/cut-text";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { sentenceLink } from "#src/components/ui/text-link";
import { Tooltip } from "#src/components/ui/tooltip";
import { i18n } from "#src/i18n/i18n";
import { inDesktop } from "#src/lib/desktop";
import { connectedDeployments } from "#src/lib/environment";
import { overviewLink, placeOf, projectSettingsLink } from "#src/lib/links";
import { ago, useNow } from "#src/lib/time";
import { usePhone } from "#src/lib/ui/media";
import { cn } from "#src/lib/utils";

/** The tone of a badge: its state at a glance. */
export type Tone = "ok" | "warning" | "danger" | "neutral";

interface Badge {
  key: string;
  tone: Tone;
  icon: ReactNode;
  /** A word or two, shown unless all is well. */
  word?: string;
  /** What hovering it says, whole. */
  message: string;
  link: LinkProps;
  /**
   * What it opens under it instead of leading to its link (#492): a few facts, then the link.
   * Without, a click follows the link.
   */
  facts?: readonly { term: string; value: string; mono?: boolean }[];
}

const TONE: Record<Tone, string> = {
  ok: "border-border bg-card text-status-completed hover:bg-muted",
  warning:
    "border-status-waiting/50 bg-status-waiting/10 text-status-waiting hover:bg-status-waiting/20",
  danger:
    "border-status-failed/50 bg-status-failed/10 text-status-failed hover:bg-status-failed/20",
  neutral: "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
};

/**
 * The look of a badge of the header: its tone, and, with a word, as wide as it; an icon alone is
 * square. As tall as the buttons of the header, so that the bar reads as one row; 32 px on a
 * touch screen.
 */
export const badgeClassName = (tone: Tone, worded: boolean) =>
  cn(
    "hit-area inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors pointer-coarse:h-8 [&_svg]:size-3.5 [&_svg]:shrink-0",
    TONE[tone],
    worded ? "px-2.5" : "w-7 justify-center pointer-coarse:w-8",
  );

/** The badges of the execution server and of the repository, from what the API says of them. */
export function repositoryBadges(
  project: Pick<Project, "slug">,
  repository: Repository,
  now: number,
): Badge[] {
  // Where each is set: the repository of the project, and the execution server behind it.
  const settings = projectSettingsLink(project.slug, "repository");
  if (repository.createdAt === null) {
    // No repository: the execution server holds nothing of the project yet, and is not asked.
    return [
      {
        key: "repository",
        tone: "warning",
        icon: <FolderGit2 aria-hidden />,
        word: i18n.t("projects:status.noRepository"),
        message: i18n.t("projects:status.noRepositoryHint"),
        link: settings,
      },
    ];
  }
  // The API cannot tell a server that starts from one that is stopped: both do not answer.
  const server: Badge =
    repository.workspace === null
      ? {
          key: "server",
          tone: "danger",
          icon: <CircleX aria-hidden />,
          word: i18n.t("projects:status.serverDown"),
          message: i18n.t("projects:status.serverDownHint"),
          link: settings,
        }
      : {
          key: "server",
          tone: "ok",
          icon: <Server aria-hidden />,
          message: i18n.t("projects:status.serverUp"),
          link: settings,
          facts: serverFacts(repository, now),
        };
  const remote = repository.remote;
  const depot: Badge =
    remote === null
      ? {
          key: "repository",
          tone: "warning",
          icon: <TriangleAlert aria-hidden />,
          word: i18n.t("projects:status.noRemote"),
          message: i18n.t("projects:status.noRemoteHint"),
          link: settings,
        }
      : {
          key: "repository",
          tone: "ok",
          icon: <CloudCheck aria-hidden />,
          message:
            repository.fetchedAt === null
              ? i18n.t("projects:status.remote", { url: remote.url })
              : i18n.t("projects:status.remoteRead", {
                  url: remote.url,
                  ago: ago(repository.fetchedAt, now),
                }),
          link: settings,
        };
  return [server, depot];
}

/**
 * What the execution server holds of the project, at a glance: its default branch, how many
 * branches, the remote it is linked to and when it was last read.
 */
function serverFacts(repository: Repository, now: number) {
  const { workspace, remote, fetchedAt } = repository;
  return [
    ...(workspace
      ? [
          {
            term: i18n.t("projects:status.facts.defaultBranch"),
            value: workspace.defaultBranch,
            mono: true,
          },
          {
            term: i18n.t("projects:status.facts.branches"),
            value: i18n.t("projects:status.facts.branchCount", {
              count: workspace.branches.length,
            }),
          },
        ]
      : []),
    {
      term: i18n.t("projects:status.facts.remote"),
      value: remote ? remote.url : i18n.t("projects:status.facts.noRemote"),
      mono: remote !== null,
    },
    ...(remote
      ? [
          {
            term: i18n.t("projects:status.facts.fetched"),
            value: fetchedAt === null ? i18n.t("projects:status.facts.never") : ago(fetchedAt, now),
          },
        ]
      : []),
  ];
}

/** Local as this browser reads it (ADR 0020), in the editor: its badge, and whether to test. */
export type LocalState =
  | { kind: "none" }
  | { kind: "unlinked"; link: LinkProps }
  | { kind: "checking" }
  | { kind: "unverified"; link: LinkProps }
  | { kind: "up"; link: LinkProps }
  | { kind: "off"; link: LinkProps; url: string | undefined };

/**
 * Whether Local answers on this machine: the environment this browser reads, with its key, as the
 * test mode reads it. Read only where it is `wanted` (the editor): elsewhere, nothing is asked.
 */
export function useLocalState(project: Project | undefined, wanted: boolean): LocalState {
  const local = wanted ? project?.environments.find((item) => item.readByBrowser) : undefined;
  const key = useLocalKey(project?.id ?? "", local?.id ?? "");
  const place = project && local ? placeOf(project, local) : undefined;
  const health = useEnvironmentHealth(key === null ? undefined : place);
  if (!place || !local) {
    return { kind: "none" };
  }
  const link = overviewLink(place);
  if (key === null) {
    return { kind: "unlinked", link };
  }
  // Data first: a failed read again keeps what was read (AGENTS.md).
  if (health.data) {
    return health.data.applications.some((application) => application.state === "up")
      ? { kind: "up", link }
      : { kind: "off", link, url: connectedDeployments(local)[0]?.url };
  }
  return health.isError ? { kind: "unverified", link } : { kind: "checking" };
}

function localBadges(state: LocalState): Badge[] {
  switch (state.kind) {
    case "none":
    case "checking":
      return [];
    case "unlinked":
      return [
        {
          key: "local",
          tone: "neutral",
          icon: <Unplug aria-hidden />,
          word: i18n.t("projects:status.localUnlinked"),
          message: i18n.t("projects:status.localUnlinkedHint"),
          link: state.link,
        },
      ];
    case "unverified":
      return [
        {
          key: "local",
          tone: "warning",
          icon: <Laptop aria-hidden />,
          word: i18n.t("projects:status.localUnchecked"),
          message: i18n.t("projects:status.localUncheckedHint"),
          link: state.link,
        },
      ];
    case "up":
      return [
        {
          key: "local",
          tone: "ok",
          icon: <Laptop aria-hidden />,
          message: i18n.t("projects:status.localUp"),
          link: state.link,
        },
      ];
    case "off":
      return [
        {
          key: "local",
          tone: "neutral",
          icon: <Unplug aria-hidden />,
          word: i18n.t("projects:status.localOff"),
          message: state.url
            ? i18n.t("projects:status.localOffAt", { url: state.url })
            : i18n.t("projects:status.localOffHint"),
          link: state.link,
        },
      ];
  }
}

/**
 * « État du projet », in the header of every page of a project (G2): its execution server and its
 * repository, and Local in the editor. An icon alone when all is well, an icon and a word
 * otherwise; the whole message on hover, and in the name of each badge, a link to where it is
 * set. A phone shows only what is not well, an icon each.
 */
export function ProjectStatus({ project, local }: { project: Project; local: boolean }) {
  const { t } = useTranslation(["projects", "common"]);
  const repository = useGetRepository(project.id);
  const localState = useLocalState(project, local);
  const now = useNow();
  const phone = usePhone();
  const badges = [
    ...(repository.data ? repositoryBadges(project, repository.data, now) : []),
    // Local is read from the desktop application only (ADR 0054): a browser says nothing of it
    // (the environment is greyed in its switch), which would be a badge nothing could clear.
    ...(inDesktop() ? localBadges(localState) : []),
  ];
  const shown = phone ? badges.filter((badge) => badge.tone !== "ok") : badges;
  if (shown.length === 0) {
    return null;
  }
  return (
    // On a touch screen, the targets of 44 px of two badges of 32 px do not overlap.
    <div
      role="group"
      aria-label={t("status.label")}
      className="flex shrink-0 items-center gap-2 pointer-coarse:gap-3"
    >
      <RemoteStateBadge project={project} />
      {shown.map((badge) => {
        const worded = badge.word !== undefined && !phone;
        if (badge.facts) {
          return <FactsBadge key={badge.key} badge={badge} worded={worded} />;
        }
        return (
          <Tooltip key={badge.key} content={badge.message}>
            <Link
              {...badge.link}
              // Its name starts with the word it shows (WCAG 2.5.3), then says the whole message.
              aria-label={
                badge.word
                  ? t("common:labelled", { label: badge.word, text: badge.message })
                  : badge.message
              }
              className={badgeClassName(badge.tone, worded)}
            >
              {badge.icon}
              {worded && <span>{badge.word}</span>}
            </Link>
          </Tooltip>
        );
      })}
    </div>
  );
}

/**
 * A badge that opens what it knows under it, as the badge of the checks does: its message, a few
 * facts, and the link to where it is set.
 */
function FactsBadge({ badge, worded }: { badge: Badge; worded: boolean }) {
  const { t } = useTranslation(["projects", "common"]);
  return (
    <PopoverRoot>
      <Tooltip content={badge.message}>
        <Popover.Trigger
          aria-label={
            badge.word
              ? t("common:labelled", { label: badge.word, text: badge.message })
              : badge.message
          }
          className={badgeClassName(badge.tone, worded)}
        >
          {badge.icon}
          {worded && <span>{badge.word}</span>}
        </Popover.Trigger>
      </Tooltip>
      <PopoverPopup
        label={badge.message}
        align="end"
        className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 p-3 text-xs"
      >
        <p className="font-medium text-foreground">{badge.message}</p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {badge.facts?.map((fact) => (
            <div key={fact.term} className="contents">
              <dt className="text-muted-foreground">{fact.term}</dt>
              <CutText
                as="dd"
                title={fact.value}
                className={cn("truncate", fact.mono && "font-mono")}
              >
                {fact.value}
              </CutText>
            </div>
          ))}
        </dl>
        <Link {...badge.link} className={cn("w-fit", sentenceLink)}>
          {t("status.facts.settings")}
        </Link>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/**
 * The state of the project of the page, by the identifier of its address: nothing on a page of no
 * project, or before the projects are read; nothing either for a header drawn alone, outside the
 * app (a test of its look), which has no page.
 */
export function PageProjectStatus({ local }: { local: boolean }) {
  return useRouter({ warn: false }) ? <AddressProjectStatus local={local} /> : null;
}

function AddressProjectStatus({ local }: { local: boolean }) {
  const { project: ref } = useParams({ strict: false }) as { project?: string };
  const projects = useListProjects();
  const project = projects.data?.projects.find(
    (candidate) => candidate.slug === ref || candidate.id === ref,
  );
  return ref && project ? <ProjectStatus project={project} local={local} /> : null;
}
