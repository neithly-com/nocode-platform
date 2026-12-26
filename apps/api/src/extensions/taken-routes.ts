import { captures, normalRoute } from "@repo/element-index";
import type { LockedExtension } from "@repo/extensions/apply";

/** A route the project's own controllers declare, with the application it is in. */
export type ProjectRoute = { app: string; method: string; path: string; file: string };

/** A route of an extension that a route of the project answers first. */
export type TakenRoute = {
  /** The route of the extension, at the address it will answer. */
  method: string;
  path: string;
  /** The route of the project that answers it, and where it is written. */
  project: { method: string; path: string; file: string };
};

/**
 * The routes of `locked` that a route of the project answers already, in an application the
 * extension is added to: the project's would answer, and the extension's never be called (a route
 * `/:tenant/:page` hides `/auth/me` too). The global prefix is the same for both, so it is left out.
 * Not blocking: the person may change the base address, or the path of one route.
 */
export function takenByProject(
  locked: Pick<LockedExtension, "apps" | "routes" | "overrides"> & { baseAddress?: string },
  routes: readonly ProjectRoute[],
): TakenRoute[] {
  const mine = locked.routes.map(({ method, path }) => {
    const own = locked.overrides[`${method} ${path}`]?.path ?? path;
    return { method, path: normalRoute(locked.baseAddress ?? "", own) };
  });
  return mine.flatMap((route) => {
    const taker = routes.find(
      (other) =>
        locked.apps.includes(other.app) &&
        (other.method === route.method || other.method === "ALL") &&
        captures(normalRoute(other.path), route.path),
    );
    return taker
      ? [
          {
            ...route,
            project: { method: taker.method, path: normalRoute(taker.path), file: taker.file },
          },
        ]
      : [];
  });
}
