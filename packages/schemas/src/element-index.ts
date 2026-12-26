import { z } from "zod";

import { branchNameSchema } from "./repository";

// The element index of a branch, as the API gives it: what @repo/element-index reads in the code,
// without the outline of each workflow, which the console reads again from the file it opens.

const locationSchema = z.object({
  from: z.int(),
  to: z.int(),
  /** From 1. */
  line: z.int(),
  endLine: z.int(),
});

const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("http"), method: z.string().optional(), path: z.string().optional() }),
  z.object({ type: z.literal("event"), event: z.string().optional() }),
  z.object({ type: z.literal("manual") }),
  z.object({
    type: z.literal("cron"),
    schedule: z.string().optional(),
    timezone: z.string().optional(),
  }),
  z.object({ type: z.literal("unknown") }),
]);

/**
 * A rule in code of a field or of a schema (G3), from its dot. A rule that only checks, a
 * `.refine` or a `.superRefine`, gives its check, and a refine its message: as a text, or as
 * the code that gives it.
 */
const codeRuleSchema = z.object({
  name: z.string(),
  code: z.string(),
  at: locationSchema,
  check: z.string().optional(),
  message: z.string().optional(),
  messageCode: z.string().optional(),
});

/** A bound of a number, of the length of a text, of a list: inclusive unless `exclusive`. */
const boundSchema = z.object({ value: z.number(), exclusive: z.literal(true).optional() });

/**
 * A field of a zod schema (G3), as element-index reads it. Flat: the fields of an object follow
 * it, each with the path of where it is (`parent`), so that the schema holds no recursion.
 */
const schemaFieldSchema = z.object({
  name: z.string(),
  /** `items[]`, `address.geo`. */
  parent: z.string().optional(),
  type: z.enum(["text", "number", "boolean", "date", "enum", "object", "code"]),
  array: z.literal(true).optional(),
  optional: z.literal(true).optional(),
  /** `email`, `url`, `uuid`, `date`, `datetime`, `ip`, or the zod name of another format. */
  format: z.string().optional(),
  min: boundSchema.optional(),
  max: boundSchema.optional(),
  int: z.literal(true).optional(),
  multipleOf: z.number().optional(),
  pattern: z.string().optional(),
  /** How many elements a list holds; `unique`: « Sans doublon ». */
  items: z
    .object({
      min: z.number().optional(),
      max: z.number().optional(),
      unique: z.literal(true).optional(),
    })
    .optional(),
  /** The bounds of a date, each included: `2026-01-31`, or a moment with its offset. */
  after: z.string().optional(),
  before: z.string().optional(),
  values: z.array(z.string()).optional(),
  /** What the code checks that no setting says: `.refine(isWorkday)`. */
  rules: z.array(codeRuleSchema).optional(),
  defaultCode: z.string().optional(),
  /** Its documentation: the text of its `.describe("…")`. */
  description: z.string().optional(),
  /** Its documentation given otherwise than as a text, as written: `DOC` of `.describe(DOC)`. */
  descriptionCode: z.string().optional(),
  /** Its zod, as written. */
  code: z.string(),
  at: locationSchema,
});

/**
 * A column of a table: the function it starts from (`timestamp`), the values a text lists, and
 * the `mode` it is given, whether it holds a list; what a value of it is.
 */
const tableColumnSchema = z.object({
  name: z.string(),
  type: z.string(),
  at: locationSchema,
  values: z.array(z.string()).optional(),
  mode: z.string().optional(),
  array: z.literal(true).optional(),
  /** Not null, and nothing fills it: an insert gives it a value. */
  required: z.literal(true).optional(),
  /** The database or Drizzle fills it when an insert gives none: a default, a serial. */
  filled: z.literal(true).optional(),
  /** No two rows hold the same value: what `read-then-write` is not said for. */
  unique: z.literal(true).optional(),
  primaryKey: z.literal(true).optional(),
  /**
   * What `.references(() => clientsTable.id)` points at: the variable of the table, its column.
   * Kept in the answer: the console reads the tables a commit deletes from it, and the schema
   * would strip it otherwise (scenario 13, R4 replayed).
   */
  references: z
    .object({ table: z.string(), column: z.string(), onDelete: z.string().optional() })
    .optional(),
});

const common = {
  path: z.string(),
  at: locationSchema,
  /** The class, or the constant, that declares it. */
  declaredAs: z.string().optional(),
};

/** A text of an extension in the languages of the console. */
const textsSchema = z.object({ en: z.string(), fr: z.string() });

/** The modules whose providers list a class, by the path of their file: what it can inject. */
const modulesSchema = z.array(z.string()).optional();

export const indexedElementSchema = z.discriminatedUnion("kind", [
  z.object({
    ...common,
    kind: z.literal("workflow"),
    slug: z.string().optional(),
    name: z.string().optional(),
    version: z.int(),
    trigger: triggerSchema,
    /** Who may call its route: `key`, `user`, or `public` (no guard on it). */
    access: z.enum(["key", "user", "public"]).optional(),
    description: z.string().optional(),
    /** What its code emits and waits for. */
    emits: z.array(z.string()),
    waits: z.array(z.string()),
    modules: modulesSchema,
  }),
  z.object({
    ...common,
    kind: z.literal("function"),
    slug: z.string().optional(),
    name: z.string().optional(),
    /** Its methods `@Step`: what a workflow that injects it calls, `this.invoices.send(order)`. */
    steps: z.array(
      z.object({
        method: z.string(),
        at: locationSchema,
        /** As written, with their types; none when one is a rest parameter. */
        parameters: z.array(z.object({ name: z.string(), type: z.string().optional() })).optional(),
      }),
    ),
    modules: modulesSchema,
  }),
  z.object({
    ...common,
    kind: z.literal("event"),
    name: z.string().optional(),
    description: z.string().optional(),
    fields: z.array(z.string()),
    /** Its schema read field by field, when it is a `z.object({ … })` of plain properties. */
    schema: z
      .object({
        fields: z.array(schemaFieldSchema),
        rules: z.array(codeRuleSchema).optional(),
      })
      .optional(),
    /** The package of the extension that sends it (ADR 0097): `acme--stripe`. */
    extension: z.string().optional(),
    /** The text its extension shows it by. */
    label: textsSchema.optional(),
    /** The constant of each application for it: `stripePaymentReceivedEvent`. */
    constants: z.array(z.object({ app: z.string(), name: z.string() })).optional(),
    /** Its extension no longer sends it: declared for the code that still names it. */
    kept: z.literal(true).optional(),
  }),
  z.object({
    ...common,
    kind: z.literal("table"),
    name: z.string().optional(),
    columns: z.array(tableColumnSchema),
    /** Its uniqueness over columns and its indexes: one over a single column finds a row by it. */
    indexes: z
      .array(z.object({ kind: z.enum(["unique", "index"]), columns: z.array(z.string()) }))
      .optional(),
  }),
  /** A node of a module (ADR 0051), in `packages/<owner>--<name>/…/<slug>.node.ts`. */
  z.object({
    ...common,
    kind: z.literal("node"),
    extension: z.string().optional(),
    slug: z.string(),
    label: textsSchema.optional(),
    description: textsSchema.optional(),
    category: z.string().optional(),
    /** The name of a Lucide icon, as the extension gives it. */
    icon: z.string().optional(),
    /** What its extension calls the fields of its input, by name: those it labels. */
    fieldLabels: z.record(z.string(), textsSchema).optional(),
    /** The function each application calls it by (ADR 0068): `BasicAuth.hashPassword`. */
    calledAs: z
      .array(z.object({ app: z.string(), object: z.string(), function: z.string() }))
      .optional(),
    schema: z
      .object({
        fields: z.array(schemaFieldSchema),
        rules: z.array(codeRuleSchema).optional(),
      })
      .optional(),
  }),
]);

/**
 * What the index says of the code: in English, and by the key and the values the console says it
 * with in the language it shows.
 */
export const saidSchema = z.object({
  key: z.string(),
  values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  message: z.string(),
});

export type SaidSummary = z.output<typeof saidSchema>;

export const indexProblemSchema = saidSchema.extend({
  severity: z.enum(["error", "warning"]),
  /** Stable: `duplicate-workflow`, `workflow-in-no-module`… */
  code: z.string(),
  path: z.string(),
  at: locationSchema.optional(),
  /** `breaking-without-version`: the commit whose code its version's runs need (ADR 0022). */
  since: z.string().optional(),
  /** `breaking-without-version`: what changed, each said apart. */
  reasons: z.array(saidSchema).optional(),
});

export const elementIndexQuerySchema = z.object({ branch: branchNameSchema });

/** The workflow whose versions are read in the history of a branch. */
export const versionHistoryQuerySchema = elementIndexQuerySchema.extend({
  slug: z.string().min(1).max(200),
});

/**
 * When each version of a workflow started on a branch, and why (ADR 0022, « v4 · abc1234 »),
 * newest first. `reasons`: the breaking changes against the version before; empty for a number
 * raised with none; null for the oldest version read. `complete` is false when the history read
 * was cut by its bound: the oldest version may have started before.
 */
export const versionHistorySchema = z.object({
  branch: z.string(),
  head: z.string(),
  path: z.string(),
  versions: z.array(
    z.object({
      version: z.int(),
      commit: z.string(),
      at: z.iso.datetime(),
      reasons: z.array(saidSchema).nullable(),
    }),
  ),
  complete: z.boolean(),
});

export type VersionHistory = z.infer<typeof versionHistorySchema>;

/** The code of a version of a workflow, looked for to restore it for the runs it blocks. */
export const versionSourceQuerySchema = elementIndexQuerySchema.extend({
  slug: z.string().min(1).max(200),
  version: z.coerce.number().int().min(1),
});

/**
 * Where the code of a version is (ADR 0022): in the branch (`inHead`, its content not sent), or
 * in the newest commit of its history that has it, with its text.
 */
export const versionSourceSchema = z.object({
  branch: z.string(),
  inHead: z.boolean(),
  path: z.string(),
  commit: z.string(),
  content: z.string().nullable(),
});

export type VersionSource = z.infer<typeof versionSourceSchema>;

/**
 * A column a query of an old version of a workflow reads or writes (step 9 of the design):
 * the table form refuses to remove it while that version is in the code.
 */
export const oldVersionColumnSchema = z.object({
  slug: z.string(),
  version: z.number().int(),
  path: z.string(),
  table: z.string(),
  column: z.string(),
});

/** One place of the code that asks for a named permission (Named permissions, `@Requires("orders.cancel")`). */
export const permissionUseSchema = z.object({
  name: z.string(),
  kind: z.enum(["route", "workflow", "event", "schedule", "code"]),
  path: z.string(),
  line: z.number().int(),
});

export const elementIndexSchema = z.object({
  branch: z.string(),
  /** The commit it was read at. */
  head: z.string(),
  elements: z.array(indexedElementSchema),
  problems: z.array(indexProblemSchema),
  /** The columns the old versions of the workflows use, read where the outlines are. */
  oldVersionColumns: z.array(oldVersionColumnSchema).default([]),
  /** Where the code asks for a named permission, by its name: the "Used by" of the permissions screen. */
  permissionUses: z.array(permissionUseSchema).default([]),
  /** Some element files were left out: too many, or too large. */
  truncated: z.boolean(),
});

export type ElementIndex = z.output<typeof elementIndexSchema>;
export type PermissionUseSummary = z.output<typeof permissionUseSchema>;
export type OldVersionColumn = z.output<typeof oldVersionColumnSchema>;
export type IndexedElementSummary = z.output<typeof indexedElementSchema>;
