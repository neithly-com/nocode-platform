import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * Whether the content of a scrolling area is taller than the area: it then shows a scroll bar,
 * which draws a width of its own on some systems (Windows). The area keeps a margin between the
 * content and the bar only then, so that without a bar its content reaches both edges.
 */
export function useOverflowing(ref: RefObject<HTMLElement | null>) {
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const area = ref.current;
    if (area === null) return;
    const measure = () => setOverflowing(area.scrollHeight > area.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    for (const child of area.children) observer.observe(child);
    return () => observer.disconnect();
  });
  return overflowing;
}
