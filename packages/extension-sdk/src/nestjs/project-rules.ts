import type { IncomingMessage, ServerResponse } from "node:http";

import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  type NestInterceptor,
  RequestMethod,
} from "@nestjs/common";
import type { ApplicationConfig } from "@nestjs/core";
import { defer, isObservable, lastValueFrom, mergeAll } from "rxjs";

import type { RouteResult } from "../route/define-route";
import { errorBody } from "../route/error";

/**
 * What the project sets for all its routes, applied to those of its extensions: the guards and the
 * interceptors it gave to Nest (`useGlobalGuards`, `APP_GUARD`, `useGlobalInterceptors`), and its
 * global prefix. The routes of an extension are mounted on the HTTP adapter, so Nest does not
 * run any of it for them: this does, as it would for a controller.
 *
 * Out of reach, and left as they are: the pipes (they read the parameters of a controller; the
 * route checks its own input), the filters (the error is written as Nest writes it, below), and
 * what is scoped to a request.
 */

/** The address of a route under the prefix of the project, unless the project leaves it out. */
export function prefixed(config: ApplicationConfig, method: string, path: string): string {
  const prefix = config.getGlobalPrefix().replace(/^\/+|\/+$/g, "");
  if (!prefix) return path;
  const requested = RequestMethod[method.toUpperCase() as keyof typeof RequestMethod];
  const { exclude = [] } = config.getGlobalPrefixOptions();
  const left = exclude.some(
    (each) =>
      (each.requestMethod === RequestMethod.ALL || each.requestMethod === requested) &&
      each.pathRegex.test(path),
  );
  return left ? path : `/${prefix}${path}`;
}

/**
 * Nest's own refusals as an answer of the runtime: its status, its message, and a code. Of the
 * response of the exception, only the message and a string `code` are kept: any other field is left out.
 */
export function answerOf(error: HttpException): RouteResult {
  const status = error.getStatus();
  const response = error.getResponse();
  const raw = typeof response === "string" ? response : (response as { message?: unknown }).message;
  const message = Array.isArray(raw)
    ? raw.join(", ")
    : typeof raw === "string"
      ? raw
      : error.message;
  const code = (response as { code?: unknown } | undefined)?.code;
  const codes: Record<number, string> = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    413: "too_large",
    422: "invalid",
    429: "too_many_requests",
  };
  return {
    status,
    body: errorBody(
      status,
      message,
      typeof code === "string" ? code : (codes[status] ?? `error_${status}`),
    ),
  };
}

/**
 * What a guard of the project reads, with its `Reflector`, on the handler of an extension route
 * (`reflector.get(EXTENSION_ROUTE, context.getHandler())`), as it reads its own decorators on a
 * controller: who the route lets in. A project that lets its public routes through reads it to let
 * those of the extensions through too.
 */
export const EXTENSION_ROUTE = Symbol.for("neithly.extension-route");

export type ExtensionRouteInfo = {
  extension: string;
  method: string;
  path: string;
  access: "public" | "user" | "key" | { role: string };
};

/** A handler for the guards to read the route on: one per route, since the metadata is its own. */
export function handlerOf(info: ExtensionRouteInfo): () => void {
  const handler = function extensionRoute() {};
  Reflect.defineMetadata(EXTENSION_ROUTE, info, handler);
  return handler;
}

/** A context of `http` for the guards and the interceptors: no controller class to read. */
class Extensions {}
function contextOf(
  request: IncomingMessage,
  response: ServerResponse,
  handle: () => void,
): ExecutionContext {
  return {
    getType: () => "http",
    getClass: () => Extensions,
    getHandler: () => handle,
    getArgs: () => [request, response],
    getArgByIndex: (index: number) => [request, response][index],
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
      getNext: () => undefined,
    }),
    switchToRpc: () => {
      throw new Error("An HTTP route");
    },
    switchToWs: () => {
      throw new Error("An HTTP route");
    },
  } as unknown as ExecutionContext;
}

/**
 * Runs `answer` behind the guards and the interceptors of the project, as Nest runs a controller:
 * the guards first, then the interceptors around the handler, which see the body of the answer.
 * What a guard or an interceptor throws is the answer; anything else is thrown again.
 */
export async function behindProject(
  config: ApplicationConfig,
  request: IncomingMessage,
  response: ServerResponse,
  handler: () => void,
  answer: () => Promise<RouteResult>,
): Promise<RouteResult> {
  const context = contextOf(request, response, handler);
  try {
    for (const guard of config.getGlobalGuards() as CanActivate[]) {
      const asked = guard.canActivate(context);
      const allowed = isObservable(asked) ? await lastValueFrom(asked) : await asked;
      if (!allowed) throw new ForbiddenException("Forbidden resource");
    }
    let result: RouteResult | undefined;
    const run: CallHandler = {
      handle: () =>
        defer(async () => {
          result = await answer();
          return result.body;
        }),
    };
    const interceptors = config.getGlobalInterceptors() as NestInterceptor[];
    const chained = interceptors.reduceRight<CallHandler>(
      (next, interceptor) => ({
        handle: () =>
          defer(() => Promise.resolve(interceptor.intercept(context, next))).pipe(mergeAll()),
      }),
      run,
    );
    const body = await lastValueFrom(chained.handle(), {
      defaultValue: undefined,
    });
    if (!result) return { status: 200, body };
    return body === result.body ? result : { ...result, body };
  } catch (error) {
    if (error instanceof HttpException) return answerOf(error);
    throw error;
  }
}
