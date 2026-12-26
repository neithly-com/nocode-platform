import type { ExtensionRequest } from "../extension/context";
import { givenBy, type HandlerContext } from "../extension/register";
import type { RouteResult } from "../route/define-route";
import {
  type CreatedPerson,
  defineHook,
  type ExtensionHook,
  type HookDefinition,
  type NestImport,
} from "./define-hook";

type Options = Pick<HookDefinition, "order">;

/** What a hook that runs is given: the request or the person it is for, and the usual. */
export type RequestHookContext = HandlerContext & { request: ExtensionRequest };
export type PersonHookContext = HandlerContext & { person: CreatedPerson };

/**
 * What plugs into a hook point of the application (`*.hook.ts`), one function per point, by what
 * it is for. They make what `defineHook({ at, … })` makes. `order` goes before the handler, or after
 * the module: `hook.beforeRequest({ order: "first" }, handler)`.
 */
export const hook = {
  /** `api.request@1`: called before each request. What it gives answers in place of the route. */
  beforeRequest: (
    ...[first, second]:
      | [handler: (context: RequestHookContext) => Promise<RouteResult | void> | RouteResult | void]
      | [
          options: Options,
          handler: (
            context: RequestHookContext,
          ) => Promise<RouteResult | void> | RouteResult | void,
        ]
  ): ExtensionHook => {
    const [options, handler] = typeof first === "function" ? [{}, first] : [first, second!];
    return defineHook({
      at: "api.request@1",
      ...options,
      run: (request, context) => handler({ request, ...givenBy(context) }),
    });
  },
  /** `api.person-created@1`: called when the application makes a person, before their call goes on. */
  personCreated: (
    ...[first, second]:
      | [handler: (context: PersonHookContext) => Promise<void> | void]
      | [options: Options, handler: (context: PersonHookContext) => Promise<void> | void]
  ): ExtensionHook => {
    const [options, handler] = typeof first === "function" ? [{}, first] : [first, second!];
    return defineHook({
      at: "api.person-created@1",
      ...options,
      run: (person, context) => handler({ person, ...givenBy(context) }),
    });
  },
  /** `nestjs.imports@1`: a NestJS module the application imports, with its guards and start-up code. */
  nestModule: (module: NestImport, options: Options = {}): ExtensionHook =>
    defineHook({ at: "nestjs.imports@1", ...options, module }),
};
