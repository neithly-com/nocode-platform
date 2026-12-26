import { z } from "zod";

import { needSchema } from "./table-needs";

/**
 * `neithly-studio.extensions.json`, at the root of a project (ADR 0051): the extensions it has and what each
 * brought. Whatever links the project to them is written from it.
 */

export const LOCK_FILE = "neithly-studio.extensions.json";

const routeOverride = z.object({
  path: z.string().startsWith("/").optional(),
  access: z
    .union([z.enum(["public", "key", "user"]), z.object({ role: z.string().min(1) })])
    .optional(),
  rateLimit: z
    .object({ requests: z.int().positive(), seconds: z.int().positive() })
    .nullable()
    .optional(),
});
export type LockedOverride = z.infer<typeof routeOverride>;

/**
 * What an extension said of how it knows the others, copied at install (ADR 0091): the checks of a
 * project then need neither the network nor the manifest of a version that may be gone. Read
 * loosely: a name this tool does not know stays, and is judged where it is used.
 */
const reasonText = z.object({ en: z.string(), fr: z.string() });
const lockedRelations = {
  /** Why it is here: asked for by the person, or brought by an extension that needs it. */
  reason: z.enum(["chosen", "dependency"]).optional(),
  provides: z.array(z.string()).optional(),
  requires: z
    .array(
      z.union([
        z.object({ extension: z.string(), range: z.string().optional() }),
        z.object({ capability: z.string() }),
      ]),
    )
    .optional(),
  conflicts: z
    .array(
      z.union([
        z.object({ extension: z.string(), range: z.string().optional(), reason: reasonText }),
        z.object({ capability: z.string(), reason: reasonText }),
      ]),
    )
    .optional(),
  integrates: z.array(z.object({ extension: z.string(), range: z.string().optional() })).optional(),
  /**
   * What it says on its removal, read once at install in each language of the console (its
   * `locales/` files are not kept): the console shows its own language, else English.
   */
  removal: z
    .object({
      title: z.record(z.string(), z.string()),
      text: z.record(z.string(), z.string()),
      /** The table of what closes: where to read it, its titles read in each language. */
      list: z
        .object({
          document: z.string(),
          path: z.string(),
          when: z.array(z.object({ path: z.string(), equals: z.union([z.boolean(), z.string()]) })),
          columns: z
            .array(
              z.union([
                z.object({
                  title: z.record(z.string(), z.string()),
                  capture: z.union([z.number(), z.literal("value")]),
                  lookup: z
                    .object({ path: z.string(), match: z.string(), show: z.string() })
                    .optional(),
                }),
                z.object({
                  title: z.record(z.string(), z.string()),
                  text: z.record(z.string(), z.string()),
                }),
              ]),
            )
            .min(1),
        })
        .optional(),
    })
    .optional(),
};

/** `/billing`, `/pay/v2`: literal segments only, no parameter, no trailing slash. */
export const BASE_ADDRESS = /^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

const lockedExtension = z.object({
  ...lockedRelations,
  id: z.string(),
  version: z.string(),
  settings: z.record(z.string(), z.union([z.boolean(), z.string()])),
  /** The key of the plan applied. */
  plan: z.string(),
  apps: z.array(z.string()),
  source: z.object({ repository: z.string(), folder: z.string(), commit: z.string() }),
  /** The files of its package, as the plan copied them: what a removal takes away. */
  files: z.array(z.string()),
  tables: z.array(z.object({ name: z.string(), file: z.string() })),
  /**
   * `generate`: the random bytes of a secret the project generates where the tool runs it.
   * `default`: that of a variable which is no secret, null when it has none; a lock written before
   * it was recorded says nothing.
   */
  env: z.array(
    z.object({
      name: z.string(),
      secret: z.boolean(),
      generate: z.int().optional(),
      default: z.string().nullable().optional(),
    }),
  ),
  /**
   * The secret columns of its tables, as its manifest says (file of the table → keys of the
   * columns). Absent in a lock written before: see `secretColumnsOf`.
   */
  secretColumns: z.record(z.string(), z.array(z.string())).optional(),
  routes: z.array(z.object({ method: z.string(), path: z.string(), file: z.string() })),
  providers: z.array(z.object({ kind: z.string(), name: z.string(), file: z.string() })),
  nodes: z.array(z.object({ file: z.string(), category: z.string() })),
  /** What it plugs into the hook points of its applications (ADR 0076); absent when nothing. */
  hooks: z
    .array(
      z.object({ at: z.string(), file: z.string(), order: z.enum(["first", "last"]).optional() }),
    )
    .optional(),
  /**
   * Its events, by their file, with the text each is shown by; absent when none (ADR 0097). A file in
   * `kept/` is one a release dropped and the project still used: declared, and sent by nobody.
   */
  events: z.array(z.object({ file: z.string(), label: z.string() })).optional(),
  /** Its workflows, by their file, with the text each is shown by; absent when none (ADR 0097). */
  workflows: z
    .array(
      z.object({
        file: z.string(),
        label: z.string(),
        /** It starts at a time: the engine of the project has to know schedules. */
        scheduled: z.literal(true).optional(),
      }),
    )
    .optional(),
  /** The types it brings for the tables of the project, by their file; absent when none (ADR 0100). */
  types: z
    .array(
      z.object({
        file: z.string(),
        label: z.string(),
        unique: z.boolean(),
        columns: z.array(needSchema),
      }),
    )
    .optional(),
  /** The columns it asks of the table of the people; absent when it does not use that table. */
  people: z.array(needSchema).optional(),
  /** The checks of its own rules that run with those of the project; absent when none (ADR 0092). */
  checks: z.array(z.object({ file: z.string() })).optional(),
  /**
   * Its settings kept in a variable, by name, which the short writing reads as any other (ADR 0096):
   * how the SDK reads each. Absent for an extension of the older writing, which reads `env` itself.
   */
  variables: z
    .record(
      z.string(),
      z.object({
        env: z.string(),
        type: z.enum(["string", "number", "secret"]),
        default: z.union([z.string(), z.number()]).optional(),
        length: z.int().optional(),
      }),
    )
    .optional(),
  /** What the person changed on its routes, by `METHOD /path`: kept through its updates. */
  overrides: z.record(z.string(), routeOverride),
  /**
   * The address its routes are all mounted under, after the global prefix of the project
   * (`/billing`); absent when it has none. Kept through its updates (ADR 0103).
   */
  baseAddress: z.string().regex(BASE_ADDRESS).optional(),
});
export type LockedExtension = z.infer<typeof lockedExtension>;

export const lockSchema = z.object({
  /**
   * 2 as soon as an extension has a hook, 3 with relations, 4 with a check, 5 with variables, 6 with an
   * event or a workflow (ADR 0097), 7 with a base address (ADR 0103), 8 with what it asks of the tables (ADR 0100): a tool from before them refuses
   * the file, where it would drop what it does not know as it writes it back.
   */
  version: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(7),
    z.literal(8),
  ]),
  extensions: z.record(z.string(), lockedExtension),
  /**
   * The tables of modules removed without their data (ADR 0051), by slug: their declarations live
   * on in `packages/db/src/kept/<slug>/`, so the next migration drops nothing. Added again, the
   * module takes them back.
   */
  kept: z
    .record(
      z.string(),
      z.object({
        tables: z.array(z.object({ name: z.string(), file: z.string() })),
        /** Its secret columns when it went, kept with the tables: the rows are still there. */
        secretColumns: z.record(z.string(), z.array(z.string())).optional(),
      }),
    )
    .optional(),
});
export type Lock = z.infer<typeof lockSchema>;

export const emptyLock = (): Lock => ({ version: 1, extensions: {} });

/** The lock file of a project, empty when it has none. */
export function readLock(text: string | undefined): Lock {
  return text === undefined ? emptyLock() : lockSchema.parse(JSON.parse(text));
}

/** Whether an extension of the lock says how it knows others, or was brought by one (ADR 0091). */
export const hasRelations = (locked: LockedExtension) =>
  locked.reason === "dependency" ||
  locked.removal !== undefined ||
  [locked.provides, locked.requires, locked.conflicts, locked.integrates].some(
    (list) => (list ?? []).length > 0,
  );

/**
 * The lock file as it is written, at the lowest version that says all it holds: a tool from before
 * a version refuses the file, where it would drop what it does not know as it writes it back.
 */
export function lockText(lock: Lock) {
  const extensions = Object.values(lock.extensions);
  const version = extensions.some((locked) => (locked.types ?? locked.people) !== undefined)
    ? 8
    : extensions.some((locked) => locked.baseAddress !== undefined)
      ? 7
      : extensions.some((locked) =>
            [locked.events, locked.workflows].some((list) => (list ?? []).length > 0),
          )
        ? 6
        : extensions.some((locked) => locked.variables !== undefined)
          ? 5
          : extensions.some((locked) => (locked.checks ?? []).length > 0)
            ? 4
            : extensions.some(hasRelations)
              ? 3
              : extensions.some((locked) => (locked.hooks ?? []).length > 0)
                ? 2
                : 1;
  return `${JSON.stringify({ ...lock, version }, null, 2)}\n`;
}

/** An import of a file of a package, as the project writes it: without its extension. */
export const moduleOf = (slug: string, file: string) =>
  `@repo/${slug}/${file.replace(/\.ts$/, "")}`;
