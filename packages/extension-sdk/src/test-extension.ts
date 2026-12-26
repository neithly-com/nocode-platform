import { readdir } from "node:fs/promises";
import { join, matchesGlob, relative, sep } from "node:path";

import type { AuthUser } from "./extension/context";
import type { ExtensionDefinition } from "./extension/define-extension";
import type { InstalledExtension } from "./extension/installed";
import type { ExtensionProvider } from "./provider/define-provider";
import type { ExtensionRoute, HttpMethod, RouteResult } from "./route/define-route";
import { RateLimiter } from "./route/rate-limit";
import { routesToMount, runRoute } from "./route/run-route";
import type { SettingVariable } from "./settings/read-settings";
import type { SettingDefinition, Settings, SettingValue } from "./settings/setting";

/**
 * An extension tested without a project: its files found by their suffix as the tool
 * finds them, its routes called as an application calls them, with no server and no database.
 */

export type TestExtensionOptions = {
  /** The folder of the extension; the one the tests run in by default. */
  root?: string;
  /** Settings to change from their defaults: a variable too, which then reads as set. */
  settings?: Settings;
  /** The variables of the process: what a setting kept in a variable is read from. */
  env?: Record<string, string | undefined>;
  /** What the application lends, such as `db`. */
  services?: Record<string, unknown>;
  /** The application the extension is installed in: `nestjs` by default. */
  target?: string;
};

export type TestCall = {
  headers?: Record<string, string | undefined>;
  query?: Record<string, unknown>;
  /** The address of the caller: what the rate limit counts by. */
  ip?: string;
};

export type TestedExtension = {
  get(path: string, call?: TestCall): Promise<RouteResult>;
  post(path: string, body?: unknown, call?: TestCall): Promise<RouteResult>;
  put(path: string, body?: unknown, call?: TestCall): Promise<RouteResult>;
  patch(path: string, body?: unknown, call?: TestCall): Promise<RouteResult>;
  delete(path: string, call?: TestCall): Promise<RouteResult>;
  /** The same application, where every call is made by `user`; limits are shared with it. */
  as(user: AuthUser): TestedExtension;
};

const SUFFIXES = [".route.ts", ".provider.ts"] as const;
const SKIPPED = new Set(["node_modules", "dist", "build", "coverage"]);

async function filesOf(root: string, folder = root): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) return [];
      const path = join(folder, entry.name);
      return entry.isDirectory()
        ? filesOf(root, path)
        : [relative(root, path).split(sep).join("/")];
    }),
  );
  return found.flat().sort();
}

/** The values of the settings: those the author chose, or their defaults. */
function valuesOf(
  definitions: Readonly<Record<string, SettingDefinition>>,
  given: Settings,
): { chosen: Settings; variables: Record<string, SettingVariable>; env: Record<string, string> } {
  const chosen: Settings = {};
  const variables: Record<string, SettingVariable> = {};
  const env: Record<string, string> = {};
  for (const [name, definition] of Object.entries(definitions)) {
    const value: SettingValue | undefined = given[name];
    if (definition.type === "boolean" || definition.type === "choice") {
      const kept = value ?? definition.default;
      if (kept !== undefined) chosen[name] = kept;
      continue;
    }
    if (definition.env === undefined) continue;
    const length = definition.type === "secret" ? definition.generate : undefined;
    const standard = definition.type === "secret" ? undefined : definition.default;
    variables[name] = {
      env: definition.env,
      type: definition.type,
      ...(standard === undefined ? {} : { default: standard }),
      ...(length === undefined ? {} : { length }),
    };
    // A secret the tool would generate is there in a test: a route that needs it runs.
    if (value !== undefined) env[definition.env] = String(value);
    else if (length !== undefined) env[definition.env] = "x".repeat(length);
  }
  return { chosen, variables, env };
}

/** `/orders/:id` read against `/orders/7`: the params, or null when the path is not that route. */
function paramsOf(pattern: string, path: string): Record<string, string> | null {
  const wanted = pattern.split("/");
  const given = path.split("/");
  if (wanted.length !== given.length) return null;
  const params: Record<string, string> = {};
  for (const [at, part] of wanted.entries()) {
    if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(given[at]!);
    else if (part !== given[at]) return null;
  }
  return params;
}

const signedIn = (user: AuthUser): ExtensionProvider => ({
  contribution: "provider",
  kind: "auth",
  name: "test",
  authenticate: () => user,
});

async function contributions(
  root: string,
  definition: ExtensionDefinition<Record<string, SettingDefinition>>,
  settings: Settings,
  target: string,
) {
  const files = (await filesOf(root)).filter(
    (path) =>
      !(definition.exclude ?? []).some((pattern) => matchesGlob(path, pattern)) &&
      Object.entries(definition.include ?? {}).every(
        ([pattern, condition]) => !matchesGlob(path, pattern) || condition({ settings, target }),
      ),
  );
  const routes: ExtensionRoute[] = [];
  const providers: ExtensionProvider[] = [];
  for (const path of files) {
    const suffix = SUFFIXES.find((one) => path.endsWith(one));
    if (!suffix) continue;
    const module = (await import(/* @vite-ignore */ join(root, path))) as { default?: unknown };
    const made = module.default as { contribution?: string; kind?: string } | undefined;
    if (made === undefined) throw new Error(`${path} exports nothing by default`);
    if (suffix === ".route.ts") routes.push(made as ExtensionRoute);
    else providers.push(made as ExtensionProvider);
  }
  return { routes, providers };
}

/**
 * Installs the extension in a test and answers calls to its routes as an application would: the
 * access, the rate limit, the check of the input and of the output, with no project, no server
 * and no database (`services` lends a fake one). What the extension sends as events is not read
 * yet.
 *
 * ```ts
 * const app = await testExtension(extension);
 * expect((await app.post("/auth/login", { email, password })).status).toBe(401);
 * ```
 */
export async function testExtension(
  extension: ExtensionDefinition<Record<string, SettingDefinition>>,
  options: TestExtensionOptions = {},
): Promise<TestedExtension> {
  const {
    chosen,
    variables,
    env: derived,
  } = valuesOf(extension.settings ?? {}, options.settings ?? {});
  const env = { ...derived, ...options.env };
  const { routes, providers } = await contributions(
    options.root ?? process.cwd(),
    extension,
    { ...chosen, ...options.settings },
    options.target ?? extension.targets?.[0] ?? "nestjs",
  );
  const limiter = new RateLimiter();
  const services = options.services ?? {};

  const build = (user: AuthUser | undefined): TestedExtension => {
    const installed: InstalledExtension = {
      slug: extension.id.slice(extension.id.lastIndexOf("/") + 1),
      settings: chosen,
      variables,
      env: Object.keys(env),
      routes,
      providers: user ? [...providers, signedIn(user)] : providers,
    };
    const call = async (
      method: HttpMethod,
      address: string,
      body: unknown,
      more: TestCall = {},
    ): Promise<RouteResult> => {
      const url = new URL(address, "http://test");
      const query = { ...Object.fromEntries(url.searchParams), ...more.query };
      for (const mounted of routesToMount([installed])) {
        if (mounted.route.method !== method) continue;
        const params = paramsOf(mounted.path, url.pathname);
        if (!params) continue;
        return runRoute(
          mounted,
          {
            method,
            path: url.pathname,
            headers: more.headers ?? {},
            ip: more.ip ?? "127.0.0.1",
            body,
            query,
            params,
          },
          [installed],
          services,
          limiter,
          env,
        );
      }
      return { status: 404, body: { message: `No route ${method} ${url.pathname}` } };
    };
    return {
      get: (path, more) => call("GET", path, undefined, more),
      post: (path, body, more) => call("POST", path, body, more),
      put: (path, body, more) => call("PUT", path, body, more),
      patch: (path, body, more) => call("PATCH", path, body, more),
      delete: (path, more) => call("DELETE", path, undefined, more),
      as: (who) => build(who),
    };
  };
  return build(undefined);
}
