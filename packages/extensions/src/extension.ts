import { z } from "zod";

import { isCapability } from "./capabilities";
import { APPLICATION_FAMILIES, type AppKind, CAPABILITIES } from "./index";
import { HOOK_POINT } from "./plan";
import { removalMessageSchema } from "./screens";
import { parseRange } from "./versions";

/**
 * An extension (ADR 0036, 0051): a folder whose `extension.json` says its kind, then what that kind
 * needs. Every extension, whatever its kind, has this one format and is installed in one place;
 * `app-kind`, a kind of application in another language than TypeScript, is the first kind.
 */

/** Lowercase words joined by dashes: what an extension, and the kind it brings, is known by. */
const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const command = z.array(z.string().min(1)).min(1);

/** A folder inside the archive: relative, without `..`. */
const inside = z
  .string()
  .min(1)
  .refine((path) => !path.startsWith("/") && !path.split(/[\\/]/).includes(".."), {
    message: "A folder inside the archive",
  });

const tool = z.object({
  name: z.string().regex(ID).max(40),
  version: z
    .string()
    .regex(/^[0-9A-Za-z.+_-]+$/)
    .max(40),
  // Neither the PATH nor HOME, which the executor sets itself.
  env: z
    .record(
      z
        .string()
        .regex(/^[A-Z][A-Z0-9_]*$/)
        .refine((name) => !["PATH", "HOME"].includes(name), {
          message: "PATH and HOME are the executor's",
        }),
      z.string(),
    )
    .optional(),
  downloads: z.record(
    z.string().regex(/^[a-z0-9]+-[a-z0-9]+$/),
    z.object({
      url: z.url({ protocol: /^https$/ }),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      bin: inside,
    }),
  ),
});

/** What an extension of kind `app-kind` brings: a kind of application, its tools and its server. */
const appKindBlock = z
  .object({
    family: z.enum(APPLICATION_FAMILIES),
    language: z.string().regex(ID),
    capabilities: z.array(z.enum(CAPABILITIES)),
    run: z
      .object({
        built: z.string().min(1),
        start: command,
        migrate: z.object({ requires: z.string().min(1), command }).optional(),
      })
      .optional(),
    toolchain: z.array(tool).optional(),
    languageServer: z
      .object({
        command,
        languageId: z.string().regex(ID),
        extensions: z.array(z.string().regex(/^[a-z0-9]+$/)).min(1),
      })
      .optional(),
  })
  // The console asks a family what it can do: every API serves the admin API, every API runs.
  .refine((kind) => kind.family !== "api" || kind.capabilities.includes("admin"), {
    message: "An API serves the admin API: its capabilities list admin",
  })
  .refine((kind) => kind.family !== "api" || kind.run !== undefined, {
    message: "An API says how Dev runs it",
  })
  // It starts once the folder is built: what says it is.
  .refine((kind) => kind.languageServer === undefined || kind.run !== undefined, {
    message: "A kind with a language server says how its folder is built (run.built)",
  });

/** The manifest of ADR 0036, before ADR 0051: no `manifest`, a `type`, a short id. Still read. */
const manifest1 = z.object({
  id: z.string().regex(ID).max(40),
  name: z.string().min(1).max(60),
  version: z.string().min(1).max(40),
  /** One sentence, shown on its card. */
  description: z.string().max(200).optional(),
  type: z.literal("app-kind"),
  appKind: appKindBlock,
});

/** The owner of its GitHub repository, then its name: `neithly-com/fastapi`. */
const QUALIFIED_ID = /^[A-Za-z0-9-]{1,39}\/[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** SemVer, as its release is tagged. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const label = z.object({ en: z.string().min(1).max(80), fr: z.string().min(1).max(80) });
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** The oldest version of the tool an extension needs: the tool's versions are dates. */
const ENGINE = /^>=\s*v?(\d{4})\.(\d{2})\.(\d{2})$/;
const engine = z.string().regex(ENGINE, "A version of the tool, as >=YYYY.MM.DD");

/**
 * A setting asked at install (ADR 0051). Only a boolean or a choice changes the plan; a string, a
 * number or a secret becomes an environment variable, so the plans of a version stay few.
 */
const settingSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("boolean"),
    default: z.boolean().optional(),
    label: label.optional(),
  }),
  z
    .object({
      type: z.literal("choice"),
      options: z.array(z.string().regex(ID)).min(2).max(16),
      default: z.string().optional(),
      label: label.optional(),
    })
    .refine((choice) => choice.default === undefined || choice.options.includes(choice.default), {
      message: "The default is one of the options",
    }),
  z.object({
    type: z.literal("string"),
    env: z.string().regex(ENV_NAME),
    default: z.string().max(1000).optional(),
    label: label.optional(),
  }),
  z.object({
    type: z.literal("number"),
    env: z.string().regex(ENV_NAME),
    default: z.number().optional(),
    label: label.optional(),
  }),
  z.object({
    type: z.literal("secret"),
    env: z.string().regex(ENV_NAME),
    /** Generated at install, that many random bytes, when the person gives none. */
    generate: z.number().int().min(16).max(128).optional(),
    label: label.optional(),
  }),
]);
export type ExtensionSetting = z.infer<typeof settingSchema>;

/** The most combinations of plan settings a version may have: past it, a setting is a variable. */
export const MAX_PLANS = 32;

/** What its plan settings make: the product of the options of each. */
export function planCount(settings: Record<string, ExtensionSetting>) {
  return Object.values(settings).reduce(
    (count, setting) =>
      setting.type === "boolean"
        ? count * 2
        : setting.type === "choice"
          ? count * setting.options.length
          : count,
    1,
  );
}

const url = z.url({ protocol: /^https$/ });

/**
 * How extensions know each other (ADR 0091). Strict objects: a key the tool does not read, such as
 * `optional`, is refused rather than dropped, since it would promise something nothing does.
 */
const CAPABILITY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+@[1-9]\d*$/;
const range = z
  .string()
  .max(60)
  .refine((text) => parseRange(text) !== undefined, {
    message: "A version range: 1.2.0, ^1.2.0, ~1.2.0 or comparators (>=1.0.0 <2.0.0)",
  });
const capabilityName = z.string().regex(CAPABILITY).refine(isCapability, {
  message: "Only the capabilities the tool names, for now",
});
/** An extension of the registry or of the project, by its owner and its name. */
const extensionRef = z.string().regex(QUALIFIED_ID).max(81);

const requirement = z.union([
  z.strictObject({ extension: extensionRef, range: range.optional() }),
  z.strictObject({ capability: capabilityName }),
]);
export type ExtensionRequirement = z.infer<typeof requirement>;

/** An extension that this one adapts to when it is there, and never needs. */
const integration = z.strictObject({ extension: extensionRef, range: range.optional() });

const conflict = z.union([
  z.strictObject({ extension: extensionRef, range: range.optional(), reason: label }),
  z.strictObject({ capability: capabilityName, reason: label }),
]);
export type ExtensionConflict = z.infer<typeof conflict>;

const relations = {
  /** What it gives to the extensions that ask for it. */
  provides: z.array(capabilityName).max(10).optional(),
  /** What it cannot work without: an extension in a range of versions, or a capability. */
  requires: z.array(requirement).max(10).optional(),
  /** What it never lives with: a reason in both languages, shown to the person. */
  conflicts: z.array(conflict).max(10).optional(),
  /** What it adapts to when installed: never asked for, never an obstacle to removing it. */
  integrates: z.array(integration).max(10).optional(),
  /** What the person reads before removing it: what closes or stops working (ADR 0091). */
  removal: removalMessageSchema.optional(),
};

/** The block an author or the registry writes: the registry repeats this shape in its entries. */
const maintenanceBlock = z
  .object({
    status: z.literal("unmaintained"),
    /** One sentence for the people who use it. */
    message: z.string().min(1).max(300).optional(),
    /** `owner/name` of the extension to use instead. */
    replacedBy: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}$/)
      .optional(),
    since: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();

/** What every manifest 2 has, whatever its kind (ADR 0051). */
const common = {
  manifest: z.literal(2),
  id: z.string().regex(QUALIFIED_ID).max(81),
  name: z.string().min(1).max(60),
  version: z.string().regex(SEMVER).max(40),
  /** One sentence, shown on its card. */
  description: z.string().min(1).max(200).optional(),
  categories: z.array(z.string().regex(ID)).max(5).optional(),
  keywords: z.array(z.string().min(1).max(30)).max(20).optional(),
  author: z.string().min(1).max(100).optional(),
  /** An SPDX id. */
  license: z
    .string()
    .regex(/^[A-Za-z0-9.+ ()-]+$/)
    .max(100)
    .optional(),
  repository: url.optional(),
  homepage: url.optional(),
  icon: inside.optional(),
  banner: inside.optional(),
  screenshots: z.array(inside).max(10).optional(),
  docs: z
    .object({
      readme: inside.optional(),
      changelog: inside.optional(),
      /** The README in another language, by its code: `{ "fr": "README.fr.md" }`. */
      locales: z.record(z.string().regex(/^[a-z]{2}$/), inside).optional(),
    })
    .optional(),
  engines: z
    .object({
      /** The oldest version of the tool that can install it: `>=2026.12.20` (versions are dates). */
      "neithly-studio": engine.optional(),
      /** The key before the rename: still read, by `toolEngine`. */
      nocode: engine.optional(),
      /** The version of the screen vocabulary (`ui@1`) its screens are written in (ADR 0090). */
      ui: z
        .string()
        .regex(/^[1-9]\d*$/)
        .optional(),
      /** The version of the plan format its plans follow. */
      plan: z
        .string()
        .regex(/^[1-9]\d*$/)
        .optional(),
    })
    .optional(),
  /**
   * Says that the author no longer looks after it, and what to use instead (ADR 0093). Read by
   * the registry from the manifest of a release; the tool never guesses it.
   */
  maintenance: maintenanceBlock.optional(),
  /** The kinds of application it can be added to; the others are greyed out. */
  targets: z.array(z.string().regex(ID)).optional(),
  settings: z.record(z.string().regex(/^[a-z][A-Za-z0-9]*$/), settingSchema).optional(),
  /**
   * The columns of its tables that hold a secret (a password hash), by the file of the table in
   * its package and the key of each column in the code. The tool gives them to nobody, whatever
   * the role, and writes them in the lock so that a later update of the tool still knows them.
   */
  secretColumns: z
    .record(inside, z.array(z.string().regex(/^[a-z][A-Za-z0-9]*$/)).min(1))
    .optional(),
  ...relations,
  /** What it touches, shown before it is installed. */
  permissions: z
    .object({
      tables: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).optional(),
      routes: z.array(z.string().regex(/^(GET|POST|PUT|PATCH|DELETE) \/\S*$/)).optional(),
      env: z.array(z.string().regex(ENV_NAME)).optional(),
      network: z.array(z.string().regex(/^[a-z0-9.-]+$/)).optional(),
      /** The hook points it plugs into, by name (ADR 0076). */
      hooks: z.array(z.string().regex(HOOK_POINT)).optional(),
      /** The events it sends, by the name of their file (ADR 0097): `payment-received`. */
      events: z.array(z.string().regex(ID)).optional(),
      /** The services it asks of the project, by name (ADR 0104): `email`. */
      asks: z.array(z.string().regex(ID)).optional(),
      /** The services it can answer. */
      answers: z.array(z.string().regex(ID)).optional(),
      /**
       * Where its screens plug in, shown before it is installed: a page of the project
       * (`ui.project-page@1`) or a slot another extension opens (`permissions#matrix.column@1`).
       */
      screens: z
        .array(z.string().regex(/^[a-z0-9][a-z0-9.-]*(#[a-z0-9][a-z0-9.-]*)?@[1-9]\d*$/))
        .optional(),
    })
    .optional(),
};

const manifest2 = z
  .discriminatedUnion("kind", [
    z.object({ ...common, kind: z.literal("app-kind"), appKind: appKindBlock }),
    z.object({
      ...common,
      kind: z.literal("module"),
      // A module is added to applications: it says to which kinds.
      targets: z.array(z.string().regex(ID)).min(1),
      module: z.object({}).optional(),
    }),
  ])
  .superRefine((extension, context) => {
    const prefix = `${slugOf(extension.id).toUpperCase().replaceAll("-", "_")}_`;
    for (const [key, setting] of Object.entries(extension.settings ?? {})) {
      if ("env" in setting && !setting.env.startsWith(prefix)) {
        context.addIssue({
          code: "custom",
          path: ["settings", key, "env"],
          message: `A variable of the extension starts with ${prefix}`,
        });
      }
    }
    for (const [name, entries] of [
      ["requires", extension.requires ?? []],
      ["integrates", extension.integrates ?? []],
      ["conflicts", extension.conflicts ?? []],
    ] as const) {
      entries.forEach((entry, index) => {
        if ("extension" in entry && entry.extension === extension.id) {
          context.addIssue({
            code: "custom",
            path: [name, index, "extension"],
            message: "An extension does not name itself",
          });
        }
      });
    }
    if (planCount(extension.settings ?? {}) > MAX_PLANS) {
      context.addIssue({
        code: "custom",
        path: ["settings"],
        message: `At most ${MAX_PLANS} combinations of booleans and choices: make the others variables`,
      });
    }
  });

/**
 * The last segment of an id: its name, which prefixes its tables and variables, and the id of the
 * kind it brings (what the `package.json` of an application names).
 */
export function slugOf(id: string) {
  return id.slice(id.lastIndexOf("/") + 1);
}

/**
 * What an extension is known by in an instance and in a project: its owner, then its name,
 * `neithly-com--basic-auth`. Its folder, its package (`@repo/<key>`) and its id in the API: two
 * extensions of one name from two owners never meet. A GitHub owner has no two dashes in a row,
 * nor a name, so the key reads back as one owner and one name.
 */
export function keyOf(owner: string, id: string) {
  return `${owner.toLowerCase()}--${slugOf(id)}`;
}

/**
 * The extension, with its key from its owner: a manifest 2 says it in its id, fixed at the first
 * publication (ADR 0101), even when the repository has moved to another account since; a manifest 1
 * does not say it, so it takes the owner of the repository it comes from.
 */
export function ownedBy(extension: Extension, repository: string): Extension {
  const owner = extension.id.includes("/")
    ? extension.id.split("/")[0]!
    : repository.split("/")[0]!;
  return { ...extension, key: keyOf(owner, extension.id) };
}

/**
 * Whether the tool of `version` (`v2026.12.20`, `2026.12.20`) is new enough for `engine`
 * (`>=2026.12.20`). A tool built from its source knows no version: it is the newest, so it accepts.
 */
export function toolAccepts(engine: string | undefined, version: string | null | undefined) {
  if (engine === undefined || !version) return true;
  const needed = ENGINE.exec(engine);
  const own = /^v?(\d{4})\.(\d{2})\.(\d{2})/.exec(version);
  if (!needed || !own) return true;
  return own.slice(1).join("") >= needed.slice(1).join("");
}

/** The version an engine needs, `2026.12.20`, to say it. */
export function engineVersion(engine: string) {
  const needed = ENGINE.exec(engine);
  return needed ? needed.slice(1).join(".") : engine;
}

/** The newest manifest this tool reads. */
export const MANIFEST_VERSION = 2;

/**
 * An `extension.json`, of manifest 1 or 2, read as one shape: a manifest 1 becomes a manifest 2 of
 * the same kind, its id kept short since its owner is not in it. One newer than the tool is
 * refused rather than half read.
 */
export const extensionSchema = z.unknown().transform((manifest, context) => {
  const version = (manifest as { manifest?: unknown } | null)?.manifest;
  if (typeof version === "number" && version > MANIFEST_VERSION) {
    context.addIssue({
      code: "custom",
      path: ["manifest"],
      message: `Manifest ${version} needs a newer version of the tool, which reads up to ${MANIFEST_VERSION}`,
    });
    return z.NEVER;
  }
  // An unknown key of a manifest is left out when it is read: one that promises something the
  // tool does not do would be dropped without a word (E8). What an extension needs is `requires`
  // (ADR 0091); `dependencies` was the word before it, which no version of the tool read.
  for (const key of ["dependencies"]) {
    if (
      typeof manifest === "object" &&
      manifest !== null &&
      key in manifest &&
      version !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: "Say what the extension needs with `requires` (an extension, or a capability)",
      });
      return z.NEVER;
    }
  }
  // Read by the version it says, so that its issues are those of that version, not of a union.
  const read =
    version === undefined
      ? manifest1
          .transform(({ type, ...rest }) => ({ manifest: 2 as const, kind: type, ...rest }))
          .safeParse(manifest)
      : manifest2.safeParse(manifest);
  if (!read.success) {
    for (const issue of read.error.issues) {
      context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }
    return z.NEVER;
  }
  const { id } = read.data;
  const owner = id.includes("/") ? id.split("/")[0]! : undefined;
  // A manifest 1 has no owner: `ownedBy` gives its key from its repository.
  return { ...read.data, slug: slugOf(id), key: owner ? keyOf(owner, id) : slugOf(id) };
});
export type Extension = z.infer<typeof extensionSchema>;

/**
 * The kind an extension of kind `app-kind` brings. It is never told by its dependencies: a folder
 * is of it only when its `package.json` names it (`"neithly-studio": { "kind": "<id>" }`).
 */
export function kindOfExtension(extension: Extension): AppKind {
  if (extension.kind !== "app-kind")
    throw new Error(`${extension.id} is a ${extension.kind}, not a kind of application`);
  const { family, language, capabilities, run, toolchain, languageServer } = extension.appKind;
  return {
    id: extension.slug,
    label: extension.name,
    family,
    language,
    capabilities,
    ...(run ? { run } : {}),
    ...(toolchain ? { toolchain } : {}),
    ...(languageServer ? { languageServer } : {}),
  };
}

/** What is wrong with a manifest, one line per issue, each where it is: as the API and the logs say it. */
export function issuesOf(error: z.ZodError): string {
  return error.issues
    .map((issue) =>
      issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
    )
    .join("; ");
}

/** The version of the tool `engines` asks for, under its key or the one before the rename. */
export const toolEngine = (
  engines: { "neithly-studio"?: string | undefined; nocode?: string | undefined } | undefined,
) => {
  const OLD_engine = engines?.nocode;
  return engines?.["neithly-studio"] ?? OLD_engine;
};
