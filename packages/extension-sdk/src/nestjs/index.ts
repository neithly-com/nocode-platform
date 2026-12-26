import {
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
  Inject,
  type InjectionToken,
  type MiddlewareConsumer,
  type NestModule,
  NotFoundException,
} from "@nestjs/common";
import { APP_GUARD, HttpAdapterHost, ModuleRef } from "@nestjs/core";

import { type InstalledExtension, LENT } from "../extension/installed";
import { hooksAt, isAdminPath } from "../hook/run-hooks";
import { ExtensionRoutes, type Request, requestOf } from "./extension-routes";

export type { InstalledExtension, RouteOverride } from "../extension/installed";
export { NodeError, nodeCalls, nodeRunner } from "../node/run-node";
export type { PersonCheck, SignedIn } from "../provider/sign-in";
export { EXTENSION_ROUTE, type ExtensionRouteInfo } from "./project-rules";

/**
 * The extensions in a NestJS application (ADR 0051). The tool writes their list in
 * `src/extensions.ts` of the app and imports this module once in `app.module.ts`:
 *
 * ```ts
 * ExtensionsModule.forRoot(EXTENSIONS, { services: { db: DB } })
 * ```
 *
 * Their routes are mounted on the HTTP adapter of the app before its own "not found", whatever the
 * platform under it; `services` lends them providers of the app by their token. The modules of
 * their hooks at `nestjs.imports@1` (ADR 0076) are imported with it, as what declares their events and
 * their workflows to the engine (ADR 0097).
 */

/**
 * The token of the service that tells the user of a request: `EXTENSION_USERS.userOf(request)`. A
 * symbol of the process, not of this file: the guard of the app (`user.guard.ts`) finds the service
 * by it without importing this package, which a project with no extension does not have.
 */
export const EXTENSION_USERS = Symbol.for("nocode.extension-users");

/**
 * The token of the services of the app lent to the extensions (`{ db }` and the like), for the Nest
 * module of an extension (`nestjs.imports@1`), which has no other way to reach them. Read as the
 * module needs them, not as it is made: the providers of the app do not exist yet at that point.
 */
export const EXTENSION_SERVICES = Symbol.for("nocode.extension-services");

/**
 * The hooks at `api.request@1` as one middleware. Nest registers the middleware of the modules before
 * it mounts any route, those of the extensions included (`onModuleInit`): it stands before them all.
 *
 * In a module of its own, which is not global: Nest registers the middleware of the global modules
 * first, so the one that logs the requests sees those a hook answers too.
 */
class RequestHooksModule implements NestModule {
  constructor(private readonly routes: ExtensionRoutes) {}

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(this.routes.beforeRequests()).forRoutes("{*path}");
  }
}

/** The paths of a controller, as its decorator keeps them. */
const pathsOf = (controller: object) =>
  [Reflect.getMetadata("path", controller) as string | string[] | undefined].flat();

/**
 * The hooks leave out the admin API by its path, before the route is known. Another route that would
 * answer there (`/:tenant/v1/orders`, to `/admin/v1/orders`) would then run with no hook: it answers
 * a 404, as if it were not there.
 */
const adminOnly = (routes: ExtensionRoutes): CanActivate => ({
  canActivate(context: ExecutionContext) {
    if (context.getType() !== "http") return true;
    const { method, path } = requestOf(context.switchToHttp().getRequest<Request>());
    const served = pathsOf(context.getClass()).some((each) =>
      isAdminPath(`/${(each ?? "").replace(/^\//, "")}`),
    );
    if (routes.isAdmin(path) && !served) throw new NotFoundException(`Cannot ${method} ${path}`);
    return true;
  },
});

/** The services of the app, looked up when they are read: the object stands for them before they exist. */
function lazyServices(routes: ExtensionRoutes): Record<string, unknown> {
  return new Proxy<Record<string, unknown>>(
    {},
    {
      // The registry the extensions lend each other rides on two hidden symbols: relayed, so a Nest
      // module that builds a context with these services reads what a block reads.
      get: (_target, name) =>
        typeof name === "string" || name === LENT
          ? (routes.services() as Record<string | symbol, unknown>)[name]
          : undefined,
      has: (_target, name) => typeof name === "string" && name in routes.services(),
      ownKeys: () => Object.keys(routes.services()),
      getOwnPropertyDescriptor: (_target, name) =>
        typeof name === "string" && name in routes.services()
          ? { enumerable: true, configurable: true, value: routes.services()[name] }
          : undefined,
    },
  );
}

export class ExtensionsModule {
  static forRoot(
    extensions: readonly InstalledExtension[],
    options: { services?: Record<string, InjectionToken> } = {},
  ): DynamicModule {
    const hooked = hooksAt(extensions, "api.request@1").length > 0;
    return {
      module: ExtensionsModule,
      global: true,
      imports: [
        ...hooksAt(extensions, "nestjs.imports@1").map(({ hook }) => hook.module),
        ...extensions.flatMap((extension) => [
          ...(extension.modules ?? []),
          ...(extension.workflows ? [extension.workflows(extension)] : []),
        ]),
        ...(hooked ? [RequestHooksModule] : []),
      ],
      providers: [
        ...(hooked
          ? [{ provide: APP_GUARD, inject: [EXTENSION_USERS], useFactory: adminOnly }]
          : []),
        {
          provide: EXTENSION_SERVICES,
          inject: [EXTENSION_USERS],
          useFactory: (routes: ExtensionRoutes) => lazyServices(routes),
        },
        {
          provide: EXTENSION_USERS,
          inject: [HttpAdapterHost, ModuleRef],
          useFactory: (host: HttpAdapterHost, modules: ModuleRef) =>
            new ExtensionRoutes(extensions, options.services ?? {}, host, modules),
        },
      ],
      exports: [EXTENSION_USERS, EXTENSION_SERVICES],
    };
  }
}

// As a decorator would: this package compiles without them.
Inject(EXTENSION_USERS)(RequestHooksModule, undefined, 0);
