import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "#src/lib/utils";

/**
 * The turning ring of something under way, at the size of the text or the icon it replaces. It
 * takes the colour of the text around it, so that it shows on a button of any variant.
 */
export function Spinner({ className }: { className?: string }) {
  return (
    <LoaderCircle aria-hidden className={cn("shrink-0 motion-safe:animate-turn", className)} />
  );
}

/**
 * A bar for work that cannot say how far it is: a segment that goes across (still, in the middle,
 * for a person who asks for less motion). Never a percentage the tool does not know.
 */
export function BusyBar({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("h-0.5 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div className="mx-auto h-full w-1/3 rounded-full bg-primary motion-safe:mx-0 motion-safe:animate-slide" />
    </div>
  );
}

/** True once `active` has lasted `after` milliseconds: a slow install gets a word more, not a fast one. */
export function useLasted(active: boolean, after = 20_000): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLasted(true), after);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [active, after]);
  return lasted;
}
