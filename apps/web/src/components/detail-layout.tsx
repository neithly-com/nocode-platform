import { BookOpen, Bug, ExternalLink, FileText, Globe } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Fact } from "#src/components/ui/fact";
import { textLink } from "#src/components/ui/text-link";
import { cn } from "#src/lib/utils";

/**
 * The layout of the page of an extension and of a package: its content on the left, an info column
 * on the right (16 rem) that goes under the content on a narrow page. One component for both, so
 * that they read the same (mockup of 24 Dec).
 */
export function DetailLayout({
  children,
  aside,
  className,
}: {
  children: ReactNode;
  aside: ReactNode;
  className?: string;
}) {
  return (
    // By the room of the page, not of the window: in the editor, the explorer takes part of it.
    <div className={cn("@container", className)}>
      <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
        {aside}
      </div>
    </div>
  );
}

/**
 * The column of a tab of a detail page: on the left, under the tabs, as wide as the readme, so
 * that the content does not move when the tab changes.
 */
export const detailColumn = "flex max-w-4xl min-w-0 flex-col gap-6";

/** The info column: its facts, its links, then its small charts (`children`). */
export function InfoColumn({
  facts,
  links,
  children,
}: {
  facts: readonly [term: string, value: ReactNode][];
  links?: readonly InfoLinkItem[];
  children?: ReactNode;
}) {
  const { t } = useTranslation("common");
  return (
    <aside aria-label={t("info.heading")} className="flex min-w-0 flex-col gap-5">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
        {facts.map(([term, value]) => (
          <Fact key={term} term={term}>
            {value}
          </Fact>
        ))}
      </dl>
      {links !== undefined && links.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t("info.links")}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {links.map((link) => (
              <li key={link.kind}>
                <InfoLink {...link} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {children}
    </aside>
  );
}

export type InfoLinkKind = "docs" | "site" | "repository" | "issues" | "releases";
export interface InfoLinkItem {
  kind: InfoLinkKind;
  href: string;
}

const LINK_ICONS = {
  docs: BookOpen,
  site: Globe,
  repository: ExternalLink,
  issues: Bug,
  releases: FileText,
} as const;

/** Only a link that leaves for a page of the web: what a manifest or a registry says is not trusted. */
export function safeLink(url: string | null | undefined) {
  return typeof url === "string" && url.startsWith("https://") ? url : undefined;
}

function InfoLink({ kind, href }: InfoLinkItem) {
  const { t } = useTranslation("common");
  const Icon = LINK_ICONS[kind];
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className={cn(textLink, "inline-flex items-center gap-2")}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      {t(`info.link.${kind}`)}
    </a>
  );
}

/**
 * One small chart of the info column: a title, bars one per period, and a line that says where the
 * data comes from. Nothing is drawn without data; the caption stays, so that nobody reads a flat
 * bar as a measure.
 */
export function BarsChart({
  title,
  label,
  values,
  caption,
  empty,
}: {
  title: string;
  label: string;
  values: readonly number[];
  caption: string;
  empty: string;
}) {
  const max = Math.max(...values, 0);
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {max === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
          {empty}
        </p>
      ) : (
        <div role="img" aria-label={label} className="flex h-10 items-end gap-1">
          {values.map((value, index) => (
            <span
              // oxlint-disable-next-line react/no-array-index-key -- one bar per period, in order
              key={index}
              style={{ height: `${Math.max((value / max) * 100, 5)}%` }}
              className={cn("flex-1 rounded-sm", value === 0 ? "bg-muted" : "bg-primary")}
            />
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{caption}</p>
    </section>
  );
}
