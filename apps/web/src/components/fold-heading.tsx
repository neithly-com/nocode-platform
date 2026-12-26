import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/**
 * The heading of a group that folds, as the kinds of the Elements panel: the whole row is the
 * button, the chevron is at its right edge and turns when the group is folded. The caller hides the
 * body (`hidden`) so that what is folded stays in the page for the tests and the search of the page.
 */
export function FoldHeading({
  folded,
  onToggle,
  children,
  className,
}: {
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <h3 className="text-xs font-medium text-muted-foreground">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={onToggle}
        className={cn(
          "flex w-full items-center gap-1.5 rounded px-2 pt-2 pb-0.5 text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          className,
        )}
      >
        {children}
        <ChevronDown
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 transition-transform duration-fast",
            folded && "-rotate-90",
          )}
        />
      </button>
    </h3>
  );
}
