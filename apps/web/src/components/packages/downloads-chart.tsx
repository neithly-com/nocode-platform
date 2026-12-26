import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useReadPackageDownloads } from "#src/api/generated/api";
import { day } from "#src/lib/time";

const WIDTH = 120;
const HEIGHT = 40;
const PAD = 2;

/**
 * The downloads of the last year of a package, one point per week, as npm draws them (mockup of
 * 26 Dec): the dates of the week above, its total on the left, the curve on the right with its
 * surface tinted. Over the curve it is the week under the pointer that is read; at rest, the latest
 * one. The data comes from the public service of npm through the server (nothing is collected
 * here). A trend read against its own scale, so no axis. When npm gave nothing (a private
 * registry, npm down) it says so, and never draws a flat line.
 */
export function DownloadsChart({ projectId, name }: { projectId: string; name: string }) {
  const { t, i18n } = useTranslation("packages");
  const downloads = useReadPackageDownloads(projectId, { name });
  const [hovered, setHovered] = useState<number | null>(null);
  const weeks = downloads.data?.weeks;
  const number = (value: number) => value.toLocaleString(i18n.language);
  // The days are those of npm, in UTC: read in UTC whatever the viewer's zone.
  const dayOf = (value: string) => day(`${value}T00:00:00Z`, "utc");

  let body;
  if (weeks === undefined) {
    // Data before error: a refetch that failed keeps the last good chart (AGENTS.md, Rules).
    body = (
      <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
        {downloads.isError ? t("page.chart.error") : t("page.chart.loading")}
      </p>
    );
  } else if (weeks === null || weeks.every((entry) => entry.downloads === 0)) {
    body = (
      <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
        {t("page.chart.empty")}
      </p>
    );
  } else {
    const max = Math.max(...weeks.map((entry) => entry.downloads));
    const x = (index: number) =>
      PAD + (weeks.length === 1 ? 0 : (index / (weeks.length - 1)) * (WIDTH - 2 * PAD));
    const y = (value: number) => HEIGHT - PAD - (value / max) * (HEIGHT - 2 * PAD);
    const line = weeks.map((entry, index) => `${x(index)},${y(entry.downloads)}`).join(" ");
    const shownIndex = hovered ?? weeks.length - 1;
    const shown = weeks[shownIndex]!;
    body = (
      <>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {t("page.chart.week", { from: dayOf(shown.from), to: dayOf(shown.to) })}
        </p>
        <div className="flex items-end justify-between gap-3 border-b pb-3">
          <span className="text-xl font-semibold tabular-nums">{number(shown.downloads)}</span>
          <svg
            role="img"
            aria-label={t("page.chart.label", { count: number(weeks.at(-1)!.downloads) })}
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            className="h-10 w-1/2 touch-none text-primary"
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const ratio = (event.clientX - box.left) / box.width;
              setHovered(
                Math.min(weeks.length - 1, Math.max(0, Math.round(ratio * (weeks.length - 1)))),
              );
            }}
            onPointerLeave={() => setHovered(null)}
          >
            <polygon
              points={`${x(0)},${HEIGHT} ${line} ${x(weeks.length - 1)},${HEIGHT}`}
              fill="currentColor"
              opacity={0.2}
            />
            <polyline
              points={line}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            {hovered !== null && (
              <>
                <line
                  x1={x(hovered)}
                  x2={x(hovered)}
                  y1={0}
                  y2={HEIGHT}
                  stroke="currentColor"
                  opacity={0.6}
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={x(hovered)} cy={y(shown.downloads)} r={2.5} fill="currentColor" />
              </>
            )}
          </svg>
        </div>
      </>
    );
  }
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("page.chart.title")}
      </h3>
      {body}
    </section>
  );
}
