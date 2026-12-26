import type { ExtensionScreens } from "#src/api/generated/api.schemas";

/**
 * What `neithly-studio extension preview` gives the page: the extension read from its folder, as the
 * tool would read it from a branch, and what its author needs to see (ADR 0090).
 */
export interface PreviewState {
  /** The folder of the package, `owner--name`: where the data of the extension lives in a project. */
  key: string;
  folder: string;
  /** The same answer the API gives for a branch, made from the folder (every extension official). */
  screens: ExtensionScreens;
  /** The files of the extension by their path in its package. */
  files: Record<string, string>;
  /** What `check` says of the screens and texts, one line each. */
  problems: string[];
  warnings: string[];
  /** The languages found in `locales/`, each with the keys it lacks (English is the reference). */
  languages: { code: string; missing: string[] }[];
  /** Changes with each change of the folder: the page asks again when it does. */
  version: number;
}

export const PREVIEW_PROJECT = { id: "preview", slug: "preview", name: "Preview" };
export const PREVIEW_BRANCH = "preview";

/** The route no handler knows: the preview says so, loudly, and never answers in the dark. */
export class UnknownRoute extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
  ) {
    super(`The preview does not answer ${method} ${path}`);
  }
}

type Handler = (call: { url: URL; body: unknown; params: string[] }) => unknown;
interface Route {
  /** The name of the function of the generated client that asks it: a test checks them all. */
  name: string;
  method: "GET" | "POST" | "PUT";
  path: RegExp;
  handle: Handler;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** What the screens call that the preview can answer, by the function of the generated client. */
export function routesOf(
  state: () => PreviewState,
  memory: Map<string, string>,
  seen: (call: { method: string; path: string }) => void,
): Route[] {
  const base = "/projects/[^/]+";
  const data = (path: string) => memory.get(path) ?? state().files[path];
  const routes: Route[] = [
    {
      name: "listProjects",
      method: "GET",
      path: /^\/projects$/,
      handle: () => ({ projects: [projectOf()] }),
    },
    {
      name: "getRepository",
      method: "GET",
      path: new RegExp(`^${base}/repository$`),
      handle: () => ({ workspace: { defaultBranch: PREVIEW_BRANCH, branches: [] } }),
    },
    {
      name: "readExtensionScreens",
      method: "GET",
      path: new RegExp(`^${base}/extension-screens$`),
      handle: () => state().screens,
    },
    {
      name: "readRepositoryFile",
      method: "GET",
      path: new RegExp(`^${base}/repository/file$`),
      handle: ({ url }) => {
        const path = url.searchParams.get("path") ?? "";
        const content = data(path.replace(/^packages\/[^/]+\//, ""));
        return content === undefined
          ? new Response(JSON.stringify({ statusCode: 404, problem: "not_found" }), { status: 404 })
          : {
              branch: PREVIEW_BRANCH,
              path,
              sha: "0".repeat(40),
              commit: "0".repeat(40),
              size: content.length,
              encoding: "utf-8",
              content,
            };
      },
    },
    {
      name: "readDraft",
      method: "GET",
      path: new RegExp(`^${base}/repository/drafts/file$`),
      // A change made in the page is kept in memory and answered as a draft, as a branch would.
      handle: ({ url }) => {
        const path = (url.searchParams.get("path") ?? "").replace(/^packages\/[^/]+\//, "");
        const content = memory.get(path);
        return content === undefined
          ? new Response(JSON.stringify({ statusCode: 404, problem: "not_found" }), { status: 404 })
          : {
              branch: PREVIEW_BRANCH,
              path,
              content,
              base: "0".repeat(40),
              baseSha: null,
              updatedAt: new Date().toISOString(),
            };
      },
    },
    {
      name: "listDrafts",
      method: "GET",
      path: new RegExp(`^${base}/repository/drafts$`),
      handle: () => ({ branch: PREVIEW_BRANCH, head: "0".repeat(40), drafts: [] }),
    },
    {
      name: "readElementIndex",
      method: "GET",
      path: new RegExp(`^${base}/repository/index$`),
      handle: () => ({
        branch: PREVIEW_BRANCH,
        head: "0".repeat(40),
        elements: SAMPLE_TABLES,
        problems: [],
        oldVersionColumns: [],
        permissionUses: [],
        truncated: false,
      }),
    },
    {
      name: "listEnvironmentRows",
      method: "GET",
      path: new RegExp(`^${base}/environments/[^/]+/tables/[^/]+/rows$`),
      handle: () => ({ rows: [], total: 3 }),
    },
    {
      name: "simulateExtension",
      method: "POST",
      path: new RegExp(`^${base}/extension-screens/simulate$`),
      handle: () => ({
        rules: "running",
        draftChanges: 0,
        tooLong: false,
        rows: SAMPLE_TABLES.map((table) => ({
          table: table.name,
          count: "exact",
          visible: 12,
          total: 340,
          actions: { read: "yes", create: "no", update: "yes", delete: "depends" },
        })),
      }),
    },
    {
      name: "writeExtensionDocument",
      method: "PUT",
      path: new RegExp(`^${base}/extension-screens/documents$`),
      // Kept in the page, never written in the folder: the preview changes nothing of the author's.
      handle: ({ body }) => {
        const { file, value } = body as { file: string; value: unknown };
        memory.set(`data/${file}`, JSON.stringify(value, null, 2));
        return {
          path: `packages/${state().key}/data/${file}`,
          updatedAt: new Date().toISOString(),
        };
      },
    },
  ];
  return routes.map((route) => ({
    ...route,
    handle: (call) => {
      seen({ method: route.method, path: call.url.pathname });
      return route.handle(call);
    },
  }));

  function projectOf() {
    return {
      ...PREVIEW_PROJECT,
      environments: [
        {
          id: "dev-preview",
          slug: "dev",
          name: "Dev",
          icon: null,
          color: null,
          branch: PREVIEW_BRANCH,
          protected: false,
          deployedByTool: true,
          readByBrowser: false,
          createdAt: "2026-01-01T00:00:00.000Z",
          deployments: [],
        },
      ],
      applications: [],
    };
  }
}

/** Two tables of a made-up project, for the choices that come from the code of the project. */
export const SAMPLE_TABLES = [
  {
    kind: "table",
    name: "orders",
    path: "apps/api/src/orders.table.ts",
    columns: ["id", "status", "total"],
  },
  {
    kind: "table",
    name: "clients",
    path: "apps/api/src/clients.table.ts",
    columns: ["id", "name", "email"],
  },
].map((table) => ({
  ...table,
  columns: table.columns.map((name) => ({ name, type: "text", nullable: false })),
}));

/**
 * Answers the calls of the screens from `state`, in the place of the network. A route the table
 * does not know is refused with its name and noted by `unknown`, never answered with nothing.
 */
export function installPreviewFetch(options: {
  state: () => PreviewState;
  memory: Map<string, string>;
  unknown: (error: UnknownRoute) => void;
  seen?: (call: { method: string; path: string }) => void;
  base?: string;
}) {
  const routes = routesOf(options.state, options.memory, options.seen ?? (() => {}));
  const base = options.base ?? "/api";
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      window.location.href,
    );
    // What is not an API call (the page, its scripts, the state of the folder) goes where it goes.
    if (!url.pathname.startsWith(`${base}/`)) return original(input, init);
    const path = url.pathname.slice(base.length);
    const method = (init?.method ?? "GET").toUpperCase();
    const route = routes.find((each) => each.method === method && each.path.test(path));
    if (!route) {
      const error = new UnknownRoute(method, path);
      options.unknown(error);
      return json(501, { statusCode: 501, problem: "preview_unsupported", message: error.message });
    }
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const answer = route.handle({ url, body, params: [] });
    return answer instanceof Response ? answer : json(200, answer);
  };
  return () => {
    window.fetch = original;
  };
}

/** The functions of the generated client the preview answers, for the test that checks them all. */
export const ROUTE_NAMES = routesOf(
  () => ({}) as PreviewState,
  new Map(),
  () => {},
).map((route) => route.name);
