import { z } from "zod";

import { branchNameSchema } from "./repository";

/**
 * The screens extensions bring to a branch (ADR 0090), read from its head and its changes. The body
 * of a screen is checked by the console with the format of `@repo/extensions/screens`.
 */

export const extensionScreensQuerySchema = z.object({ branch: branchNameSchema });

export const extensionScreensSchema = z.object({
  branch: z.string(),
  screens: z.array(
    z.object({
      /** The folder of its package, `packages/<extension>`. */
      extension: z.string(),
      screen: z.record(z.string(), z.unknown()),
    }),
  ),
  /** What the tool does not draw, and why: shown with a way to restore the official version. */
  hidden: z.array(
    z.object({
      extension: z.string(),
      reason: z.enum(["unknown", "revoked", "modified", "extra_file", "no_registry"]),
      /** The version its lock says. */
      version: z.string(),
    }),
  ),
  problems: z.array(z.object({ file: z.string(), message: z.string() })),
  /** The texts of each extension by language and key, from its `locales/<language>.json`. */
  locales: z.array(
    z.object({
      extension: z.string(),
      messages: z.record(z.string(), z.record(z.string(), z.string())),
    }),
  ),
  /** The documents each extension declares: the files its screens may write, with their limits. */
  documents: z.array(
    z.object({
      extension: z.string(),
      declarations: z.array(
        z.object({
          id: z.string(),
          file: z.string(),
          maxBytes: z.number(),
          shared: z.boolean(),
          default: z.json(),
        }),
      ),
    }),
  ),
  /** The registry is past its date: "not rechecked". */
  stale: z.boolean(),
});
export type ExtensionScreens = z.infer<typeof extensionScreensSchema>;

/** A value a screen writes into a document of its extension (ADR 0090). */
export const extensionDocumentSchema = z.object({
  branch: branchNameSchema,
  /** The folder of the package, `packages/<extension>`: only one whose screens the tool draws. */
  extension: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  /** The file in the `data/` folder of that package. */
  file: z.string().regex(/^[a-z0-9][a-z0-9-]*\.json$/),
  value: z.json(),
  /**
   * The draft the value was worked out from (its `updatedAt`), null when the file had none: the
   * write is refused when another was saved since. Left out, the last write wins.
   */
  previous: z.string().nullable().optional(),
  /**
   * With a null `previous`, the file of the branch that was read (its blob), null when there was
   * none: the write is refused when the branch has another since.
   */
  baseSha: z.string().nullable().optional(),
});

export const writtenExtensionDocumentSchema = z.object({
  path: z.string(),
  updatedAt: z.string(),
});

/** Puts the official files of a hidden extension back into the changes of a branch. */
export const restoreExtensionSchema = z.object({
  branch: branchNameSchema,
  extension: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
});

export const restoredExtensionSchema = z.object({
  /** The files written as drafts, and the extra files marked deleted. */
  written: z.array(z.string()),
  deleted: z.array(z.string()),
});

/** Who is simulated: a role and some profiles of an extension's rules, and, if known, one person. */
export const simulateExtensionSchema = z.object({
  /** The branch whose screen asks: only to check that the extension is official there. */
  branch: branchNameSchema,
  extension: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  role: z.string().min(1).max(100),
  profiles: z.array(z.string().min(1).max(100)).max(50),
  person: z.string().min(1).max(200).optional(),
  /** A group instead of a person: the rows of its members are the ones counted. */
  group: z.string().min(1).max(200).optional(),
});

const simulatedAnswerSchema = z.enum(["yes", "no", "depends"]);

/** The numbers the app of Dev gives back for one table, and the words of a closed list. */
export const simulatedRowSchema = z.strictObject({
  table: z.string().min(1).max(100),
  /**
   * `depends`: their own rows or their group's turn on the person, not on a role and profiles.
   * `at-most`: `visible` is the most the read could reach (the rows of a group, for their own).
   */
  count: z.enum(["exact", "approximate", "too-long", "depends", "at-most"]),
  visible: z.int().min(0).nullable(),
  total: z.int().min(0).nullable(),
  /** What the count cost, when the extension's simulator measures it: an index that serves it, and ms. */
  cost: z
    .strictObject({
      index: z.enum(["used", "none", "unknown"]),
      ms: z.number().min(0).max(3_600_000),
    })
    .optional(),
  /** Per action, what gives the answer: `role`, or the id of the profile that grants it. */
  from: z
    .strictObject({
      read: z.string().min(1).max(100).optional(),
      create: z.string().min(1).max(100).optional(),
      update: z.string().min(1).max(100).optional(),
      delete: z.string().min(1).max(100).optional(),
    })
    .optional(),
  /** Per action, the scope that narrows it, when one does: a group, or the person's own rows. */
  scopes: z
    .strictObject({
      read: z.enum(["group", "own"]).optional(),
      create: z.enum(["group", "own"]).optional(),
      update: z.enum(["group", "own"]).optional(),
      delete: z.enum(["group", "own"]).optional(),
    })
    .optional(),
  /** The actions the role turns down (what a profile would grant is not given). */
  refused: z
    .array(z.enum(["read", "create", "update", "delete"]))
    .max(4)
    .optional(),
  actions: z.strictObject({
    read: simulatedAnswerSchema,
    create: simulatedAnswerSchema,
    update: simulatedAnswerSchema,
    delete: simulatedAnswerSchema,
  }),
});

export const simulatedExtensionSchema = z.object({
  /** Always what runs on Dev: the rules of a draft or of a branch are not the ones counted. */
  rules: z.literal("running"),
  /** Files of the extension's `data/` changed in the branch, that Dev does not run yet. */
  draftChanges: z.int().min(0),
  /** True when the app of Dev stopped counting: no rows, say so. */
  tooLong: z.boolean(),
  rows: z.array(simulatedRowSchema).max(500),
});
