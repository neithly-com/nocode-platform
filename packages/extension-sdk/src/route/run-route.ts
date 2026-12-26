import { createHash, timingSafeEqual } from "node:crypto";

import type { AuthUser, ExtensionRequest } from "../extension/context";
import { contextOf, type InstalledExtension } from "../extension/installed";
import { checked, type PersonCheck, signedInOf } from "../provider/sign-in";
import type {
  Access,
  ExtensionRoute,
  RateLimit,
  RouteContext,
  RouteInput,
  RouteResult,
} from "./define-route";
import { errorBody, RouteError } from "./error";
import type { RateLimiter } from "./rate-limit";

/**
 * What runs a route of an extension, whatever the framework mounts it (ADR 0051): the rate limit,
 * the access, the input, the middleware, the handler. An adapter (`./nestjs`) only turns its
 * request into `RawRequest` and the result into its answer.
 */

export type RawRequest = ExtensionRequest & {
  body: unknown;
  query: unknown;
  params: unknown;
};

/** A route as it is mounted: its overrides applied, with the extension it belongs to. */
export type MountedRoute = {
  extension: InstalledExtension;
  route: ExtensionRoute;
  path: `/${string}`;
  access: Access;
  rateLimit: RateLimit | undefined;
};

/** A route path under the base address of its extension, when it has one: `/` is the base itself. */
function addressOf(extension: InstalledExtension, path: `/${string}`): `/${string}` {
  const base = extension.baseAddress;
  return base === undefined ? path : path === "/" ? base : `${base}${path}`;
}

/** The routes to mount: those enabled by the settings, with the overrides of the person. */
export function routesToMount(extensions: readonly InstalledExtension[]): MountedRoute[] {
  return extensions.flatMap((extension) =>
    (extension.routes ?? [])
      .filter((route) => route.enabled?.(extension.settings) ?? true)
      .map((route) => {
        const override = extension.overrides?.[`${route.method} ${route.path}`];
        const rateLimit =
          override?.rateLimit === null ? undefined : (override?.rateLimit ?? route.rateLimit);
        return {
          extension,
          route,
          path: addressOf(extension, override?.path ?? route.path),
          access: override?.access ?? route.access,
          rateLimit,
        };
      }),
  );
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Whether `given` is the key of the application, compared in a time that tells nothing of it. */
function isKey(given: string | undefined, key: string | undefined) {
  const matches =
    key !== undefined && given !== undefined && timingSafeEqual(digest(given), digest(key));
  return matches;
}

const refused = (status: number, message: string, code: string): RouteResult => ({
  status,
  body: errorBody(status, message, code),
});

/** Answers a request to a mounted route. */
export async function runRoute(
  mounted: MountedRoute,
  request: RawRequest,
  all: readonly InstalledExtension[],
  services: Record<string, unknown>,
  limiter: RateLimiter,
  /** Where the variables are read: the process, but for the tests. */
  environment: Record<string, string | undefined> = process.env,
  /** Asked for each user, when the application has a table of the people. */
  check?: PersonCheck,
): Promise<RouteResult> {
  const { route, access, rateLimit, extension } = mounted;
  const at = `${route.method} ${mounted.path}`;
  if (rateLimit && !limiter.allow(`${at} ${request.ip ?? ""}`, rateLimit)) {
    return {
      status: 429,
      body: errorBody(429, "Too many requests: try again later", "too_many_requests"),
      headers: { "retry-after": String(rateLimit.seconds) },
    };
  }

  let user: AuthUser | null = null;
  if (access === "key") {
    if (!isKey(request.headers["x-api-key"], environment.API_KEY)) {
      return refused(401, "This route needs the key of the API in x-api-key", "api_key_required");
    }
  } else if (access !== "public") {
    const signedIn = await signedInOf(request, all, services, environment);
    if (!signedIn)
      return refused(401, "This route needs a user who is signed in", "sign_in_required");
    const person = await checked(signedIn, check);
    if ("refused" in person)
      return refused(person.refused.status, person.refused.message, "account_refused");
    user = person.user;
    if (typeof access === "object" && !(user.roles ?? []).includes(access.role)) {
      return refused(403, `This route needs the role ${access.role}`, "role_required");
    }
  }

  const input = route.input ?? {};
  const parsed: Partial<Record<keyof RouteInput, unknown>> = {};
  const issues: { in: string; path: string; message: string }[] = [];
  for (const part of ["body", "query", "params", "headers"] as const) {
    const schema = input[part];
    if (!schema) continue;
    const read = schema.safeParse(request[part]);
    if (read.success) parsed[part] = read.data;
    else {
      for (const issue of read.error.issues) {
        issues.push({ in: part, path: issue.path.join("."), message: issue.message });
      }
    }
  }
  if (issues.length > 0)
    return {
      status: 400,
      body: errorBody(400, "The request is not valid", "invalid_input", { issues }),
    };

  const context: RouteContext<RouteInput> = {
    ...contextOf(extension, services, environment),
    body: parsed.body,
    query: parsed.query,
    params: parsed.params,
    headers: parsed.headers,
    request,
    user,
  } as RouteContext<RouteInput>;
  const chain = [...(route.middleware ?? [])];
  const next = async (): Promise<RouteResult> => {
    const middleware = chain.shift();
    return middleware ? middleware(context, next) : route.handle(context);
  };
  try {
    return await next();
  } catch (error) {
    if (error instanceof RouteError) return error.result;
    throw error;
  }
}
