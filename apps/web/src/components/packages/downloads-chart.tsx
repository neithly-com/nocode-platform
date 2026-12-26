import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useReadPackageDownloads } from "#src/api/generated/api";

const WIDTH = 240;
const HEIGHT = 56;
const PAD = 3;

/**
 * The downloads of the last 30 days of a package, one point per day, from the public service of
 * npm through the server (nothing is collected here). A line, not bars: it is a trend, read
 * against its own scale, so the caption gives the total and the peak instead of an axis. When npm
 * gave nothing (a private registry, npm down) it says so, and never draws a flat line.
 */
export function DownloadsChart({ projectId, name }: { projectId: string; name: string }) {
  const { t, i18n } = useTranslation("packages");
  const downloads = useReadPackageDownloads(projectId, { name });
  const [hovered, setHovered] = useState<number | null>(null);
  const days = downloads.data?.days;
  const title = t("page.chart.title");
  const number = (value: number) => value.toLocaleString(i18n.language);

  let body;
  if (days === undefined) {
    // Data before error: a refetch that failed keeps the last good chart (AGENTS.md, Rules).
    body = (
      <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
        {downloads.isError ? t("page.chart.error") : t("page.chart.loading")}
      </p>
    );
  } else if (days === null || days.every((entry) => entry.downloads === 0)) {
    body = (
      <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
        {t("page.chart.empty")}
      </p>
    );
  } else {
    const max = Math.max(...days.map((entry) => entry.downloads));
    const total = days.reduce((sum, entry) => sum + entry.downloads, 0);
    const x = (index: number) =>
      PAD + (days.length === 1 ? 0 : (index / (days.length - 1)) * (WIDTH - 2 * PAD));
    const y = (value: number) => HEIGHT - PAD - (value / max) * (HEIGHT - 2 * PAD);
    const points = days.map((entry, index) => `${x(index)},${y(entry.downloads)}`).join(" ");
    const shown = hovered === null ? null : days[hovered];
    body = (
      <>
        <svg
          role="img"
          aria-label={t("page.chart.label", { count: number(total) })}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="h-14 w-full touch-none text-primary"
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - box.left) / box.width;
            setHovered(
              Math.min(days.length - 1, Math.max(0, Math.round(ratio * (days.length - 1)))),
            );
          }}
          onPointerLeave={() => setHovered(null)}
        >
          <polyline
            points={points}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {hovered !== null && shown && (
            <circle cx={x(hovered)} cy={y(shown.downloads)} r={3} fill="currentColor" />
          )}
        </svg>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {shown
            ? t("page.chart.day", { day: shown.day, count: number(shown.downloads) })
            : t("page.chart.caption", { total: number(total), peak: number(max) })}
        </p>
      </>
    );
  }
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {body}
    </section>
  );
}
