import { z } from "zod";

import type { AuthUser, ExtensionRequest } from "../extension/context";
import { givenBy, type HandlerContext } from "../extension/register";
import { type Described, type SchemaOf, schemaOf } from "../extension/shape";
import {
  defineRoute,
  type ExtensionRoute,
  type HttpMethod,
  type RouteAccess,
  type RouteContext,
  type RouteInput,
} from "./define-route";
import { error } from "./error";
import { type Limit, limitOf } from "./limit";

/** The names of a path: `id` in `/orders/:id`. */
type NameIn<P extends string> = P extends `${string}:${infer Rest}`
  ? Rest extends `${infer Name}/${infer More}`
    ? Name | NameIn<More>
    : Rest
  : never;

type Read<D> = D extends Described ? z.output<SchemaOf<D>> : undefined;

/** An answer of another status than the usual one, or with headers. */
class Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string> | undefined;

  constructor(status: number, body: unknown, headers: Record<string, string> | undefined) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}
export type { Reply };

/**
 * Answers with a status or headers of its own: `return reply(302, undefined, { location })`. Its
 * body is that of the `output`, checked as any other; an error is thrown, with `error()`.
 */
export function reply(status: number, body?: unknown, headers?: Record<string, string>): Reply {
  if (!Number.isInteger(status) || status < 200 || status > 399) {
    throw new RangeError(`${status} is not the status of a reply: 200 to 399, or throw error()`);
  }
  return new Reply(status, body, headers);
}

export type RouteOptions<A extends RouteAccess, Body, Query, Params, Headers, Output> = {
  /** Who may call it: `public`, `key` (the key of the application) or `user`. */
  access: A;
  /** One line, shown in the console and in the OpenAPI document. */
  summary?: string;
  body?: Body;
  query?: Query;
  /** The names of the path: texts, unless their schemas are given here. */
  params?: Params;
  headers?: Headers;
  /** What it gives back: checked, and cut to these fields, before it is sent. */
  output?: Output;
  /** The status of what it gives back: 200, or 204 when it gives nothing. */
  status?: number;
  /** The statuses of the errors it throws, for the OpenAPI document. */
  errors?: readonly number[];
  /** By caller address: `10/min`. */
  limit?: Limit;
};

export type RouteHandlerContext<
  P extends string,
  A extends RouteAccess,
  Body,
  Query,
  Params,
  Headers,
> = HandlerContext & {
  body: Read<Body>;
  query: Read<Query>;
  params: Params extends Described ? Read<Params> : { [Name in NameIn<P>]: string };
  headers: Read<Headers>;
  request: ExtensionRequest;
  /** The person signed in; null on a route that does not ask for one. */
  user: A extends "public" | "key" ? null : AuthUser;
  error: typeof error;
};

/** The error of a route that gives back something else than its `output`: where, never the value. */
export class OutputError extends Error {}

/** What an error of a route holds, those the runtime refuses before the handler included. */
const errorBody = z.object({
  statusCode: z.number(),
  error: z.string(),
  message: z.string(),
  code: z.string(),
});

type Any = Described | undefined;

function routeOf(method: HttpMethod) {
  function route<
    const P extends `/${string}`,
    const A extends RouteAccess,
    Body extends Described | undefined = undefined,
    Query extends Described | undefined = undefined,
    Params extends Described | undefined = undefined,
    Headers extends Described | undefined = undefined,
    Output extends Described | undefined = undefined,
  >(
    path: P,
    options: RouteOptions<A, Body, Query, Params, Headers, Output>,
    handler: (
      context: RouteHandlerContext<P, A, Body, Query, Params, Headers>,
    ) => Answer<Output> | Promise<Answer<Output>>,
  ): ExtensionRoute;
  // What the types above say of the handler holds because each part is read by its schema first.
  function route(
    path: `/${string}`,
    options: RouteOptions<RouteAccess, Any, Any, Any, Any, Any>,
    handler: (
      context: RouteHandlerContext<`/${string}`, RouteAccess, Any, Any, Any, Any>,
    ) => unknown,
  ): ExtensionRoute {
    const names = [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);
    const params: Described | undefined =
      options.params ??
      (names.length > 0 ? Object.fromEntries(names.map((name) => [name, z.string()])) : undefined);
    const input: RouteInput = {
      ...(options.body ? { body: schemaOf(options.body) } : {}),
      ...(options.query ? { query: schemaOf(options.query) } : {}),
      ...(params ? { params: schemaOf(params) } : {}),
      ...(options.headers ? { headers: schemaOf(options.headers) } : {}),
    };
    const output: z.ZodType | undefined = options.output && schemaOf(options.output);
    const status = options.status ?? 200;
    const asksUser = options.access !== "public" && options.access !== "key";

    /** What is sent of what the handler gave: the fields of its output, checked. */
    const sent = (body: unknown) => {
      if (!output) return body;
      const read = output.safeParse(body);
      if (read.success) return read.data;
      const issues = read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
      throw new OutputError(`${method} ${path} gives back another output: ${issues.join("; ")}`);
    };

    return defineRoute<RouteInput>({
      method,
      path,
      ...(options.summary === undefined ? {} : { summary: options.summary }),
      access: options.access,
      input,
      output: {
        ...(output ? { [status]: output } : {}),
        ...Object.fromEntries((options.errors ?? []).map((each) => [each, errorBody])),
      },
      ...(options.limit === undefined ? {} : { rateLimit: limitOf(options.limit) }),
      async handle(context: RouteContext<RouteInput>) {
        // The person who installed it may have opened it to everybody: its code still counts on one.
        if (asksUser && context.user === null) {
          throw error(401, "This route needs a user who is signed in");
        }
        const { body, query, params: named, headers, request, user } = context;
        const given = {
          body,
          query,
          params: named ?? {},
          headers,
          request,
          user,
          ...givenBy(context),
          error,
        };
        const answer = await handler(given);
        if (answer instanceof Reply) {
          return {
            status: answer.status,
            body: answer.body === undefined ? undefined : sent(answer.body),
            ...(answer.headers ? { headers: answer.headers } : {}),
          };
        }
        if (answer === undefined && !output) return { status: options.status ?? 204 };
        return { status, body: sent(answer) };
      },
    });
  }
  return route;
}

/** What a handler gives: what its `output` takes, or a `reply()`. */
export type Answer<Output> =
  | Reply
  | (Output extends Described ? z.input<SchemaOf<Output>> : unknown);

/**
 * A route, by its method: `route.post("/auth/login", { access: "public", body: { … } }, handler)`.
 * It makes what `defineRoute` makes.
 */
export const route = {
  get: routeOf("GET"),
  post: routeOf("POST"),
  put: routeOf("PUT"),
  patch: routeOf("PATCH"),
  delete: routeOf("DELETE"),
};
