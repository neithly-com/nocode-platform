import { Drawer } from "@base-ui/react/drawer";
import type { PlaceColor } from "@repo/schemas";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, Menu } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import { DesktopDownloadButton } from "#src/components/desktop-download";
import { DiskCounter } from "#src/components/disk/disk-alert";
import { EnvironmentSwitch } from "#src/components/environment-switch";
import { HelpButton } from "#src/components/guide/help-button";
import { PageProjectStatus } from "#src/components/project-status";
import { ReadOnlyMark } from "#src/components/read-only-mark";
import { buttonVariants } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { IconButton } from "#src/components/ui/icon-button";
import { Tooltip } from "#src/components/ui/tooltip";
import { i18n } from "#src/i18n/i18n";
import { isProduction } from "#src/lib/environment";
import {
  type EnvironmentPlace,
  type EnvironmentSlugs,
  homeLink,
  overviewLink,
  projectLink,
  runsLink,
} from "#src/lib/links";
import { navigation } from "#src/lib/navigation";
import { accentOf } from "#src/lib/ui/appearance";
import { cn } from "#src/lib/utils";

export interface Crumb {
  label: ReactNode;
  /** A link, but the last crumb, which is the page. */
  link?: LinkProps;
  /** The environment of the page: the switch to the others, when not the page itself. */
  switch?: EnvironmentSlugs;
}

/**
 * The crumb of the project of a page, by the identifier of its address: its name; before the
 * projects are read, what it stands for; once they are read without it (`missing`), that it is not
 * there, as the heading of its page and the title of its tab say.
 */
export function projectCrumb(
  ref: string,
  { project, missing }: { project: { name: string } | undefined; missing: boolean },
): Crumb {
  return {
    label:
      project?.name ??
      (missing ? i18n.t("common:missing.project") : i18n.t("common:words.project")),
    link: projectLink(ref),
  };
}

/**
 * The crumbs of a page of an environment: its project › the switch of its environment, then
 * `tail`, the page. A name not read yet says what it stands for; an environment the projects, once
 * read, do not have says it is not there, as the heading of its page and the title of its tab do,
 * and nothing is under it: the crumbs stop there.
 */
export function environmentCrumbs(
  ids: EnvironmentPlace,
  names: { project?: string | undefined; environment?: string | undefined; missing: boolean },
  ...tail: Crumb[]
): Crumb[] {
  if (names.missing && names.project === undefined) {
    return [
      { label: i18n.t("common:nav.projects"), link: homeLink() },
      { label: i18n.t("common:missing.project") },
    ];
  }
  const environment =
    names.environment ??
    (names.missing ? i18n.t("common:missing.environment") : i18n.t("common:words.environment"));
  return [
    { label: names.project ?? i18n.t("common:words.project"), link: projectLink(ids.project) },
    {
      label: environment,
      link: overviewLink(ids),
      ...(names.environment === undefined ? {} : { switch: ids }),
    },
    ...(names.missing ? [] : tail),
  ];
}

/** The crumb of the runs of an environment, under it. */
export function runsCrumb(ids: EnvironmentPlace): Crumb {
  return { label: i18n.t("common:nav.runs"), link: runsLink(ids) };
}

/**
 * Next to the name of an environment named like a production one, in a list: a mark in a colour
 * of its own, never the red of a failure, which a healthy production would wear for nothing.
 */
export function ProductionMark({ name }: { name: string }) {
  const { t } = useTranslation("shell");
  return isProduction(name) ? (
    <span className="rounded border border-production/50 px-1 font-mono text-[0.68rem] font-medium tracking-wider text-production uppercase">
      {t("production")}
    </span>
  ) : null;
}

/**
 * The bar at the top of a page, on one line at every width, the height every sticky offset reads
 * (`--header-h`): below `lg`, the button of the navigation; where the page is, as links, cut to
 * the parent and the page on a phone; the environment of the page, a production one standing out;
 * on a page of a project, the state of the project; what acts on it. Its line spans the page, however wide the screen: the crumbs at its left, what
 * acts at its right. A page alone, with no crumb above it, shows no crumb: its heading names it.
 */
export function PageHeader({
  crumbs,
  environment,
  actions,
  local = false,
}: {
  crumbs: Crumb[];
  /** The environment of the page: its colour is the accent of the header. */
  environment?: { name: string; color?: PlaceColor | null | undefined } | undefined;
  actions?: ReactNode;
  /** The state of the project says whether Local answers too: the editor, which tests on it. */
  local?: boolean;
}) {
  const { t } = useTranslation("shell");
  return (
    // Opaque: a blur would be computed again on every frame of a scroll, for a shade hardly seen.
    // What it holds is always in sight: the scroll padding of the page, which keeps what the
    // keyboard reaches out from under it, must not take the page back to its top when one of its
    // controls takes the focus (their static place is up there).
    // The accent of the environment, a line at its top: which one this is, at a glance.
    <header
      className={cn(
        "sticky top-(--banner-h,0px) z-10 h-(--bar-h) border-b bg-background pt-(--safe-top) [&_*]:scroll-mt-[calc(var(--header-h)*-1)]",
        environment && accentOf(environment)?.stripe,
      )}
    >
      <div className="flex h-full items-center gap-2 pr-4 pl-2 md:gap-3 md:pr-6 lg:pl-6">
        <Drawer.Trigger
          handle={navigation}
          data-navigation-trigger=""
          render={
            <IconButton
              size="icon-sm"
              label={t("nav.open")}
              shortcut="sidebar"
              className="lg:hidden"
            />
          }
        >
          <Menu aria-hidden />
        </Drawer.Trigger>
        {/* The crumbs and, at their right, the help of the page: one group that takes the free room,
            so that the « ? » stays against the last crumb and never among the badges (R1). */}
        {/* On a touch screen, where `calc-size()` is not known, a name cut to 24 px has a target
            that sticks out 10 px on each side: on a phone, past the gap of 8 px, it would take the
            last pixels of the button before it. */}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <nav
            aria-label={t("breadcrumb")}
            className="min-w-0 max-md:pointer-coarse:not-supports-[width:calc-size(auto,size)]:ml-[calc(11px-0.5rem)]"
          >
            <ol className="flex min-w-0 items-center gap-1 text-sm">
              {crumbs.map((crumb, index) => {
                const last = index === crumbs.length - 1;
                // On a phone, the parent and the page: the drawer has the rest.
                const parent = index === crumbs.length - 2;
                // Cut with an ellipsis when the bar is short of room: whole in its tooltip.
                const title = typeof crumb.label === "string" ? crumb.label : undefined;
                return (
                  <li
                    key={index}
                    className={cn(
                      "flex items-center gap-1",
                      last && "min-w-0",
                      // Each crumb as wide as its name. Those before the page give way four times as
                      // fast as it does, down to a width of their own: a shrink factor under 1 would
                      // leave the page sticking out of the screen once the others are at their
                      // minimum (flexbox takes only that share of the space missing). On a touch
                      // screen, a name keeps 44 px of it, or all of it when it is shorter (where
                      // `calc-size()` is not known, the 24 px of a mouse): never wider than itself,
                      // which would leave a gap after it.
                      // The switch keeps its segments whole: the page gives way first.
                      crumb.switch && !last && "shrink-0",
                      !last &&
                        !crumb.switch &&
                        (index === 0
                          ? "max-w-[12rem] min-w-[max(1.5rem,24px)] shrink-[4] pointer-coarse:min-w-[calc-size(max-content,min(size,2.75rem))]"
                          : // With its chevron, which the parent drops on a phone.
                            "max-w-[12rem] min-w-[max(1.5rem,24px)] shrink-[4] md:min-w-[calc(max(1.5rem,24px)+1.125rem)] pointer-coarse:min-w-[calc-size(max-content,min(size,2.75rem))] md:pointer-coarse:min-w-[calc-size(max-content,min(size,3.875rem))]"),
                      !last && !parent && "max-md:hidden",
                    )}
                  >
                    {index > 0 && (
                      <ChevronRight
                        aria-hidden
                        className={cn(
                          "size-3.5 shrink-0 text-muted-foreground",
                          parent && "max-md:hidden",
                        )}
                      />
                    )}
                    {crumb.switch && !last ? (
                      <EnvironmentSwitch place={crumb.switch} />
                    ) : crumb.link && !last ? (
                      <Link
                        {...crumb.link}
                        title={title}
                        // As wide as its name, the same gap on each side of a chevron; its target
                        // (24 px with a mouse, 44 px on a touch screen) is drawn around it, in the
                        // middle, and takes no room: a short name has no blank beside it. Its name is
                        // cut with an ellipsis inside it, which would cut the target too. Pressed, it
                        // shows it at once (a tap has no hover).
                        className="hit-area block min-w-0 leading-[max(1.5rem,24px)] text-muted-foreground transition-colors hover:text-foreground active:text-foreground active:transition-none"
                      >
                        <span className="block truncate">{crumb.label}</span>
                      </Link>
                    ) : (
                      <CutText
                        aria-current={last ? "page" : undefined}
                        title={title}
                        className={cn("truncate", last && "font-medium")}
                      >
                        {crumb.label}
                      </CutText>
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
          <HelpButton />
        </div>
        {/* One gap, 8 px (12 px under a finger), between every block right of the crumbs: the
            badges, the production mark, what acts and the download. No block adds a margin of its own. */}
        <div className="flex shrink-0 items-center gap-2 pointer-coarse:gap-3">
          {/* Production stands out on every page of it; another environment is named by the switch. */}
          {environment && isProduction(environment.name) && (
            <Tooltip content={t("environmentNamed", { name: environment.name })}>
              <span className="shrink-0 rounded border border-production/50 bg-production/10 px-1.5 py-0.5 font-mono text-[0.7rem] font-medium tracking-wider text-production uppercase">
                {t("productionMark")}
              </span>
            </Tooltip>
          )}
          <PageProjectStatus local={local} />
          <ReadOnlyMark />
          <DiskCounter />
          {/* On a touch screen, the targets of 44 px of two buttons of 32 px do not overlap. */}
          {actions && (
            <div className="flex shrink-0 items-center gap-2 pointer-coarse:gap-3">{actions}</div>
          )}
          <DesktopDownloadButton />
        </div>
      </div>
    </header>
  );
}

/**
 * A link of the header to another page: its icon and its name, the icon alone on a phone (the
 * name stays, for a screen reader), so that two of them and the crumbs hold on one line at 360 px.
 * On a touch screen, its box is 32 px, clear of the edges of the bar (48 px), and its target 44 px
 * around it (`hit-area`), as the crumbs have. When it cannot be used now, it stays in sight, off,
 * and says why.
 */
export function HeaderAction({
  icon,
  label,
  link,
  unavailable,
}: {
  icon: ReactNode;
  label: string;
  link: LinkProps;
  /** Why it cannot be used now: then off, the reason on hover and in its description. */
  unavailable?: string | undefined;
}) {
  const className = cn(
    buttonVariants({ variant: "outline", size: "sm" }),
    "hit-area max-md:size-8 max-md:px-0 pointer-coarse:h-8",
  );
  const reason = useId();
  const content = (
    <>
      {icon}
      <span className="max-md:sr-only">{label}</span>
    </>
  );
  if (unavailable !== undefined) {
    // `aria-disabled`, not `disabled`: the keyboard still reaches it, and its reason is read with
    // it. Off, it takes no pointer: the reason shows on hover through what wraps it.
    return (
      <Tooltip content={unavailable}>
        <span className="inline-flex">
          <button
            type="button"
            aria-disabled="true"
            aria-describedby={reason}
            className={className}
          >
            {content}
          </button>
          <span id={reason} className="sr-only">
            {unavailable}
          </span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Link {...link} className={className}>
      {content}
    </Link>
  );
}
