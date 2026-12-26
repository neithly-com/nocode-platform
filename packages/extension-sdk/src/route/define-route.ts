import type { z } from "zod";

import type { AuthUser, ExtensionContext, ExtensionRequest } from "../extension/context";
import type { Settings } from "../settings/setting";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Who may call a route: anyone, a caller with the key of the application (`x-api-key`, as
 * `API_KEY`), a user an auth provider recognises, or a user with a role.
 */
export type Access = "public" | "key" | "user" | { role: string };

/**
 * What an author asks in the short writing: no role, since they cannot know those of a project. The
 * developer may still ask for one in the project, route by route (#1973).
 */
export type RouteAccess = Extract<Access, string>;

/** Requests per window, by caller address. */
export type RateLimit = { requests: number; seconds: number };

export type RouteInput = {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
  headers?: z.ZodType;
};

type Parsed<I extends RouteInput, K extends keyof RouteInput> = I[K] extends z.ZodType
  ? z.output<I[K]>
  : undefined;

export type RouteContext<I extends RouteInput> = ExtensionContext & {
  body: Parsed<I, "body">;
  query: Parsed<I, "query">;
  params: Parsed<I, "params">;
  headers: Parsed<I, "headers">;
  request: ExtensionRequest;
  /** The user the auth providers recognise, or null. */
  user: AuthUser | null;
};

export type RouteResult = { status: number; body?: unknown; headers?: Record<string, string> };

/**
 * A middleware: runs before the handler, and either answers itself or lets the next one run.
 */
export type Middleware = (
  context: RouteContext<RouteInput>,
  next: () => Promise<RouteResult>,
) => Promise<RouteResult> | RouteResult;

export type RouteDefinition<I extends RouteInput> = {
  method: HttpMethod;
  path: `/${string}`;
  /** One line, shown in the OpenAPI document and the console. */
  summary?: string;
  access: Access;
  input?: I;
  /** The body of each answer, by HTTP status: documentation, and the type of `handle`. */
  output?: Record<number, z.ZodType>;
  rateLimit?: RateLimit;
  /** Mounted only when it says so, from the settings: a route of an option. */
  enabled?: (settings: Settings) => boolean;
  middleware?: readonly Middleware[];
  handle: (context: RouteContext<I>) => Promise<RouteResult> | RouteResult;
};

export type ExtensionRoute = RouteDefinition<RouteInput> & { kind: "route" };

export function defineRoute<const I extends RouteInput = {}>(
  definition: RouteDefinition<I>,
): ExtensionRoute {
  return { kind: "route", ...(definition as unknown as RouteDefinition<RouteInput>) };
}
