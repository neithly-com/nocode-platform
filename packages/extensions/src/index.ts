/**
 * The kinds of application the platform knows (ADR 0032): how it recognises one in `apps/<id>`,
 * what family it belongs to, and what it can do. The rest of the platform asks a kind or a family
 * what it can do, never which framework it is. TypeScript's kinds are built in; those of other
 * languages (FastAPI) come from extensions (`./extension`), which the servers read at startup and
 * pass to the functions here.
 */
import { EVENTS_POINT } from "./event-files";
import { TABLE_POINTS } from "./table-needs";

/**
 * What an application is to the console: an API or a web app. It is what the platform keeps of an
 * application today (`applications.type`); the kind itself is kept from ADR 0032's step 4.
 */
export const APPLICATION_FAMILIES = ["api", "web"] as const;
export type ApplicationFamily = (typeof APPLICATION_FAMILIES)[number];

/**
 * What an application can do for the platform.
 *
 * - `admin`: it serves the admin API, `/admin/v1`, behind the key of its environment: its
 *   description, its runs, its data, its measures, its logs and, in development, the test mode.
 *   Without it, the platform only asks its address whether it answers.
 */
export const CAPABILITIES = ["admin"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** A kind of application. */
export type AppKind = {
  /** Its identifier, fixed: what the platform will keep of an application. */
  id: string;
  /** Its name, that of its framework: the same in every language. */
  label: string;
  family: ApplicationFamily;
  /**
   * The language its code is written in. TypeScript is the platform's own: its kinds share the
   * packages of the project, and the editor reads their code. A kind of another language is a
   * guest: it brings its own libraries in its folder, and the platform builds, runs and watches it.
   */
  language: string;
  capabilities: readonly Capability[];
  /**
   * How its folder is recognised without saying it: by the dependencies of its manifest, all of
   * them needed. The kinds are tried in their order in `APP_KINDS`: the more specific first. A
   * kind without it is recognised only when the manifest names it (`kindOfManifest`).
   * `or`: another set of dependencies, all of them needed too, that tells the kind as well.
   */
  detect?: {
    manifest: "package.json";
    dependencies: readonly string[];
    or?: readonly string[] | undefined;
  };
  /**
   * How Dev runs it from its folder, once the project is built: none, Dev does not run it. A
   * command is its program then its arguments; `node` is the executor's own Node.
   */
  run?: {
    /** The file its build leaves: without it, the folder was not built (a version before it). */
    built: string;
    start: readonly string[];
    /** What applies the migrations of the project once, before it starts, and the file it needs. */
    migrate?: { requires: string; command: readonly string[] };
  };
  /**
   * The tools its commands need that the tool's image does not hold (a guest's language, its
   * package manager): the executor installs each on first need, and puts it on their PATH.
   */
  toolchain?: readonly Tool[];
  /**
   * The language server the editor reads its files with, a guest's own (TypeScript is the
   * project's `tsc`): run from the folder of the application once it is built (`run.built`), with
   * its environment (`.venv/bin` first on the PATH, where there is one) and its toolchain.
   */
  languageServer?: LanguageServer;
  /** Where an extension can plug into its applications (ADR 0076): none, it takes no extension. */
  hookPoints?: readonly HookPoint[];
};

/**
 * A place of an application, or of the project, where an extension plugs in (ADR 0076): its name
 * and version, `api.routes@1`, and the operation of a plan that reaches it. What an extension relies
 * on there may gain an option; anything that could break one takes the next version, beside this.
 * The console says what each one for `hook` lets an extension do (`add-module-dialog.tsx`).
 */
export type HookPoint = {
  id: `${string}@${number}`;
  operation:
    | "route"
    | "provider"
    | "node"
    | "event"
    | "workflow"
    | "table"
    | "type"
    | "people"
    | "hook";
  /** For the operation `provider`, the kind of provider it takes. */
  provider?: string;
  /** The first version of the tool that has it: what an extension that needs it asks for. */
  since?: string;
  /** What a file that hooks into it imports from the framework, in the catalog of the project. */
  dependencies?: readonly string[];
  /** The TypeScript configuration of the project those files need, such as for their decorators. */
  tsconfig?: string;
};

/**
 * A language server over its standard input and output: its command, and the files it reads, by
 * the language id of the protocol (`python`) and their extensions (`py`).
 */
export type LanguageServer = {
  command: readonly string[];
  languageId: string;
  extensions: readonly string[];
};

/**
 * A tool a kind needs, as an archive to download for each platform the executor runs on
 * (`<process.platform>-<process.arch>`, as `linux-x64`). On a platform it does not list, the
 * commands find the tool on the PATH of the machine, as on a developer's.
 */
export type Tool = {
  name: string;
  version: string;
  /** Variables its commands get with it, as those that keep uv on the Python of the toolchain. */
  env?: Readonly<Record<string, string>>;
  downloads: Readonly<Record<string, ToolDownload>>;
};

/** A `.tar.gz` checked by its SHA-256, and the folder of its programs, inside it once unpacked. */
export type ToolDownload = { url: string; sha256: string; bin: string };

/** An API of the tool: NestJS, and the engine whose admin API it serves. */
const nestjs: AppKind = {
  id: "nestjs",
  label: "NestJS",
  family: "api",
  language: "typescript",
  capabilities: ["admin"],
  detect: {
    manifest: "package.json",
    dependencies: ["@nestjs/core", "@repo/workflow"],
    // An API of a project with no engine (ADR 0025): it lists `vite`, for its tests, and would
    // be read as a site.
    or: ["@nestjs/core", "@repo/env"],
  },
  run: {
    built: "dist/main.js",
    start: ["node", "dist/main.js"],
    // Generated APIs since 2026-12-14; they share the migrations of @repo/db.
    migrate: { requires: "dist/migrate.js", command: ["node", "dist/migrate.js"] },
  },
  hookPoints: [
    { id: "api.routes@1", operation: "route" },
    { id: "api.auth@1", operation: "provider", provider: "auth" },
    { id: "api.roles@1", operation: "provider", provider: "roles" },
    { id: "api.services@1", operation: "provider", provider: "service" },
    { id: "workflow.nodes@1", operation: "node" },
    { id: EVENTS_POINT, operation: "event", since: "2026.12.27" },
    {
      id: "nestjs.imports@1",
      operation: "hook",
      since: "2026.12.23",
      dependencies: ["@nestjs/common", "@nestjs/core"],
      tsconfig: "@repo/tsconfig/nest.json",
    },
    {
      id: "api.request@1",
      operation: "hook",
      since: "2026.12.23",
    },
    {
      id: "api.person-created@1",
      operation: "hook",
      since: "2026.12.25",
    },
    {
      id: "api.simulation@1",
      operation: "hook",
      since: "2026.12.25",
    },
  ],
};

/** A site, built by Vite. */
const vite: AppKind = {
  id: "vite",
  label: "Vite",
  family: "web",
  language: "typescript",
  capabilities: [],
  detect: { manifest: "package.json", dependencies: ["vite"] },
};

/** The built-in kinds, those of TypeScript, in the order they are tried on a folder. */
export const APP_KINDS: readonly AppKind[] = [nestjs, vite];

/** The hook points of a project whatever its applications: those of the base of the generator. */
export const PROJECT_HOOK_POINTS: readonly HookPoint[] = [
  { id: "db.tables@1", operation: "table" },
  ...TABLE_POINTS,
];

/** The hook point of this name, whatever declares it. */
export const hookPoint = (id: string): HookPoint | undefined =>
  [...PROJECT_HOOK_POINTS, ...APP_KINDS.flatMap((kind) => kind.hookPoints ?? [])].find(
    (point) => point.id === id,
  );

/** The dependencies a `package.json`, parsed, lists: those of development too. */
export function dependenciesOf(manifest: Record<string, unknown>): Set<string> {
  return new Set(
    ["dependencies", "devDependencies"].flatMap((key) => {
      const listed = manifest[key];
      return typeof listed === "object" && listed !== null ? Object.keys(listed) : [];
    }),
  );
}

/** The kind of a folder whose manifest lists these dependencies; none: it is of no kind known. */
export function detectKind(
  manifest: NonNullable<AppKind["detect"]>["manifest"],
  dependencies: ReadonlySet<string>,
  kinds: readonly AppKind[] = APP_KINDS,
): AppKind | undefined {
  return kinds.find(
    (kind) =>
      kind.detect !== undefined &&
      kind.detect.manifest === manifest &&
      [kind.detect.dependencies, kind.detect.or].some((names) =>
        names?.every((name) => dependencies.has(name)),
      ),
  );
}

/**
 * The kind of a folder by its `package.json`, parsed: the one its `neithly-studio.kind` names, which the
 * tool writes in the folders it makes, else the one its dependencies tell, among `kinds`: the
 * built-in ones and those of the extensions installed. A name no kind has tells nothing: an
 * extension removed, say.
 */
export function kindOfManifest(
  manifest: Record<string, unknown>,
  kinds: readonly AppKind[] = APP_KINDS,
): AppKind | undefined {
  const OLD_declared = manifest["nocode"];
  const declared = manifest["neithly-studio"] ?? OLD_declared;
  if (typeof declared === "object" && declared !== null && !Array.isArray(declared)) {
    const named = kinds.find((kind) => kind.id === (declared as Record<string, unknown>)["kind"]);
    if (named) return named;
  }
  return detectKind("package.json", dependenciesOf(manifest), kinds);
}

/**
 * Whether the applications of a family can do this. As long as the platform keeps only the
 * family, it is so when every kind of that family can: the built-in ones, which an extension of
 * the same family must match (`./extension` holds it to it).
 */
export function familyCan(family: ApplicationFamily, capability: Capability): boolean {
  const kinds = APP_KINDS.filter((kind) => kind.family === family);
  return kinds.length > 0 && kinds.every((kind) => kind.capabilities.includes(capability));
}

/** Whether an application, by its family, serves the admin API. */
export function servesAdmin(application: { type: ApplicationFamily }): boolean {
  return familyCan(application.type, "admin");
}
