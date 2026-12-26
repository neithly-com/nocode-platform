import { Check, ChevronRight } from "lucide-react";
import { Fragment } from "react";

import { cn } from "#src/lib/utils";

/**
 * The steps of a dialog, in one line: a number (a check once past), the name of the step, a chevron
 * between them. The one in progress is marked for a screen reader and has the number filled.
 */
export function Steps({
  label,
  steps,
  current,
}: {
  /** What the list of steps is called, for a screen reader. */
  label: string;
  steps: { id: string; label: string }[];
  /** The index of the step in progress. */
  current: number;
}) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {steps.map((step, index) => (
        <Fragment key={step.id}>
          {index > 0 && (
            <li aria-hidden className="text-muted-foreground">
              <ChevronRight className="size-4" />
            </li>
          )}
          <li
            aria-current={index === current ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              index === current ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-xs",
                index === current && "border-transparent bg-primary text-primary-foreground",
              )}
            >
              {index < current ? <Check className="size-3.5" /> : index + 1}
            </span>
            {step.label}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
