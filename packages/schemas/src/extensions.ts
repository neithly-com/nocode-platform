import { z } from "zod";

import { applicationTypeSchema } from "./projects";
import { branchNameSchema } from "./repository";
import { say } from "./say";

// The extensions of an instance (ADR 0036), as the API and the console share them: each imported
// from a folder of a public GitHub repository. The tool ships none.

/**
 * A public GitHub repository, as `owner/name`: also taken as its address, with or without
 * `https://`, `www.` or `.git`.
 */
export const githubRepositorySchema = z
  .string()
  .trim()
  .transform((text) =>
    text
      .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, ""),
  )
  .pipe(
    z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, {
      error: () => say("extension.repository"),
    }),
  );

/** A folder of a repository, relative, `""` for its root. */
const repositoryFolder = z
  .string()
  .trim()
  .max(200)
  .transform((text) => text.replace(/^\/+|\/+$/g, ""))
  .refine((path) => !path.split("/").includes(".."), { error: () => say("extension.folder") });

/** A tag or a branch, as git names them. */
const gitRef = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/, { error: () => say("extension.ref") });

/** Where an installed extension came from: a folder of a GitHub repository, at a commit. */
export const extensionSourceSchema = z.object({
  repository: z.string(),
  folder: z.string(),
  ref: z.string(),
  commit: z.string(),
  installedAt: z.iso.datetime({ offset: true }),
});

/**
 * Who stands behind an extension: the tool's own (from the official repositories), or anyone's. A marketplace will add certified ones.
 */
export const EXTENSION_TIERS = ["official", "community"] as const;

/** The kinds of extension (ADR 0051): a kind of application, or a module added to applications. */
export const EXTENSION_KINDS = ["app-kind", "module"] as const;

/** Why an extension of a repository cannot be installed, as the console says it. */
export const EXTENSION_REFUSALS = [
  "invalid_extension",
  "built_in",
  "id_taken",
  "kind_taken",
  "registry_unavailable",
  "tool_too_old",
] as const;

/** An application of a project whose kind an extension brings. */
export const extensionUseSchema = z.object({
  projectId: z.string(),
  projectSlug: z.string(),
  projectName: z.string(),
  applicationId: z.string(),
  applicationName: z.string(),
  /** Its folder in `apps/`. */
  folder: z.string(),
});

export const extensionItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string().nullable(),
  type: z.enum(EXTENSION_KINDS),
  tier: z.enum(EXTENSION_TIERS),
  source: extensionSourceSchema,
  /** What the kind it brings is: null for a module, which brings none. */
  family: applicationTypeSchema.nullable(),
  language: z.string().nullable(),
  /** The kinds of application a module is added to (ADR 0051): none for a kind. */
  targets: z.array(z.string()),
  /** The booleans and choices that pick the plan of a module (ADR 0051), asked as it is added. */
  planSettings: z.array(
    z.object({
      name: z.string(),
      /** The options of a choice; none for a boolean. */
      options: z.array(z.string()),
      default: z.union([z.boolean(), z.string()]),
      /** Its label in English and French, when the extension gives one. */
      label: z.object({ en: z.string(), fr: z.string() }).nullable(),
    }),
  ),
  /** « Nouvelle application » can make an application of it. */
  model: z.boolean(),
  /** The tools its applications need, downloaded on first need. */
  tools: z.array(z.object({ name: z.string(), version: z.string() })),
  uses: z.array(extensionUseSchema),
  /**
   * The icon and the banner its author gives, as the address that serves them; null when it has
   * none, or when the file is not one the tool may show.
   */
  icon: z.string().nullable(),
  banner: z.string().nullable(),
});
export type ExtensionItem = z.infer<typeof extensionItemSchema>;

export const extensionsSchema = z.object({
  extensions: z.array(extensionItemSchema),
  /** The projects whose applications were not read (no executor answering): their uses are not told. */
  unread: z.number().int(),
});

/** Where an extension is imported from. Without `ref`, its latest tag, or its default branch. */
export const extensionSourceQuerySchema = z.object({
  repository: githubRepositorySchema,
  ref: gitRef.optional(),
});
export type ExtensionSourceQuery = z.output<typeof extensionSourceQuerySchema>;

/** What a repository offers at a ref: each folder with an `extension.json`. */
export const extensionSourcesSchema = z.object({
  repository: z.string(),
  defaultBranch: z.string(),
  /** Its tags, the latest first. */
  tags: z.array(z.string()),
  ref: z.string(),
  commit: z.string(),
  extensions: z.array(
    z.object({
      folder: z.string(),
      id: z.string().nullable(),
      name: z.string().nullable(),
      version: z.string().nullable(),
      description: z.string().nullable(),
      tools: z.array(z.object({ name: z.string(), version: z.string() })),
      /**
       * Why it cannot be installed: it does not parse, its id is a kind of the tool's own, or an
       * extension of that id comes from another repository.
       */
      problem: z.enum(EXTENSION_REFUSALS).nullable(),
      /** The version installed of the same extension, from this repository. */
      installed: z.string().nullable(),
      /**
       * When this tool is too old for it: the newest earlier tag whose version it accepts, to
       * install instead, if there is one among the recent tags.
       */
      compatible: z.object({ ref: z.string(), version: z.string() }).nullable(),
    }),
  ),
});

export const installExtensionSchema = z.object({
  repository: githubRepositorySchema,
  folder: repositoryFolder,
  ref: gitRef,
});
export type InstallExtension = z.infer<typeof installExtensionSchema>;

// ----- The marketplace (ADR 0051) -----

/** A version of an extension as the registry lists it, pinned to the commit of its release. */
export const marketplaceVersionSchema = z.object({
  version: z.string(),
  tag: z.string(),
  commit: z.string(),
  published: z.string().nullable(),
  /** Taken back by the registry: still listed, never offered. */
  revoked: z.boolean(),
  /** Checked by hand by the maintainers of the registry. */
  verified: z.boolean(),
  targets: z.array(z.string()),
  permissions: z.record(z.string(), z.array(z.string())),
  engines: z.record(z.string(), z.string()),
  /**
   * What an application type is made in, copied from its manifest by the registry: absent for a
   * module and while the registry does not publish them (an older index). Loose strings, so that a
   * family this tool does not know yet never drops the whole listing.
   */
  family: z.string().optional(),
  language: z.string().optional(),
  tools: z.array(z.object({ name: z.string(), version: z.string() })).optional(),
  /**
   * How the version knows other extensions (ADR 0091), copied from its manifest by the registry.
   * Absent while the registry does not publish them: the version is then taken to need nothing.
   */
  provides: z.array(z.string()).optional(),
  requires: z.array(z.record(z.string(), z.string())).optional(),
  conflicts: z.array(z.record(z.string(), z.unknown())).optional(),
  integrates: z.array(z.record(z.string(), z.string())).optional(),
  docs: z.object({
    icon: z.string().nullable(),
    banner: z.string().nullable(),
    screenshots: z.array(z.string()),
    readme: z.string().nullable(),
    changelog: z.string().nullable(),
    /** The README in other languages, by their code. */
    locales: z.record(z.string(), z.string()),
  }),
});

export const MARKETPLACE_BADGES = ["official", "verified"] as const;

/**
 * What says that an extension is no longer looked after (ADR 0093, #1605): its author in
 * `extension.json` or the registry in its entry, the registry winning. Never worked out by the tool.
 */
export const maintenanceSchema = z.object({
  status: z.literal("unmaintained"),
  message: z.string().max(300).optional(),
  /** `owner/name` of the extension to use instead. */
  replacedBy: z.string().optional(),
  /** The day it was said, `YYYY-MM-DD`. */
  since: z.string().optional(),
});

export const listedMaintenanceSchema = maintenanceSchema.extend({
  by: z.enum(["author", "registry"]),
});

/** What the index and the tool see by themselves: a hint, never a declaration. */
export const marketplaceSignalsSchema = z.object({
  /** The date of its newest release. */
  lastRelease: z.string().nullable(),
  /** No release for a year. */
  stale: z.boolean(),
  /** No version of it is accepted by this tool. */
  incompatible: z.boolean(),
});

/** The extension a declaration points to, when the registry lists it. */
export const marketplaceReplacementSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});

export const marketplaceItemSchema = z.object({
  /** `owner/name`. */
  id: z.string(),
  /** Its id in the instance, once installed. */
  key: z.string(),
  kind: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  author: z.string().nullable(),
  categories: z.array(z.string()),
  license: z.string().nullable(),
  homepage: z.string().nullable(),
  repository: z.string(),
  path: z.string(),
  icon: z.string().nullable(),
  badges: z.array(z.enum(MARKETPLACE_BADGES)),
  /** Not counted yet. */
  installs: z.number().nullable(),
  /** The newest version not revoked. */
  latest: z.string(),
  /** The newest version not revoked that this tool accepts: the one offered. */
  offered: z.string().nullable(),
  /** Said by the author or the registry: no longer maintained. Null when nobody said so. */
  maintenance: listedMaintenanceSchema.nullable(),
  /** The extension it names to use instead, when the registry lists it. */
  replacement: marketplaceReplacementSchema.nullable(),
  signals: marketplaceSignalsSchema,
  versions: z.array(marketplaceVersionSchema),
  /** The version installed in the instance from this listing, if any. */
  installed: z.string().nullable(),
});
export type MarketplaceItem = z.infer<typeof marketplaceItemSchema>;

export const marketplaceSchema = z.object({
  extensions: z.array(marketplaceItemSchema),
  /** When the registry was read. */
  fetchedAt: z.string(),
  /** The registry did not answer: this is the last list it gave. */
  stale: z.boolean(),
});

export const marketplaceDocsQuerySchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
});
export type MarketplaceDocsQuery = z.output<typeof marketplaceDocsQuerySchema>;

/** The README of a version, in the language asked when it has it, and its changelog. */
export const marketplaceDocsSchema = z.object({
  readme: z.string().nullable(),
  /** The language of the README given. */
  language: z.string().nullable(),
  changelog: z.string().nullable(),
});

// ----- The services the extensions ask of a project (ADR 0104) -----

export const serviceNameSchema = z.enum(["email", "files", "notify", "ai"]);
export type ServiceName = z.infer<typeof serviceNameSchema>;

/** Who answers each service named: the key of an extension of the branch, `project`, or null for nobody. */
const serviceAnswersSchema = z.partialRecord(serviceNameSchema, z.string().max(100).nullable());

/** The services each extension named may use, by its key. */
const allowedServicesSchema = z.record(z.string().max(100), z.array(serviceNameSchema).max(4));

/** Who can answer a service: an extension by its key, or the code of the project, with no name. */
const answererSchema = z.object({ key: z.string(), name: z.string().nullable() });

/** Choosing who answers the services of a branch, and who may use them: written as drafts. */
export const setProjectServicesSchema = z.object({
  branch: branchNameSchema,
  services: serviceAnswersSchema.optional(),
  /** In place of those it had: an extension left out keeps them. */
  allow: allowedServicesSchema.optional(),
});
export type SetProjectServices = z.infer<typeof setProjectServicesSchema>;

/** The services asked for on a branch, its drafts included. */
export const projectServicesSchema = z.object({
  branch: z.string(),
  services: z.array(
    z.object({
      service: serviceNameSchema,
      who: answererSchema.nullable(),
      options: z.array(answererSchema),
      askedBy: z.array(
        z.object({
          key: z.string(),
          id: z.string(),
          name: z.string(),
          allowed: z.boolean(),
          /** Its applications where no one answers: who is chosen is not in them. */
          unanswered: z.array(z.string()),
        }),
      ),
    }),
  ),
});
export type ProjectServices = z.infer<typeof projectServicesSchema>;

// ----- The modules of a project (ADR 0051) -----

/** Adding a module to applications of a project, from a branch, with its settings. */
export const addExtensionSchema = z.object({
  branch: branchNameSchema,
  /** The folders in `apps/` of the applications it is added to. */
  apps: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/))
    .min(1)
    .max(20),
  /** The booleans and choices that pick its plan; a setting left out takes its default. */
  settings: z.record(z.string(), z.union([z.boolean(), z.string()])).default({}),
  /**
   * The address all its routes are mounted under, after the prefix of the project (`/billing`). Left
   * out, an update keeps the one it has; an empty string takes it away.
   */
  baseAddress: z
    // Same rule as `BASE_ADDRESS` of `@repo/extensions` (lock.ts): this package cannot import it.
    .union([z.literal(""), z.string().regex(/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/)])
    .optional(),
  /**
   * What is renamed of its tables, by the name the module gives them: the name in the database, and
   * the name of columns by their key in the code. Taken on a first add; an update keeps what the project has.
   */
  tables: z
    .record(
      z.string().max(100),
      z.object({
        name: z.string().max(100).optional(),
        columns: z.record(z.string().max(100), z.string().max(100)).optional(),
      }),
    )
    .optional(),
  /**
   * The extension chosen for each capability it asks for, by capability (ADR 0091): `auth.user@1`
   * to `neithly-com/basic-auth`. The tool never chooses between several.
   */
  use: z.record(z.string().max(100), z.string().max(100)).optional(),
  /**
   * The person read the reasons of the conflicts that an extension nobody verified declares, and
   * goes on. Only the console sends it; an extension a verified author declared stays refused.
   */
  allowDeclared: z.boolean().optional(),
  /**
   * The services each extension written may use (ADR 0104), by its key, in place of those it had.
   * One left out keeps what was agreed to, and a new service waits.
   */
  allow: allowedServicesSchema.optional(),
  /** Who answers a service from now on: see `setProjectServicesSchema`. */
  services: serviceAnswersSchema.optional(),
});
export type AddExtension = z.infer<typeof addExtensionSchema>;

/**
 * The code and values of the sentences of `problems` and `warnings` that the console says in its
 * own words (`@repo/extensions/messages`).
 */
const saidSchema = z.array(
  z.object({
    text: z.string(),
    /** The code, and the values of the sentence by name. */
    message: z.object({ code: z.string() }).catchall(z.union([z.string(), z.array(z.string())])),
  }),
);

/** What adding a module would write, before anything is: what the console shows. */
export const extensionPreviewSchema = z.object({
  /** The key of the plan the settings pick. */
  plan: z.string(),
  settings: z.record(z.string(), z.union([z.boolean(), z.string()])),
  /** The version on the branch, for an update; null when the module is not there yet. */
  installed: z.string().nullable(),
  /** The address all its routes are mounted under, null when it has none. */
  baseAddress: z.string().nullable(),
  /**
   * The routes of the extension that a route of the project answers already (in the applications
   * it is added to): the extension's would never be called. A warning, not a refusal.
   */
  takenRoutes: z.array(
    z.object({
      method: z.string(),
      path: z.string(),
      project: z.object({ method: z.string(), path: z.string(), file: z.string() }),
    }),
  ),
  /**
   * The files both the person and the new version changed on the same lines: written with
   * conflict markers, to solve in the editor before the branch is merged.
   */
  conflicts: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), change: z.enum(["added", "changed", "removed"]) })),
  tables: z.array(z.string()),
  /** The same tables with their columns, for the person to rename: the name the module gives, and the current one. */
  renamable: z.array(
    z.object({
      original: z.string(),
      name: z.string(),
      columns: z.array(
        // `type` is the Drizzle function of the column (`uuid`, `text`): the console says it in words.
        z.object({ key: z.string(), name: z.string(), type: z.string() }),
      ),
    }),
  ),
  routes: z.array(z.object({ method: z.string(), path: z.string() })),
  env: z.array(z.object({ name: z.string(), secret: z.boolean() })),
  providers: z.array(z.object({ kind: z.string(), name: z.string() })),
  /** The hook points it plugs into (ADR 0076), by their name: the console says what each is. */
  hooks: z.array(
    z.object({
      at: z.string(),
      /** The names of the extensions that run there before it, and after it. */
      before: z.array(z.string()),
      after: z.array(z.string()),
    }),
  ),
  dependencies: z.array(z.string()),
  /** The services the extensions written ask for (ADR 0104), as they would be. */
  services: z.array(
    z.object({
      extension: z.string(),
      extensionName: z.string(),
      service: serviceNameSchema,
      /** What the branch says now of its use; null for a service it does not ask for yet. */
      allowed: z.boolean().nullable(),
      who: answererSchema.nullable(),
      options: z.array(answererSchema),
      /** Its applications where no one answers. */
      unanswered: z.array(z.string()),
    }),
  ),
  /** The updates among them that lose a name the project has (#1970): rows, values or choices with it. */
  updates: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      from: z.string(),
      to: z.string(),
      /** `owner/repository`, where a problem is reported to the author. */
      repository: z.string(),
      gone: z.array(
        z.object({
          kind: z.enum(["table", "column", "variable", "setting"]),
          /** The table of a column. */
          table: z.string().nullable(),
          name: z.string(),
        }),
      ),
      /** The changelog of the versions gone through, the newest first; `names` are those of `gone` it says, a column as `table.column`. */
      notes: z.array(
        z.object({
          version: z.string(),
          date: z.string().nullable(),
          text: z.string(),
          names: z.array(z.string()),
        }),
      ),
      /** The versions gone through of which the changelog says nothing. */
      silent: z.array(z.string()),
    }),
  ),
  /** The extensions it writes, dependencies first, the one asked for last (ADR 0091). */
  set: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      name: z.string(),
      version: z.string(),
      action: z.enum(["add", "update", "keep"]),
      /** Asked for, or brought by an extension that needs it. */
      reason: z.enum(["chosen", "dependency"]),
      /** The keys of the extensions that need it. */
      requiredBy: z.array(z.string()),
      follows: z.array(z.string()),
      verified: z.boolean(),
      /** Where to import it from first, when the instance does not have this version yet. */
      importFrom: z
        .object({ repository: z.string(), folder: z.string(), ref: z.string() })
        .nullable(),
    }),
  ),
  /** Capabilities asked for that several extensions give: the person chooses one (`use`). */
  choices: z.array(
    z.object({
      capability: z.string(),
      options: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          version: z.string(),
          verified: z.boolean(),
          installed: z.boolean(),
        }),
      ),
    }),
  ),
  /** Capabilities the project gives already, and by which extension. */
  satisfied: z.array(z.object({ capability: z.string(), by: z.string(), version: z.string() })),
  /** What an extension of the set declares it cannot live with. */
  declaredConflicts: z.array(
    z.object({
      by: z.string(),
      against: z.string(),
      reason: z.object({ en: z.string(), fr: z.string() }),
      overridable: z.boolean(),
    }),
  ),
  /** The extensions that adapt to another one, and whether it is there. */
  adaptations: z.array(
    z.object({
      extension: z.string(),
      to: z.string(),
      range: z.string().nullable(),
      active: z.boolean(),
    }),
  ),
  /** Why it cannot be added as asked: nothing would be written. */
  problems: z.array(z.string()),
  /** What to know, which does not stop it. */
  warnings: z.array(z.string()),
  said: saidSchema,
});
export type ExtensionPreview = z.infer<typeof extensionPreviewSchema>;

/** Removing a module from a project (ADR 0051), from a branch: its tables kept unless asked. */
export const removeProjectExtensionSchema = z
  .object({
    branch: branchNameSchema,
    /** Its tables go too, with their rows, at the next migration. */
    deleteTables: z.boolean().default(false),
    /** The slug of the module typed again: needed to delete its tables. */
    confirm: z.string().max(100).optional(),
    /** Also remove the extensions that need it, those that need them first (ADR 0091). */
    withDependants: z.boolean().default(false),
  })
  .refine((body) => !body.deleteTables || body.confirm !== undefined, {
    message: "Type the name of the module to delete its tables",
    path: ["confirm"],
  });
export type RemoveProjectExtension = z.infer<typeof removeProjectExtensionSchema>;

/** What removing a module would write. */
export const extensionRemovalSchema = z.object({
  /** The extensions of the project that need it, with their names: removed too with `withDependants`. */
  neededBy: z.array(z.object({ key: z.string(), name: z.string() })),
  /** The extensions that go, in the order they go. */
  removes: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), change: z.enum(["added", "changed", "removed"]) })),
  tables: z.array(z.object({ name: z.string(), kept: z.boolean() })),
  problems: z.array(z.string()),
  warnings: z.array(z.string()),
  said: saidSchema,
  /**
   * What the extensions that go say of their removal (ADR 0091), each in the languages of the
   * console: the dialog shows its own language, else English.
   */
  notices: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      title: z.record(z.string(), z.string()),
      text: z.record(z.string(), z.string()),
      /** What closes, read from the files of the extension on the branch (mockup 9a). */
      list: z
        .object({
          columns: z.array(z.record(z.string(), z.string())),
          /** A cell is a text, or the same words by language. */
          rows: z.array(z.array(z.union([z.string(), z.record(z.string(), z.string())]))),
        })
        .optional(),
    }),
  ),
});
export type ExtensionRemoval = z.infer<typeof extensionRemovalSchema>;

/** The branch that holds a module added, to merge from the editor. */
export const addedExtensionSchema = z.object({
  branch: z.string(),
  /** The files written as drafts of the branch: the tool commits nothing, the developer does. */
  files: z.array(z.string()),
  /** The extensions written, dependencies first. */
  extensions: z.array(z.string()),
});

/** What the person changes on a route of a module (ADR 0051): kept apart from its files. */
export const routeOverrideSchema = z.object({
  path: z
    .string()
    .regex(/^\/[A-Za-z0-9/:_.-]*$/)
    .max(200)
    .optional(),
  access: z
    .union([
      z.enum(["public", "key", "user"]),
      z.object({
        role: z
          .string()
          .regex(/^[a-z][a-z0-9_-]*$/)
          .max(40),
      }),
    ])
    .optional(),
  /** Its own limit; null for none. */
  rateLimit: z
    .object({
      requests: z.int().min(1).max(100_000),
      seconds: z.int().min(1).max(86_400),
    })
    .nullable()
    .optional(),
});

/** The overrides of the routes of a module on a branch, by `METHOD /path` as it says them. */
export const setRouteOverridesSchema = z.object({
  branch: branchNameSchema,
  overrides: z.record(z.string().max(220), routeOverrideSchema),
});
export type SetRouteOverrides = z.infer<typeof setRouteOverridesSchema>;

/** The modules of a branch of a project, as its lock file says. */
export const projectExtensionsSchema = z.object({
  branch: z.string(),
  extensions: z.array(
    z.object({
      slug: z.string(),
      id: z.string(),
      version: z.string(),
      apps: z.array(z.string()),
      settings: z.record(z.string(), z.union([z.boolean(), z.string()])),
      tables: z.array(z.string()),
      routes: z.array(z.object({ method: z.string(), path: z.string() })),
      /** What it answers for in the application: `auth`, who is signed in. */
      providers: z.array(z.object({ kind: z.string(), name: z.string() })),
      /** What the person changed on its routes, by `METHOD /path`. */
      overrides: z.record(z.string(), routeOverrideSchema),
      /** Asked for by the person, or brought by another extension that needs it (ADR 0091). */
      reason: z.enum(["chosen", "dependency"]),
      /** The capabilities it gives, and what it needs, as the lock copied them. */
      provides: z.array(z.string()),
      requires: z.array(z.record(z.string(), z.string())),
    }),
  ),
});
export type ProjectExtensions = z.infer<typeof projectExtensionsSchema>;

/** The official repository under the name it had, which the sources written before still hold. */
const OLD_REPOSITORIES: Record<string, string> = {
  "neithly-com/nocode-platform-extensions": "neithly-com/neithly-studio-extensions",
};

/** The name a repository has today, when it is one the official repository had. */
export function currentRepository(repository: string): string {
  return OLD_REPOSITORIES[repository.toLowerCase()] ?? repository;
}

/** Whether two `owner/name` are one repository: GitHub ignores their case, and follows a rename. */
export function sameRepository(left: string, right: string): boolean {
  return currentRepository(left).toLowerCase() === currentRepository(right).toLowerCase();
}
