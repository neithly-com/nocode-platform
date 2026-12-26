import type { ExtensionRequest } from "../extension/context";
import { contextOf, type InstalledExtension } from "../extension/installed";
import type { RouteResult } from "../route/define-route";
import type { CreatedPerson, ExtensionHook, SimulationRequest } from "./define-hook";

const RANK = { first: 0, last: 2 };

/**
 * The hooks of the extensions at a point, each with its extension, in the order they run: those
 * that ask to be first, those that ask nothing, those that ask to be last, and among them the order
 * of the list.
 */
export function hooksAt<At extends ExtensionHook["at"]>(
  extensions: readonly InstalledExtension[],
  at: At,
) {
  const rank = (hook: ExtensionHook) => (hook.order ? RANK[hook.order] : 1);
  return extensions
    .flatMap((extension) =>
      (extension.hooks ?? [])
        .filter((hook): hook is Extract<ExtensionHook, { at: At }> => hook.at === at)
        .map((hook) => ({ extension, hook })),
    )
    .sort((a, b) => rank(a.hook) - rank(b.hook));
}

/** Whether a path is one of the admin API, as Express matches it: whatever the case. */
export const isAdminPath = (path: string) => /^\/admin\/v1(\/|$)/i.test(path);

/**
 * A path as the project names it, without its global prefix: `/api/health` is `/health` under
 * `setGlobalPrefix("api")`. Whatever the case, as Express matches it; a parameter of the prefix
 * takes any segment. A path outside the prefix is left as it is.
 */
export function unprefixed(path: string, prefix: string) {
  const segments = prefix.split("/").filter(Boolean);
  if (segments.length === 0) return path;
  const pattern = segments
    .map((each) => (each.startsWith(":") ? "[^/]+" : each.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return path.replace(new RegExp(`^/${pattern}(?=/|$)`, "i"), "") || "/";
}

/**
 * What no extension sees at `api.request@1`: one that answers everything would cut the application
 * off from the tool (its admin API), or have it restarted (the reading of its health). Whoever calls
 * this must let nothing else answer under the admin API: that route would skip the hooks.
 */
const isUnhooked = ({ method, path }: ExtensionRequest) =>
  isAdminPath(path) || (/^(GET|HEAD)$/i.test(method) && /^\/health\/?$/i.test(path));

/** A hook that threw, and the extension it is from. */
export class HookError extends Error {
  readonly extension: string;

  constructor(extension: string, cause: unknown) {
    super(`The hook api.request@1 of ${extension} failed`, { cause });
    this.extension = extension;
  }
}

/** The answer an extension gives in place of the route of a request, none when all let it go on. */
export async function answerBefore(
  request: ExtensionRequest,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
  /** The path without the global prefix of the project, when it has one. */
  projectPath = request.path,
): Promise<RouteResult | undefined> {
  if (isUnhooked({ ...request, path: projectPath })) return undefined;
  for (const { extension, hook } of hooksAt(extensions, "api.request@1")) {
    try {
      const result = await hook.run(request, contextOf(extension, services, environment));
      if (result) return result;
    } catch (error) {
      throw new HookError(extension.slug, error);
    }
  }
  return undefined;
}

/**
 * Tells the extensions that the application has made a person (`api.person-created@1`): each hook
 * runs, and all of them do even if one fails; the failures come back as one error, so that the
 * application does not let the person in with something kept under their id.
 */
export async function personCreated(
  person: CreatedPerson,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<void> {
  const failed: string[] = [];
  for (const { extension, hook } of hooksAt(extensions, "api.person-created@1")) {
    try {
      await hook.run(person, contextOf(extension, services, environment));
    } catch (error) {
      console.error(`The hook api.person-created@1 of ${extension.slug} failed`, error);
      failed.push(extension.slug);
    }
  }
  if (failed.length > 0) {
    throw new Error(`What ${failed.join(", ")} kept for the person could not be cleared`);
  }
}

/** The extensions that answer a simulation (`api.simulation@1`), by their key. */
export function simulatorsOf(extensions: readonly InstalledExtension[]): string[] {
  return [
    ...new Set(hooksAt(extensions, "api.simulation@1").map(({ extension }) => extension.slug)),
  ];
}

/**
 * What the extension `slug` says a role, some profiles and a person could do (`api.simulation@1`):
 * the answer of its first hook, which the application cuts to its closed schema. Throws when the
 * extension has none, so that a mistake is not read as "nothing to simulate".
 */
export async function simulate(
  slug: string,
  input: SimulationRequest,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<unknown> {
  const found = hooksAt(extensions, "api.simulation@1").find(
    ({ extension }) => extension.slug === slug,
  );
  if (!found) throw new Error(`${slug} has no hook at api.simulation@1`);
  try {
    return await found.hook.run(input, contextOf(found.extension, services, environment));
  } catch (error) {
    throw new Error(`The hook api.simulation@1 of ${slug} failed`, { cause: error });
  }
}
