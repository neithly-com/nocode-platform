import { z } from "zod";

import { say } from "./say";

// The admin API every generated project serves (`/admin/v1`), as the platform reads it: what it
// checks of each answer before it relays it. check-project runs these schemas against the answers
// of a real generated project, so that the two never drift apart.

const instant = z.iso.datetime({ offset: true }).nullable();
/** What a run or a step holds, as plain JSON: a date as its ISO string, a bigint as its digits. */
const value = z.unknown();

export const RUN_STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "blocked",
  "completed",
  "failed",
  "cancelled",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** The statuses after which a run never changes again. */
export const FINAL_STATUSES: readonly RunStatus[] = ["completed", "failed", "cancelled"];

/**
 * What each revision of version 1 adds, by name: revision 1, then revision 2. A project of
 * revision 0 has no `meta`: it knows none of them, and would answer a request for one as if it
 * had not been made.
 */
export const ADMIN_FEATURES = [
  "meta",
  "workflows.counts",
  "runs.detail",
  "engine",
  "meta.app",
  "app",
  "workflows.lastFailedAt",
  "engine.overdue.workflows",
  "runs.filters",
  "runs.facets",
  // Revision 4: the git branch of the code that runs, in development.
  "meta.branch",
  // Revision 5: the test mode, in development (`meta.test`, `/admin/v1/test`).
  "test",
  // Revision 6: the data, the tables of the code read and written (`/admin/v1/tables`).
  "tables",
  // Revision 7: the values a column takes, where its code lists them (an enum).
  "tables.values",
  // Revision 8: the statistics of the runs over a window (`/admin/v1/stats/*`).
  "stats",
  // Revision 9: what the app measures of itself and the end of its log (`/admin/v1/metrics`,
  // `/admin/v1/logs`), and which instance answers (`meta.instance`).
  "metrics",
  "logs",
  "meta.instance",
  // Revision 10: the actions on the runs and the workflows (ADR 0028): cancel, pause, resume,
  // retry and relaunch a run, cut a workflow and let it go on again.
  "actions",
  // Revision 11: the commit of the code that runs (ADR 0022).
  "meta.commit",
  // Revision 12: the processes of every app of the project, from wf.instances (ADR 0022).
  "instances",
  // Revision 13: the status `blocked` of a run whose version no process alive keeps (ADR 0022).
  "runs.blocked",
  // Revision 14: the state of each version as the processes alive keep it, and its runs not
  // finished (ADR 0022).
  "versions.unfinished",
  // Revision 15: the data, for the tab Données (ADR 0024): a filter `in`, rows added by the
  // hundred, all or none, and what deleting a row does to those that point at it.
  "rows.in",
  "rows.batch",
  "tables.onDelete",
  // Revision 16: the retries of a run, with the steps each started again as they were.
  "runs.retries",
  // Revision 17: the run a run relaunches, and the runs that relaunch it.
  "runs.relaunch",
  // Revision 18: the turn a run waits for, when its workflow runs one at a time.
  "runs.turn",
  // Revision 19: how many times a step was started again after its app was cut.
  "steps.interruptions",
  // Revision 20 (ADR 0032): the features an app serves are all listed, those of revision 0
  // included, so that an app of another language may serve some only (an API without workflows).
  "explicit",
  "runs",
  "workflows",
  // Revision 21 (ADR 0043): which of the variables asked for the app has no value, by name
  // (`/admin/v1/variables?names=`). Never a value, never a name that was not asked.
  "variables",
  // Revision 22: the statistics count the workflows run in the request too.
  "stats.requests",
  // Revision 23: the columns the code marks private (`privateColumn(…)`), which the console hides by
  // default (`tables[].columns[].private`).
  "tables.private",
  // Revision 24: the filters of the rows may be grouped, `{ "any": [...] }` or `{ "all": [...] }`,
  // up to 4 levels (`rows.groups`).
  "rows.groups",
  // Revision 25 (ADR 0074): the calls of the workflows run in the request over the last hours, and
  // why the last ones were refused or failed (`/admin/v1/calls`, `/admin/v1/calls/problems`); the
  // statistics count the refusals apart from the failures (`stats/runs`, `refused`).
  "calls",
  // Revision 29: the filter `duplicate` keeps the rows whose value, or values over several columns,
  // another row holds too; no value of a row comes out (`rows.duplicates`).
  "rows.duplicates",
  // Revision 26: the role of a person who signs in to the APIs, and whether they are blocked, changed
  // by a route of its own (ADR 0069). Only an app whose project has such people lists it.
  "people",
  // Revision 27: the test mode calls a route as one of these people (`as`), listed as `people` is.
  "test.as",
  // Revision 28: what a role and some profiles could do, counted by the simulator an extension
  // registered in the app (`POST /admin/v1/simulate/:extension`). Listed by an app that has one.
  "simulate",
] as const;
export type AdminFeature = (typeof ADMIN_FEATURES)[number];

/**
 * What an app that does not list its features (`explicit` absent: an API of the tool before
 * revision 20) serves without saying, from revision 0: its runs and its workflows.
 */
const IMPLICIT_FEATURES: readonly AdminFeature[] = ["runs", "workflows"];

/**
 * Whether an app serves `feature`, by what its meta lists. Ask this rather than its revision: an
 * app of another kind serves the features it lists (ADR 0032), whatever its revision.
 */
export function servesFeature(meta: { features: readonly string[] }, feature: AdminFeature) {
  return (
    meta.features.includes(feature) ||
    (!meta.features.includes("explicit") && IMPLICIT_FEATURES.includes(feature))
  );
}

/** What revision 3 sorts the runs by: when they started, or how long they lasted. */
export const RUN_SORTS = ["createdAt", "duration"] as const;

export const adminMetaSchema = z.object({
  api: z.literal("admin"),
  version: z.literal(1),
  revision: z.int().min(0),
  /** Names this platform does not know yet are kept as they are: a newer project may add some. */
  features: z.array(z.string()),
  limits: z.object({ runs: z.int(), steps: z.int() }),
  now: instant,
  /** Revision 2: which app of the project answers, by its id in the definition. */
  app: z.object({ id: z.string() }).optional(),
  /** Revision 4: the git branch of the code that runs, in development (Local); none otherwise. */
  branch: z.string().nullable().optional(),
  /** Revision 5: whether its test mode is open: in development only. */
  test: z.boolean().optional(),
  /** Revision 5: when the process started; the breakpoints of the test mode go with it. */
  startedAt: z.iso.datetime({ offset: true }).optional(),
  /**
   * Revision 9: which process answers, as its telemetry names it (`service.instance.id`): behind
   * a load balancer, each instance measures and logs its own.
   */
  instance: z.object({ id: z.string() }).optional(),
  /** Revision 11: the commit of the code that runs; null when the app was not told it. */
  commit: z.string().nullable().optional(),
});

/** A step of the journal for an operator: a compensation and an emission are not steps of the flow. */
export const STEP_ROLES = ["step", "sleep", "wait", "emit", "undo"] as const;
export const stepRoleSchema = z.enum(STEP_ROLES);

export const adminWorkflowsSchema = z.object({
  workflows: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      currentVersion: z.int(),
      versions: z.array(
        z.object({
          version: z.int(),
          status: z.string(),
          trigger: z.string(),
          createdAt: instant,
          // Revision 14: its runs not finished, among those `counts` reads.
          unfinished: z.int().optional(),
        }),
      ),
      runs: z.partialRecord(runStatusSchema, z.int()),
      // Revision 1.
      counts: z.enum(["all", "active"]).optional(),
      // The runs started in the last `hours`, and those that failed in them, whenever they started.
      recent: z
        .object({ hours: z.int(), since: instant, runs: z.int(), failed: z.int() })
        .optional(),
      lastRunAt: instant.optional(),
      // Revision 2: when a run of it last failed, however long ago.
      lastFailedAt: instant.optional(),
    }),
  ),
});

/**
 * Revision 25: how the calls of the workflows run in the request ended in the last `hours`, by
 * slug. A refusal (4xx) is the caller's; a failure (5xx) is the application's.
 */
export const adminCallsSchema = z.object({
  hours: z.int(),
  since: instant,
  workflows: z.array(
    z.object({
      slug: z.string(),
      completed: z.int(),
      refused: z.int(),
      failed: z.int(),
      /** The last call refused or failed, with the status it answered. */
      lastProblem: z.object({ at: instant, status: z.int() }).nullable(),
      lastFailedAt: instant,
    }),
  ),
});

/** Revision 25: which workflow, by its slug. */
export const callProblemsQuerySchema = z.object({ workflow: z.string().min(1).max(200) });

/** Revision 25: why the last calls of a workflow were refused or failed, the newest first. */
export const adminCallProblemsSchema = z.object({
  problems: z.array(
    z.object({
      id: z.uuid(),
      at: instant,
      status: z.int(),
      message: z.string(),
      /** The trace of its request: its lines of the log. None without telemetry. */
      traceId: z.string().nullable(),
    }),
  ),
});
export type AdminCalls = z.infer<typeof adminCallsSchema>;
export type AdminCallProblems = z.infer<typeof adminCallProblemsSchema>;

export const adminRunSummarySchema = z.object({
  id: z.uuid(),
  workflow: z.string(),
  version: z.int(),
  status: runStatusSchema,
  createdAt: instant,
  finishedAt: instant,
  wakeAt: instant,
});

/** Several values of a query parameter, with commas: `status=failed,running`. */
const commaList = (item: z.ZodType) =>
  z
    .string()
    .refine(
      (value) => value.split(",").every((part) => part !== "" && item.safeParse(part).success),
      { error: () => say("common.commas") },
    );

/**
 * Which runs, as the platform takes them and relays them as they are: revision 3 adds several
 * workflows and statuses, and every condition after `status`. Each value stays a string.
 */
export const runConditionsSchema = z.object({
  /** One slug, or several with commas. */
  workflow: commaList(z.string()).optional(),
  /** One status, or several with commas. */
  status: commaList(runStatusSchema).optional(),
  version: z
    .string()
    .regex(/^[1-9]\d{0,8}$/, { error: () => say("common.version") })
    .optional(),
  /** Started at this instant or after. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Started before this instant. */
  to: z.iso.datetime({ offset: true }).optional(),
  /** In milliseconds, from its start to its end or to now. */
  minDuration: z
    .string()
    .regex(/^\d{1,12}$/, { error: () => say("common.milliseconds") })
    .optional(),
  maxDuration: z
    .string()
    .regex(/^\d{1,12}$/, { error: () => say("common.milliseconds") })
    .optional(),
  /** Words of its error, whatever their case. */
  error: z.string().trim().min(1).max(200).optional(),
  /** It has a step of this key. */
  step: z.string().min(1).max(500).optional(),
  /** Words of its input, whatever their case. */
  input: z.string().trim().min(1).max(200).optional(),
});

/** What only revision 3 reads: asked of an older project, the platform says to regenerate it. */
export const REVISION_3_CONDITIONS = [
  "version",
  "from",
  "to",
  "minDuration",
  "maxDuration",
  "error",
  "step",
  "input",
] as const;

/** Revision 3: how many runs a filter keeps, by status, by workflow and by version. */
export const adminRunFacetsSchema = z.object({
  status: z.partialRecord(runStatusSchema, z.int()),
  workflow: z.record(z.string(), z.int()),
  version: z.record(z.string(), z.int()),
});
export type AdminRunFacets = z.infer<typeof adminRunFacetsSchema>;

export const adminRunsSchema = z.object({
  runs: z.array(adminRunSummarySchema),
  next: z.uuid().nullable(),
});

export const adminStepSummarySchema = z.object({
  key: z.string(),
  kind: z.string(),
  status: z.string(),
  attempts: z.int(),
  wakeAt: instant,
  startedAt: instant,
  finishedAt: instant,
  // Revision 1.
  role: stepRoleSchema.optional(),
  error: z.object({ name: z.string().nullable(), message: z.string().nullable() }).nullish(),
  /** Revision 19: how many times it was started again after the application was cut in it. */
  interruptions: z.int().optional(),
});

export const adminRunSchema = adminRunSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  leaseUntil: instant,
  steps: z.array(adminStepSummarySchema),
  truncated: z.boolean(),
  // Revision 1.
  leaseOwner: z.string().nullish(),
  idempotencyKey: z.string().nullish(),
  trigger: z
    .object({ occurrenceId: z.uuid(), event: z.string().nullable(), at: instant })
    .nullish(),
  /** The clock of Postgres when it was read: what delays are counted against. */
  now: instant.optional(),
  /**
   * Revision 16: its retries, the oldest first, with the steps each started again as they were
   * before (the engine deletes them to do them again).
   */
  retries: z
    .array(
      z.object({
        at: z.iso.datetime({ offset: true }),
        steps: z.array(
          z.object({
            key: z.string(),
            attempts: z.int(),
            startedAt: instant,
            finishedAt: instant,
            error: z
              .object({ name: z.string().nullable(), message: z.string().nullable() })
              .nullable(),
          }),
        ),
      }),
    )
    .optional(),
  /** Revision 17: the run « Relancer avec la même entrée » made it from, if it did. */
  relaunchOf: z.uuid().nullish(),
  /** Revision 17: the runs made from it the same way, the oldest first (100 at most). */
  relaunches: z
    .array(z.object({ id: z.uuid(), status: runStatusSchema, createdAt: instant }))
    .optional(),
  /**
   * Revision 18: the turn it waits for, when its workflow runs one at a time: the value it does by,
   * as JSON (empty for the whole workflow), and the run that has the turn, unless a request does.
   */
  turn: z
    .object({
      value: z.string(),
      behind: z.object({ id: z.uuid(), status: runStatusSchema, createdAt: instant }).nullable(),
    })
    .nullish(),
});

export const adminStepSchema = adminStepSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  event: z.string().nullable(),
  match: value,
  matchedOccurrenceId: z.uuid().nullable(),
  /** A sleep or a wait the test mode cut short: when it was to wake. Absent before the column. */
  plannedWakeAt: instant.optional(),
});

/** Revision 1: how the engine is doing. */
export const adminEngineSchema = z.object({
  now: instant,
  outbox: z.object({ pending: z.int(), oldest: instant }),
  overdue: z.object({
    seconds: z.number(),
    runs: z.int(),
    oldest: instant,
    // Revision 2: the same runs by workflow, every one: the parts add up to `runs`.
    workflows: z.array(z.object({ slug: z.string(), runs: z.int(), oldest: instant })).optional(),
  }),
  leases: z.object({ running: z.int(), expired: z.int() }),
  workers: z.array(z.object({ worker: z.string(), running: z.int() })),
  openWaits: z.int(),
});

/**
 * Revision 2, `GET /admin/v1/app`: which app answers, the workflows it runs (those run in a
 * request too) and the versions it keeps, what starts them, what they emit and wait for, and the
 * events it knows. A trigger the platform does not know yet is kept as it is, by its type.
 */
export const adminAppSchema = z.object({
  id: z.string(),
  port: z.int(),
  serves: z.object({ root: z.boolean(), modules: z.array(z.string()) }),
  workflows: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      version: z.int(),
      /** Its documentation, in Markdown; none before the definition gave one. */
      description: z.string().nullable().optional(),
      /**
       * The NestJS module that declares it (`OrdersShippingModule`); none in the root module of
       * the app. Before, the module of its definition (`orders/shipping`): a name to show either way.
       */
      module: z.string().nullable().optional(),
      inRequest: z.boolean(),
      versions: z.array(
        z.object({
          version: z.int(),
          trigger: z.object({
            type: z.string(),
            method: z.string().optional(),
            path: z.string().optional(),
            event: z.string().optional(),
          }),
          emits: z.array(z.string()),
          waits: z.array(z.string()),
        }),
      ),
    }),
  ),
  events: z.array(z.object({ name: z.string(), label: z.string().nullable() })),
});

/**
 * Revision 12, `GET /admin/v1/instances`: the processes of every app of the project, each with its
 * commit and what its code does (`GET /admin/v1/app` as it said it), and whether it still runs:
 * seen within the last 30 s. A description this platform cannot read is kept as none.
 */
export const adminInstancesSchema = z.object({
  now: instant,
  instances: z.array(
    z.object({
      id: z.string(),
      app: z.string(),
      commit: z.string().nullable(),
      description: adminAppSchema.nullable().catch(null),
      startedAt: z.iso.datetime({ offset: true }),
      seenAt: z.iso.datetime({ offset: true }),
      running: z.boolean(),
    }),
  ),
});
export type AdminInstances = z.infer<typeof adminInstancesSchema>;

export type AdminMeta = z.infer<typeof adminMetaSchema>;
export type AdminApp = z.infer<typeof adminAppSchema>;
export type AdminEngine = z.infer<typeof adminEngineSchema>;
export type StepRole = z.infer<typeof stepRoleSchema>;
export type AdminWorkflows = z.infer<typeof adminWorkflowsSchema>;
export type AdminRuns = z.infer<typeof adminRunsSchema>;
export type AdminRun = z.infer<typeof adminRunSchema>;
export type AdminStep = z.infer<typeof adminStepSchema>;

// Revision 5: the test mode of a project in development (Local), which the console calls from the
// browser.

/** A breakpoint: before the step of this key (`shipping.label`) of the workflow. */
export const adminBreakpointSchema = z.object({
  workflow: z.string().min(1).max(200),
  step: z.string().min(1).max(500),
});
export const adminTestBreakpointsSchema = z.object({ breakpoints: z.array(adminBreakpointSchema) });

/** A run started, or an emission recorded, by the test mode. */
export const adminTestCreatedSchema = z.object({ id: z.uuid() });

/** An emission of the project: from a run (`sourceRunId`), or from outside the engine. */
export const adminEmissionSchema = z.object({
  id: z.uuid(),
  seq: z.int(),
  event: z.string(),
  payload: z.unknown(),
  sourceRunId: z.uuid().nullable(),
  sourceStepKey: z.string().nullable(),
  createdAt: instant,
  dispatchedAt: instant,
});
export const adminTestEmissionsSchema = z.object({
  emissions: z.array(adminEmissionSchema),
  /** The `seq` to ask after for the next ones. */
  last: z.int().nullable(),
});

/** What a route of the app answered to « Envoyer la requête ». */
export const adminTestAnswerSchema = z.object({
  status: z.int(),
  contentType: z.string().nullable(),
  body: z.string(),
  truncated: z.boolean(),
  ms: z.int(),
});

export type AdminBreakpoint = z.infer<typeof adminBreakpointSchema>;
export type AdminEmission = z.infer<typeof adminEmissionSchema>;
export type AdminTestAnswer = z.infer<typeof adminTestAnswerSchema>;

/** Revision 6: how a filter of the rows compares a column with its value. */
export const ROW_FILTER_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "null",
  "notNull",
  // Revision 15: one of a list of values (`rows.in`).
  "in",
  // Revision 29: the rows whose value another row holds too (`rows.duplicates`); `value` may be
  // `{ with: [other columns of the same uniqueness], ignoreCase: true }`.
  "duplicate",
] as const;
export type RowFilterOp = (typeof ROW_FILTER_OPS)[number];

/** Revision 6: at most this many rows in a page, or deleted at once. */
export const MAX_ROWS = 100;

export const adminTableColumnSchema = z.object({
  name: z.string(),
  /** Its type in Postgres: `uuid`, `integer`, `timestamp with time zone`… */
  type: z.string(),
  notNull: z.boolean(),
  hasDefault: z.boolean(),
  primaryKey: z.boolean(),
  /**
   * Revision 7: the values it takes, where its code lists them (`pgEnum`, `text({ enum })`). The
   * list is the code's: Postgres keeps it only for a `pgEnum`.
   */
  values: z.array(z.string()).optional(),
  /** Revision 23: its code marks it private (`privateColumn`): shown only when asked for. */
  private: z.boolean().optional(),
});

/** What Postgres does to the rows that point at a row deleted: the `ON DELETE` of their key. */
export const DELETE_ACTIONS = [
  "no action",
  "restrict",
  "cascade",
  "set null",
  "set default",
] as const;
export type DeleteAction = (typeof DELETE_ACTIONS)[number];

export const adminTableSchema = z.object({
  name: z.string(),
  columns: z.array(adminTableColumnSchema),
  /** The columns of its primary key: none, and its rows are read only. */
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(
    z.object({
      columns: z.array(z.string()),
      table: z.string(),
      foreignColumns: z.array(z.string()),
      /**
       * Revision 15: what deleting the row it points at does to its rows, as the code declares it
       * (`no action` when it says nothing).
       */
      onDelete: z.enum(DELETE_ACTIONS).optional(),
    }),
  ),
});

/** Revision 6: the tables of the code of the project, and whether their rows may be written. */
export const adminTablesSchema = z.object({
  writes: z.boolean(),
  tables: z.array(adminTableSchema),
});

/** A row as plain JSON, by column: a date as text, a bigint as its digits. */
export const adminRowValuesSchema = z.record(z.string(), z.unknown());

export const adminRowsSchema = z.object({
  rows: z.array(adminRowValuesSchema),
  /** How many rows the filters keep, in all the pages. */
  total: z.int().min(0),
});

export const adminRowSchema = z.object({ row: adminRowValuesSchema });

export const adminDeletedSchema = z.object({ deleted: z.int().min(0) });

const rowFilterLeafSchema = z.object({
  column: z.string().min(1),
  op: z.enum(ROW_FILTER_OPS),
  value: z.unknown().optional(),
});

/** A filter, or (revision 24) a group of them kept all together (`all`) or any one (`any`). */
export type RowFilterNode =
  | z.infer<typeof rowFilterLeafSchema>
  | { all: RowFilterNode[] }
  | { any: RowFilterNode[] };

export const rowFilterSchema: z.ZodType<RowFilterNode> = z.lazy(() =>
  z.union([
    rowFilterLeafSchema,
    z.object({ all: z.array(rowFilterSchema).min(1).max(MAX_ROW_FILTERS) }),
    z.object({ any: z.array(rowFilterSchema).min(1).max(MAX_ROW_FILTERS) }),
  ]),
);

export type AdminTables = z.infer<typeof adminTablesSchema>;
export type AdminTable = z.infer<typeof adminTableSchema>;
export type AdminRows = z.infer<typeof adminRowsSchema>;
export type RowFilter = z.infer<typeof rowFilterSchema>;

/** Revision 6: at most this many filters on a page of rows. */
export const MAX_ROW_FILTERS = 20;

/** The name of a table of the code, as a path of the platform carries it. */
export const tableNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/, { error: () => say("common.tableName") });

/** Whether `text` is a list of filters of the rows in JSON, as the admin API reads it. */
function isFilterList(text: string) {
  try {
    return z.array(rowFilterSchema).max(MAX_ROW_FILTERS).safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

/**
 * Whether a list of filters in JSON uses `in`, which only revision 15 reads: the platform asks
 * for it first, so that an older project is said to need regenerating rather than refusing.
 */
export function filtersUseIn(text: string | undefined) {
  const leaves = (nodes: readonly RowFilterNode[]): RowFilterNode[] =>
    nodes.flatMap((node) =>
      "all" in node ? leaves(node.all) : "any" in node ? leaves(node.any) : [node],
    );
  const parsed = parsedFilters(text);
  return (
    parsed !== undefined && leaves(parsed).some((filter) => "op" in filter && filter.op === "in")
  );
}

/** The filters of a request as the admin API reads them, none when there are none or no good ones. */
function parsedFilters(text: string | undefined) {
  if (text === undefined) return undefined;
  try {
    return z.array(rowFilterSchema).parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Whether a list of filters in JSON uses `duplicate`, which only revision 29 reads (`rows.duplicates`). */
export function filtersUseDuplicate(text: string | undefined) {
  const leaves = (nodes: readonly RowFilterNode[]): RowFilterNode[] =>
    nodes.flatMap((node) =>
      "all" in node ? leaves(node.all) : "any" in node ? leaves(node.any) : [node],
    );
  const parsed = parsedFilters(text);
  return (
    parsed !== undefined &&
    leaves(parsed).some((filter) => "op" in filter && filter.op === "duplicate")
  );
}

/**
 * Whether a list of filters in JSON holds a group, which only revision 24 reads (`rows.groups`): the
 * platform asks for it first, as for `in`.
 */
export function filtersUseGroups(text: string | undefined) {
  return parsedFilters(text)?.some((node) => "all" in node || "any" in node) ?? false;
}

/** The other columns a filter `duplicate` reads with its own (`value.with`). */
function otherColumnsOf(filter: z.infer<typeof rowFilterLeafSchema>): string[] {
  const { value } = filter;
  if (filter.op !== "duplicate" || typeof value !== "object" || value === null) return [];
  const { with: others } = value as { with?: unknown };
  return Array.isArray(others)
    ? others.filter((name): name is string => typeof name === "string")
    : [];
}

/** The columns a list of filters in JSON reads, those of its groups included. */
export function filteredColumns(text: string | undefined) {
  const columns = (nodes: readonly RowFilterNode[]): string[] =>
    nodes.flatMap((node) =>
      "all" in node
        ? columns(node.all)
        : "any" in node
          ? columns(node.any)
          : [node.column, ...otherColumnsOf(node)],
    );
  return columns(parsedFilters(text) ?? []);
}

/** Revision 6: what the platform asks of a page of rows, which it relays as it is. */
export const rowsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_ROWS).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  sort: z.string().min(1).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  /**
   * Asked of the tool, never relayed to the application: the only columns to give, by name and
   * comma, so that a list that uses two (a picker) does not carry the others to the browser.
   */
  columns: z
    .string()
    .regex(/^[A-Za-z_]\w{0,62}(?:,[A-Za-z_]\w{0,62}){0,9}$/)
    .optional(),
  /** The filters, all kept, as JSON: `[{"column":"status","op":"eq","value":"paid"}]`. */
  filter: z
    .string()
    .refine(isFilterList, `A JSON list of at most ${MAX_ROW_FILTERS} filters`)
    .optional(),
});
export type RowsQuery = z.infer<typeof rowsQuerySchema>;

/** The most rows one request deletes: a page of them. */
export const MAX_DELETED_ROWS = MAX_ROWS;

/** The values of the columns of a primary key, which name a row: at least one. */
const rowKeySchema = adminRowValuesSchema.refine((key) => Object.keys(key).length > 0, {
  error: () => say("common.rowKey"),
});

/** A row to add, by column: a column left out takes its default. */
export const insertRowSchema = z.object({ values: adminRowValuesSchema });

/** Revision 15: at most this many rows added at once, and values in a filter `in`: a page. */
export const MAX_INSERTED_ROWS = MAX_ROWS;

/** Revision 15: rows to add, all or none, each as `insertRowSchema` gives its values. */
export const insertRowsSchema = z.object({
  rows: z.array(adminRowValuesSchema).min(1).max(MAX_INSERTED_ROWS),
});

/** Revision 15: the rows added, as the project wrote them, in the order given. */
export const adminInsertedRowsSchema = z.object({ rows: z.array(adminRowValuesSchema) });

/** A row to change, named by its primary key, and the new values of some of its columns. */
export const updateRowSchema = z.object({ key: rowKeySchema, values: adminRowValuesSchema });

/** The rows to delete, each named by its primary key. */
export const deleteRowsSchema = z.object({
  keys: z.array(rowKeySchema).min(1).max(MAX_DELETED_ROWS),
});

/**
 * Revision 26: the access of a person who signs in to the APIs (ADR 0069), by their id in
 * `auth_users`. What is left out stays as it is; a null role is none.
 */
export const changePersonAccessSchema = z
  .strictObject({
    id: z.string().min(1).max(500),
    role: z.string().min(1).max(200).nullable().optional(),
    blocked: z.boolean().optional(),
  })
  .refine(({ role, blocked }) => role !== undefined || blocked !== undefined, {
    error: "Give role or blocked",
  });

/** The person as the project wrote them. */
export const adminPersonAccessSchema = z.object({
  id: z.string(),
  role: z.string().nullable(),
  blocked: z.boolean(),
});

export type ChangePersonAccess = z.infer<typeof changePersonAccessSchema>;
export type AdminPersonAccess = z.infer<typeof adminPersonAccessSchema>;
export type InsertRow = z.infer<typeof insertRowSchema>;
export type InsertRows = z.infer<typeof insertRowsSchema>;
export type UpdateRow = z.infer<typeof updateRowSchema>;
export type DeleteRows = z.infer<typeof deleteRowsSchema>;

// Revision 8: the statistics of the runs over a window (`/admin/v1/stats/*`).

/** The sizes of the buckets the statistics count in: 5 minutes, an hour, a day. */
export const STAT_BUCKETS = ["5m", "1h", "1d"] as const;
export const statBucketSchema = z.enum(STAT_BUCKETS);
export type StatBucket = z.infer<typeof statBucketSchema>;

/** The length of each bucket, in milliseconds. */
export const STAT_BUCKET_MS: Record<StatBucket, number> = {
  "5m": 5 * 60_000,
  "1h": 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

/** At most this many buckets in a window: 30 days fit by the hour, not by 5 minutes. */
export const MAX_STAT_BUCKETS = 750;

/** At most this many rows of a ranking: the slowest steps, the groups of errors. */
export const MAX_STAT_ROWS = 50;

/**
 * The window of the statistics, as the platform takes it and relays it as it is. Its buckets
 * start at `from`: a client that wants them on its own hours or days gives a `from` on one of
 * them. The project refuses, with a 400, a window that ends before it starts or holds too many
 * buckets.
 */
export const statsQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }),
  /** Now, by the clock of the project's database, when not given. */
  to: z.iso.datetime({ offset: true }).optional(),
  bucket: statBucketSchema.optional(),
  /** One slug, or several with commas. */
  workflow: commaList(z.string()).optional(),
});
export const rankedStatsQuerySchema = statsQuerySchema.extend({
  limit: z
    .string()
    .regex(/^[1-9]\d?$/, { error: () => say("common.rows") })
    .refine((value) => Number(value) <= MAX_STAT_ROWS, {
      error: () => say("common.maxRows", { max: MAX_STAT_ROWS }),
    })
    .optional(),
});
export const stepStatsQuerySchema = rankedStatsQuerySchema.omit({ bucket: true });
export type StatsQuery = z.infer<typeof statsQuerySchema>;
export type RankedStatsQuery = z.infer<typeof rankedStatsQuerySchema>;
export type StepStatsQuery = z.infer<typeof stepStatsQuerySchema>;

const statWindow = {
  from: instant,
  to: instant,
  bucket: statBucketSchema,
  /** Where each bucket starts, from `from` on. */
  buckets: z.array(instant),
};
/** One value per bucket, in the order of `buckets`. */
const perBucket = z.array(z.int());
const percentiles = z.object({
  p50: z.int().nullable(),
  p95: z.int().nullable(),
  p99: z.int().nullable(),
});
/** Per bucket; none for a bucket where no run ended. */
const percentilesPerBucket = z.object({
  p50: z.array(z.int().nullable()),
  p95: z.array(z.int().nullable()),
  p99: z.array(z.int().nullable()),
});

/** The runs started in each bucket, by workflow and by how they ended so far. */
export const adminRunStatsSchema = z.object({
  ...statWindow,
  workflows: z.array(
    z.object({
      slug: z.string(),
      completed: perBucket,
      failed: perBucket,
      cancelled: perBucket,
      /** Pending, running, asleep, waiting or paused: not ended yet. */
      unfinished: perBucket,
      /**
       * Revision 25: the calls run in the request that were refused (4xx). Absent before: `failed`
       * counts them.
       */
      refused: perBucket.optional(),
    }),
  ),
});

/**
 * How long the runs started in each bucket lasted once ended, in milliseconds: in all, and
 * active, without their sleeps and waits. `overall` is the same over the whole window.
 */
export const adminDurationStatsSchema = z.object({
  ...statWindow,
  runs: perBucket,
  total: percentilesPerBucket,
  active: percentilesPerBucket,
  overall: z.object({ runs: z.int(), total: percentiles, active: percentiles }),
});

/** The steps of the code that took the longest, by their 95th percentile, in milliseconds. */
export const adminStepStatsSchema = z.object({
  from: instant,
  to: instant,
  steps: z.array(
    z.object({
      workflow: z.string(),
      /** Its key without the numbers of its repetitions: `log#2` is `log`. */
      step: z.string(),
      /** How many times it ran. */
      count: z.int(),
      /** In how many runs. */
      runs: z.int(),
      p50: z.int().nullable(),
      p95: z.int().nullable(),
      p99: z.int().nullable(),
      max: z.int().nullable(),
    }),
  ),
});

/**
 * The runs that failed in the window, by when they failed: grouped by workflow, the step that
 * failed and their error, the groups with the most failures first.
 */
export const adminErrorStatsSchema = z.object({
  ...statWindow,
  /** The runs that failed in the window, all groups together. */
  failed: z.int(),
  /** How many groups they make, of which `errors` gives the first ones. */
  groups: z.int(),
  errors: z.array(
    z.object({
      workflow: z.string(),
      /** None when the run failed outside any step. */
      step: z.string().nullable(),
      name: z.string(),
      message: z.string(),
      runs: z.int(),
      first: instant,
      last: instant,
      series: perBucket,
    }),
  ),
});

export type AdminRunStats = z.infer<typeof adminRunStatsSchema>;
export type AdminDurationStats = z.infer<typeof adminDurationStatsSchema>;
export type AdminStepStats = z.infer<typeof adminStepStatsSchema>;
export type AdminErrorStats = z.infer<typeof adminErrorStatsSchema>;

/** Revision 9: the windows of the measures, the last hour by minute and the last 24 hours by hour. */
export const METRIC_WINDOWS = ["1h", "24h"] as const;
export type MetricWindow = (typeof METRIC_WINDOWS)[number];
/** Revision 9: the window of the measures, the last hour when not given. */
export const adminMetricsQuerySchema = z.object({ window: z.enum(METRIC_WINDOWS).optional() });

/** A value by bucket, in the order of `buckets`; none where nothing was measured. */
const measured = z.array(z.number().nullable());
const counted = z.array(z.int());

/**
 * Revision 9: what the app measures of itself since it started, in memory: its process each minute
 * and its HTTP requests by route, the admin API and the health checks left out.
 */
export const adminMetricsSchema = z.object({
  instance: z.object({ id: z.string() }),
  now: instant,
  startedAt: instant,
  window: z.enum(METRIC_WINDOWS),
  bucket: z.enum(["1m", "1h"]),
  buckets: z.array(instant),
  /** Where the measures start: the first bucket, or the start of the process if later. */
  from: instant,
  /** The bounds the durations are counted in, in milliseconds (those of OpenTelemetry). */
  durationBounds: z.array(z.number()),
  /**
   * The heap and the event loop are those of Node: an app of another language (ADR 0032) leaves
   * them out, and says the memory and the processor alone.
   */
  process: z.object({
    /** In megabytes, the highest of each bucket. */
    rss: measured,
    heapUsed: measured.optional(),
    /** The share of one core, the mean of each bucket. */
    cpu: measured,
    /** The delay of the event loop, in milliseconds: the mean of its median, the highest p99. */
    eventLoopP50: measured.optional(),
    eventLoopP99: measured.optional(),
    current: z.object({
      rss: z.number(),
      heapUsed: z.number().optional(),
      cpu: z.number(),
      eventLoopP50: z.number().optional(),
      eventLoopP99: z.number().optional(),
    }),
  }),
  /** By route as declared (`GET /orders/:id`), the busiest first. */
  routes: z.array(
    z.object({
      method: z.string(),
      route: z.string(),
      requests: counted,
      clientErrors: counted,
      serverErrors: counted,
      /** The 95th percentile of each bucket, in milliseconds. */
      p95: measured,
      /** Over the window, in milliseconds. */
      durations: z.object({
        p50: z.number().nullable(),
        p95: z.number().nullable(),
        p99: z.number().nullable(),
      }),
    }),
  ),
  /** The requests that matched no route, by bucket. */
  unmatched: counted,
});
export type AdminMetrics = z.infer<typeof adminMetricsSchema>;

/** Revision 9: pino's levels, the lowest first. */
export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
/** At most this many lines in one read of the log. */
export const MAX_LOG_LINES = 500;

/** Revision 9: what the log is read by; the lines after `after`, from `level` up. */
export const adminLogsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional(),
  level: z.enum(LOG_LEVELS).optional(),
  q: z.string().trim().max(200).optional(),
  traceId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  runId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LOG_LINES).optional(),
});
export type AdminLogsQuery = z.infer<typeof adminLogsQuerySchema>;

/** Revision 9: the last lines of the log of the app, oldest first, as it wrote them. */
export const adminLogsSchema = z.object({
  instance: z.object({ id: z.string() }),
  lines: z.array(
    z.object({
      /** Its number, from 1 at the start of the process. */
      seq: z.int(),
      time: z.string().nullable(),
      level: z.enum(LOG_LEVELS).nullable(),
      message: z.string().nullable(),
      /** The trace it was written in (`trace_id` of OpenTelemetry): one request. */
      traceId: z.string().nullable(),
      runId: z.string().nullable(),
      /** The line as written, JSON, cut where it was too long. */
      text: z.string(),
      truncated: z.boolean(),
    }),
  ),
  /** The oldest line still kept: a reader further behind lost the lines in between. */
  first: z.int(),
  /** The last line written: `after` of the next read. */
  last: z.int(),
  limits: z.object({ lines: z.int(), bytes: z.int(), line: z.int() }),
});
export type AdminLogs = z.infer<typeof adminLogsSchema>;

/** The most names one question of revision 21 asks about: a project declares a few dozen. */
export const MAX_VARIABLES = 200;

/** The name of an environment variable, as a `.env` file writes it. */
export const variableNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .max(200);

/** Revision 21: the names asked for, separated by commas (`names=DATABASE_URL,APPS_SECRET`). */
export const adminVariablesQuerySchema = z.object({
  names: z
    .string()
    .transform((value) => value.split(",").filter((name) => name !== ""))
    .pipe(z.array(variableNameSchema).min(1).max(MAX_VARIABLES)),
});

/**
 * Revision 21: which of the names asked for the app has no value (not set, or empty), in the order
 * asked. The tool lists what is missing in an environment and never what it holds (ADR 0043).
 */
export const adminVariablesSchema = z.object({ missing: z.array(variableNameSchema) });
export type AdminVariables = z.infer<typeof adminVariablesSchema>;

/** Revision 10: the actions on a run that answer the run as they leave it (ADR 0028). */
export const RUN_ACTIONS = ["cancel", "pause", "resume", "retry"] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

/** Revision 10: a run as an action leaves it. */
export const adminRunActedSchema = z.object({
  id: z.uuid(),
  status: runStatusSchema,
  /** Paused or cancelled while its step in flight finishes: it stops before the next one. */
  stopping: z.boolean(),
});
export type AdminRunActed = z.infer<typeof adminRunActedSchema>;

/** Revision 10: the new run of « Relancer avec la même entrée ». */
export const adminRunRelaunchedSchema = z.object({ id: z.uuid() });

/** Revision 10: what « Couper » and « Réactiver » send. */
export const workflowEnabledBodySchema = z.object({ enabled: z.boolean() });

/** Revision 10: whether a workflow takes new runs, as « Couper » and « Réactiver » leave it. */
export const adminWorkflowEnabledSchema = z.object({ slug: z.string(), enabled: z.boolean() });
