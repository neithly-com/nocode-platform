import type { SyntaxNode } from "@lezer/common";

import {
  classes,
  classInfoOf,
  decoratorSettings,
  EXTENSIONS_FILE,
  importsOf,
  kindOfPath,
  type WorkflowIn,
} from "./read-file";
import type { RouteAccess } from "./route-access";
import { routeDocOf } from "./route-doc";
import { said } from "./say";
import { argumentsOf, children, type Source } from "./syntax";
import type { CodeFlow, IndexedWorkflow, Location, Problem, Trigger } from "./types";
import { outlineOf } from "./workflow";

/** A controller file: the routes Nest registers, in the order of its methods. */
export const CONTROLLER_FILE = /\.controller\.ts$/;

/** A service file: read for the methods that call over HTTP, which a route's transaction may call. */
export const SERVICE_FILE = /\.service\.ts$/;

/**
 * The files the index reads: element files, modules, controllers for their routes, and what the
 * tool lists of the extensions in each application.
 */
export const isIndexSource = (path: string) =>
  kindOfPath(path) !== undefined ||
  CONTROLLER_FILE.test(path) ||
  SERVICE_FILE.test(path) ||
  EXTENSIONS_FILE.test(path) ||
  // The rules of the Permissions extension, and the roles of the code they are read against (ADR 0092).
  path === "packages/neithly-com--permissions/data/permissions.json" ||
  path === "packages/db/src/roles.ts";

const METHODS = ["Get", "Post", "Put", "Patch", "Delete", "All"] as const;

/** A route a controller declares, its path joined to the controller's, as Nest registers it. */
export interface IndexedRoute {
  /** The file of its controller. */
  path: string;
  at: Location;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "ALL";
  /** `/orders/:id`, its slashes made single, none at its end. */
  route: string;
  /** Its place among the routes of its file, from 0: Express takes the first that matches. */
  order: number;
  /**
   * Who may call it, as its method or its controller guards it: `@ForKey()`, `@ForUser()`, or
   * neither, which is public.
   */
  access: RouteAccess;
  /** The class of the workflow its method runs (`this.engine.run(OrderWorkflow, …)`), if it runs one. */
  runs?: string;
}

/** `@ForKey()` or `@ForUser()` among decorators, as the controller says who may call a route. */
function accessOf(decorators: SyntaxNode[], source: Source): RouteAccess | undefined {
  for (const decorator of decorators) {
    const call = decorator.getChild("CallExpression");
    const callee = call?.firstChild;
    const name = callee?.name === "VariableName" ? source.of(callee) : undefined;
    if (name === "ForKey") return "key";
    if (name === "ForUser") return "user";
  }
  return undefined;
}

/**
 * The roles `@ForUser({ roles: ["admin"] })` names on a method, none for `@ForUser()`; undefined
 * when the method has no such guard or says them in code.
 */
function rolesOf(decorators: SyntaxNode[], source: Source): string[] | undefined {
  for (const decorator of decorators) {
    const call = decorator.getChild("CallExpression");
    const callee = call?.firstChild;
    if (!call || callee?.name !== "VariableName" || source.of(callee) !== "ForUser") continue;
    const [given] = argumentsOf(call);
    if (!given) return [];
    const list =
      given.name === "ObjectExpression" ? source.properties(given).get("roles") : undefined;
    if (list?.name !== "ArrayExpression") return undefined;
    const roles = children(list).flatMap((item) => {
      const text = source.string(item);
      return text === undefined ? [] : [text];
    });
    return roles.length === children(list).length ? roles : undefined;
  }
  return undefined;
}

/** The status `@HttpCode(202)` gives the answer, or the one Nest gives: 201 for a POST, else 200. */
function statusOf(decorators: SyntaxNode[], method: string, source: Source): number {
  for (const decorator of decorators) {
    const call = decorator.getChild("CallExpression");
    const callee = call?.firstChild;
    if (!call || callee?.name !== "VariableName" || source.of(callee) !== "HttpCode") continue;
    const [given] = argumentsOf(call);
    const value = given ? source.literal(given) : undefined;
    if (typeof value === "number") return value;
  }
  return method === "POST" ? 201 : 200;
}

/** `/orders/:id/`, `orders//:id` and `orders/:id` are the same route. */
export function normalRoute(...parts: string[]) {
  const segments = parts.flatMap((part) => part.split("/")).filter((segment) => segment !== "");
  return `/${segments.join("/")}`;
}

/** The path a decorator gives: a string, nothing, or `{ path }`; undefined when it is code. */
export function pathOf(call: SyntaxNode, source: Source): string | undefined {
  const [first] = argumentsOf(call);
  if (!first) return "";
  const text = source.string(first);
  if (text !== undefined) return text;
  if (first.name === "ObjectExpression") {
    const path = source.properties(first).get("path");
    return path === undefined ? "" : source.string(path);
  }
  return undefined;
}

/** A route with the method of its controller that handles it. */
interface Handled {
  route: IndexedRoute;
  member: SyntaxNode;
  body: SyntaxNode;
}

/** The class a method runs, `.run(OrderWorkflow`; nothing when it runs none. */
function runsOf(text: string) {
  const runs = /\.run\(\s*(\w+)/.exec(text)?.[1];
  return runs === undefined ? {} : { runs };
}

export function handledRoutes(path: string, source: Source): Handled[] {
  const routes: Handled[] = [];
  for (const declared of classes(source)) {
    const controller = decoratorSettings(declared.decorators, "Controller", source);
    if (!controller || !declared.body) continue;
    const prefix = pathOf(controller.call, source);
    if (prefix === undefined) continue;
    for (const member of declared.body.getChildren("MethodDeclaration")) {
      for (const decorator of member.getChildren("Decorator")) {
        const call = decorator.getChild("CallExpression");
        const callee = call?.firstChild;
        const name = callee?.name === "VariableName" ? source.of(callee) : undefined;
        if (!call || !METHODS.includes(name as (typeof METHODS)[number])) continue;
        const own = pathOf(call, source);
        if (own === undefined) continue;
        routes.push({
          member,
          body: declared.body,
          route: {
            path,
            at: source.at(member),
            method: name!.toUpperCase() as IndexedRoute["method"],
            route: normalRoute(prefix, own),
            order: routes.length,
            access:
              accessOf(member.getChildren("Decorator"), source) ??
              accessOf(declared.decorators, source) ??
              "public",
            ...runsOf(source.of(member)),
          },
        });
      }
    }
  }
  return routes;
}

/**
 * The routes of the controllers of a file, in order: those whose paths are written as literals
 * (`@Get(":id")` under `@Controller("orders")`); one written as code is left out.
 */
export function readRoutes(path: string, source: Source): IndexedRoute[] {
  return handledRoutes(path, source).map((handled) => handled.route);
}

/**
 * Whether a controller of the file writes the path of a route as code (a constant, an array): its
 * routes are then not all known.
 */
export function hasUnreadRoute(source: Source): boolean {
  return classes(source).some((declared) => {
    const controller = decoratorSettings(declared.decorators, "Controller", source);
    if (!controller || !declared.body) return false;
    const calls = declared.body
      .getChildren("MethodDeclaration")
      .flatMap((member) => member.getChildren("Decorator"))
      .flatMap((decorator) => {
        const call = decorator.getChild("CallExpression");
        const callee = call?.firstChild;
        const name = callee?.name === "VariableName" ? source.of(callee) : undefined;
        return call && METHODS.includes(name as (typeof METHODS)[number]) ? [call] : [];
      });
    return [controller.call, ...calls].some((call) => pathOf(call, source) === undefined);
  });
}

/** What each route does, as the outline of the method that handles it (#510). */
export function readRouteFlows(
  path: string,
  source: Source,
  imports: Record<string, string>,
): CodeFlow[] {
  return handledRoutes(path, source).map(({ route, member, body }) => {
    const doc = routeDocOf(member, source);
    return {
      name: `${route.method} ${route.route}`,
      at: route.at,
      trigger: { type: "http", method: route.method, path: route.route },
      outline: outlineOf(member, source, classInfoOf(body, source, imports), imports, true),
      ...(doc ? { doc } : {}),
      access: route.access,
      status: statusOf(member.getChildren("Decorator"), route.method, source),
      ...(route.access === "user"
        ? { roles: rolesOf(member.getChildren("Decorator"), source) ?? [] }
        : {}),
    };
  });
}

/**
 * The route methods of a controller as the writer sees a workflow: the method is its `run`, and its
 * statements are parts, so that the edits of parts that are written in a block (move, wrap, unwrap)
 * work on a route as they do on a workflow. No class is given: what a route does not have, a step
 * method, is refused as it is for a `defineWorkflow`.
 */
export function routeWorkflowsIn(path: string, source: Source): WorkflowIn[] {
  const imports = importsOf(source);
  return handledRoutes(path, source).map(({ route, member, body }) => {
    const klass = classInfoOf(body, source, imports);
    const outline = outlineOf(member, source, klass, imports, true);
    const indexed = {
      path,
      at: route.at,
      trigger: { type: "http", method: route.method, path: route.route },
      outline,
    } as unknown as IndexedWorkflow;
    return {
      indexed,
      run: member,
      klass: { steps: new Map(), fields: klass.fields, methods: klass.methods },
    };
  });
}

/** A segment Express matches with anything: a parameter, `:id`. */
const isParameter = (segment: string) => segment.startsWith(":");

/**
 * Whether `first`, registered before, takes the requests of `second`: the same number of
 * segments, each the same text or a parameter of `first`, and `second` not a parameter where
 * `first` is not one. Express matches paths without case by default.
 */
export function captures(first: string, second: string) {
  const a = first.split("/");
  const b = second.split("/");
  if (a.length !== b.length) return false;
  if (a.some((segment) => /[*?{}()]/.test(segment)) || b.some((s) => /[*?{}()]/.test(s))) {
    // Wildcards and optional parts: Express 5 reads them otherwise; left to the developer.
    return false;
  }
  return a.every((segment, index) => {
    const other = b[index]!;
    if (isParameter(segment)) return true;
    return !isParameter(other) && segment.toLowerCase() === other.toLowerCase();
  });
}

/**
 * Whether two paths are one route for the server: each takes every request of the other, as their
 * parameters only have other names (`/sites/:id`, `/sites/:siteId`).
 */
export function sameRoute(one: string, other: string) {
  const [a, b] = [normalRoute(one), normalRoute(other)];
  return a === b || (captures(a, b) && captures(b, a));
}

const sameMethod = (a: IndexedRoute, b: IndexedRoute) =>
  a.method === b.method || a.method === "ALL";

/** The application of a file: `apps/api/…` is `api`. */
const applicationOf = (path: string) => /^apps\/([^/]+)\//.exec(path)?.[1];

/** A route as a sentence names it: « GET /orders/:id ». */
const nameOf = (route: IndexedRoute) => `${route.method} ${route.route}`;

/**
 * The HTTP workflows that declare a route no controller of their application serves: the code
 * compiles, and the route answers 404. The method of the controller is what Nest registers.
 */
export function unservedRoutes(
  workflows: readonly { path: string; at: Location; trigger: Trigger }[],
  routes: readonly IndexedRoute[],
): Problem[] {
  return workflows.flatMap(({ path, at, trigger }): Problem[] => {
    const app = applicationOf(path);
    if (app === undefined || trigger.type !== "http") return [];
    const { method, path: declared } = trigger;
    if (method === undefined || declared === undefined) return [];
    // With no controller read in the application, its routes may be served in another way.
    if (!routes.some((route) => applicationOf(route.path) === app)) return [];
    const served = routes.some(
      (route) =>
        applicationOf(route.path) === app &&
        (route.method === method.toUpperCase() || route.method === "ALL") &&
        sameRoute(route.route, declared),
    );
    if (served) return [];
    const route = `${method.toUpperCase()} ${normalRoute(declared)}`;
    return [
      {
        severity: "warning",
        code: "route-not-served",
        ...said("problem.routeNotServed", { route }),
        path,
        at,
      },
    ];
  });
}

/**
 * A route another one takes, which never gets a request (step 9 of the design): an error when
 * the other is declared before it in the same controller, Express taking the first that matches;
 * a warning when it is in another controller, whose order the modules set. Said once, on the route
 * never reached.
 */
export function capturedRoutes(routes: readonly IndexedRoute[]): Problem[] {
  const problems: Problem[] = [];
  for (const route of routes) {
    const app = applicationOf(route.path);
    const takers = routes.filter(
      (other) =>
        other !== route &&
        applicationOf(other.path) === app &&
        sameMethod(other, route) &&
        captures(other.route, route.route),
    );
    const before = takers.find((other) => other.path === route.path && other.order < route.order);
    if (before) {
      // In the other order, the first of two same routes would still take everything.
      const same = sameRoute(before.route, route.route);
      problems.push({
        severity: "error",
        code: "route-captured",
        ...said(same ? "problem.routeTwice" : "problem.routeCaptured", {
          route: nameOf(route),
          other: nameOf(before),
        }),
        path: route.path,
        at: route.at,
      });
      continue;
    }
    const elsewhere = takers.find(
      (other) =>
        other.path !== route.path &&
        // Two routes that take each other's requests (the same route twice) are said once.
        !(captures(route.route, other.route) && other.path > route.path),
    );
    if (elsewhere) {
      problems.push({
        severity: "warning",
        code: "route-may-be-captured",
        ...said("problem.routeMaybeCaptured", {
          route: nameOf(route),
          other: nameOf(elsewhere),
          file: elsewhere.path.slice(elsewhere.path.lastIndexOf("/") + 1),
        }),
        path: route.path,
        at: route.at,
      });
    }
  }
  return problems;
}
