import { randomUUID } from "node:crypto";

import { and, asc, count, desc, eq, inArray, type SQL, sql } from "drizzle-orm";

import { KEPT_PROBLEMS } from "./call-problems";
import { type Json, readable } from "./codec";
import type { WorkflowDb } from "./context";
import { readInstances } from "./instances";
import { MASK, masked, SECRET_KEYS } from "./steps";
import {
  wfEventOccurrences,
  wfEvents,
  wfRuns,
  wfSteps,
  wfSyncFailures,
  wfTurns,
  wfWorkflows,
  wfWorkflowVersions,
} from "./tables";

// What an operator reads of the runs, to follow them from outside: the admin API of an app, or
// any tool of the project. Reads only, on the indexes the engine has; values come out as plain
// JSON (`readable`), never in the encoding a replay needs.

export type RunStatus = (typeof wfRuns.$inferSelect)["status"];

/** The statuses of a run, in the order of its life. */
export const RUN_STATUSES = wfRuns.status.enumValues;

/** At most this many steps in a run: a loop of thousands of turns is read step by step. */
export const MAX_STEPS = 2000;

/** At most this many runs in a page. */
export const MAX_RUNS = 100;

/**
 * The revision of version 1 this engine serves. A revision only adds: a client reads `features`
 * before it asks for what an older project would not know, and would answer as if unasked.
 */
export const ADMIN_REVISION = 28;

/** What each revision adds to the one before, by name: revision 1, then 2, 3, 4, 5, 6, 7, 8, 9 and 10. */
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
  // Revision 4: the branch of the code that runs, in development (Local).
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
  // Revision 10: the actions on the runs and the workflows: cancel, pause, resume,
  // retry and relaunch a run, cut a workflow and let it go on again.
  "actions",
  // Revision 11: the commit of the code that runs (`meta.commit`), as APP_COMMIT says it.
  "meta.commit",
  // Revision 12: the processes of every app of the project, from wf.instances (`/admin/v1/instances`).
  "instances",
  // Revision 13: the status `blocked` of a run whose version no process alive keeps.
  "runs.blocked",
  // Revision 14: the state of each version (active, draining, retired) as the processes alive keep
  // it, and its runs not finished (`workflows[].versions[].unfinished`).
  "versions.unfinished",
  // Revision 15: the data, for the tab Données: a filter `in` (`rows.in`), rows added by the
  // hundred, all or none (`rows.batch`), and what deleting a row does to those that point at it
  // (`tables.onDelete`).
  "rows.in",
  "rows.batch",
  "tables.onDelete",
  // Revision 16: the retries of a run, with the steps each started again as they were
  // (`runs/:id`, `retries`).
  "runs.retries",
  // Revision 17: the run a run relaunches, and the runs that relaunch it (`runs/:id`,
  // `relaunchOf`, `relaunches`).
  "runs.relaunch",
  // Revision 18: the turn a run waits for, when its workflow runs one at a time (`runs/:id`,
  // `turn`).
  "runs.turn",
  // Revision 19: how many times a step was started again after its app was cut (`runs/:id`,
  // `steps[].interruptions`).
  "steps.interruptions",
  // Revision 20: every feature served is listed, those of revision 0 included (`runs`, `workflows`),
  // so that an app of another language may serve some only, and the tool reads them all alike.
  "explicit",
  "runs",
  "workflows",
  // Revision 21: which of the variables asked for the app has no value, by name, never a value
  // (`/admin/v1/variables?names=`).
  "variables",
  // Revision 22: the statistics count the workflows run in the request too (`wf.sync_counts`).
  "stats.requests",
  // Revision 23: the columns the code marks private (`privateColumn(…)`), which the console hides by
  // default (`tables[].columns[].private`).
  "tables.private",
  // Revision 24: the filters of the rows may be grouped (`{ "any": [...] }`, `{ "all": [...] }`).
  "rows.groups",
  // Revision 25: the calls of the workflows run in the request over the last hours, and why the
  // last ones were refused or failed (`/admin/v1/calls`, `/admin/v1/calls/problems`); the
  // statistics count the refusals apart from the failures (`stats/runs`, `refused`).
  "calls",
] as const;

/**
 * Revision 26: the route that changes the role of a person who signs in to the APIs, or blocks them
 * (`/admin/v1/people`). Revision 27: the test mode calls a route as one of them (`as`). Served, and
 * listed, only where the project has such people.
 */
export const PEOPLE_FEATURES = ["people", "test.as"] as const;

/**
 * Revision 28: what a role and some profiles could do, counted by the simulator an extension
 * registered (`POST /admin/v1/simulate/:extension`). Listed by the app that has one.
 */
export const SIMULATION_FEATURES = ["simulate"] as const;

/** Revision 8: the sizes of the buckets the statistics count in, in seconds. */
export const STAT_BUCKETS = { "5m": 300, "1h": 3600, "1d": 86_400 } as const;
export type StatBucket = keyof typeof STAT_BUCKETS;
export const STAT_BUCKET_NAMES = Object.keys(STAT_BUCKETS) as [StatBucket, ...StatBucket[]];

/** At most this many buckets in a window: 30 days fit by the hour, not by 5 minutes. */
export const MAX_BUCKETS = 750;

/** At most this many rows of a ranking: the slowest steps, the groups of errors. */
export const MAX_STAT_ROWS = 50;

/** At most this many characters of an error message, by which the errors are grouped. */
const STAT_MESSAGE_LENGTH = 300;

/**
 * A window of the statistics. The buckets start at `from`, one after the other: a client that
 * wants them on its own hours or days (its time zone) gives a `from` on one of them.
 */
export interface StatWindow {
  from: Date;
  /** Now, by the clock of Postgres, when not given. */
  to?: Date | undefined;
  bucket: StatBucket;
  /** One workflow or several, by slug; all of them when not given. */
  workflow?: string | readonly string[] | undefined;
}

/** A window the statistics refuse: it ends before it starts, or holds too many buckets. */
export class StatWindowError extends Error {
  override readonly name = "StatWindowError";
}

/** At most this many emissions in a page of the test mode. */
export const MAX_EMISSIONS = 100;

/** What the runs are sorted by: when they started, or how long they lasted (or last, so far). */
export const RUN_SORTS = ["createdAt", "duration"] as const;
export type RunSort = (typeof RUN_SORTS)[number];

/**
 * The window of `recent` in the workflows: the runs started in it, and the runs that failed in it,
 * however long before they started (a sleep or a wait can last days).
 */
export const RECENT_HOURS = 24;

/**
 * Which runs `workflows` counts by status. `all` reads every run, which a big table makes slow;
 * `active` only those that are not finished, through the partial indexes of the engine.
 */
export const WORKFLOW_COUNTS = ["all", "active"] as const;
export type WorkflowCounts = (typeof WORKFLOW_COUNTS)[number];

/** A wake-up later than this is overdue: the catch-up runs every second. */
const OVERDUE_SECONDS = 5;

/** Which runs: each condition given narrows them; none, all of them. */
export interface RunConditions {
  /** One workflow or several, by slug. */
  workflow?: string | readonly string[] | undefined;
  status?: RunStatus | readonly RunStatus[] | undefined;
  version?: number | undefined;
  /** Started at this instant or after. */
  from?: Date | undefined;
  /** Started before this instant. */
  to?: Date | undefined;
  /** In milliseconds, from its start to its end, or to now while it is not finished. */
  minDuration?: number | undefined;
  maxDuration?: number | undefined;
  /** Words of its error (its name, its message), whatever their case. */
  error?: string | undefined;
  /** It has a step of this key. */
  step?: string | undefined;
  /** Words of its input, whatever their case. */
  input?: string | undefined;
}

export interface RunFilter extends RunConditions {
  sort?: RunSort | undefined;
  order?: "asc" | "desc" | undefined;
  /** The id of the last run of the previous page. */
  after?: string | undefined;
  limit: number;
}

/** A value searched as itself in an ILIKE: its %, _ and \\ are not patterns. */
const contains = (words: string) => `%${words.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const listOf = <Item>(value: Item | readonly Item[] | undefined) =>
  value === undefined
    ? undefined
    : Array.isArray(value)
      ? (value as readonly Item[])
      : [value as Item];

/** How long a run lasted, or lasts so far, in milliseconds: what `duration` sorts and bounds. */
const durationOf = (runs: { createdAt: unknown; finishedAt: unknown }) =>
  sql<number>`(extract(epoch from coalesce(${runs.finishedAt}, now()) - ${runs.createdAt}) * 1000)`;

/** A string of the text of a jsonb, its quotes apart. */
const CHARS = `(?:[^"\\\\]|\\\\.)*`;
/** A key that says a secret, with its colon. */
const SECRET_KEY = `"${CHARS}(?:${SECRET_KEYS})${CHARS}": `;

/**
 * The input of a run as a search reads it: nothing `masked` hides, or a search would give it away
 * letter by letter. An object or a list under a secret key takes what follows it out of the search.
 */
function searchedInput(input: unknown) {
  const replaced = (text: SQL, pattern: string, by: string) =>
    sql`regexp_replace(${text}, ${pattern}, ${by}, 'gi')`;
  let text = sql`${input}::text`;
  text = replaced(text, `(${SECRET_KEY})[{\\[].*$`, `\\1"${MASK}"`);
  text = replaced(text, `(${SECRET_KEY})("${CHARS}"|[^",{}\\[\\]]+)`, `\\1"${MASK}"`);
  // An address without its credentials, its query and its fragment.
  text = replaced(text, `(https?://)(?:[^"/?#\\\\\\s]|\\\\.)*@`, "\\1");
  text = replaced(text, `("https?://[^"?#]*)[?#]${CHARS}"`, `\\1"`);
  // One in the text of a message: a line break is written \\n there, and what follows it goes too.
  return replaced(text, `(https?://[^"?#\\s]*)[?#](?:[^"\\\\\\s]|\\\\.)*`, "\\1");
}

/**
 * An input or a payload as the admin API shows it: what it was given is kept whole, for a replay,
 * and the secrets it names are masked for whoever reads.
 */
const shownInput = (stored: unknown) => masked(readable(stored)) as Json;

/** The conditions of a filter on wf.runs, but those of the dimension a facet counts by. */
function conditionsOf(filter: RunConditions, but?: "workflow" | "status" | "version") {
  const conditions: SQL[] = [];
  const workflows = listOf(filter.workflow);
  if (workflows !== undefined && but !== "workflow") {
    // On the runs' own column, not on the slug through the join: Postgres then knows the
    // workflows when it plans and reads their runs off (workflow_id, created_at). Through the
    // join it would walk the index of all runs, every one of them for a workflow that has few.
    conditions.push(
      sql`${wfRuns.workflowId} in (select ${wfWorkflows.id} from ${wfWorkflows} where ${inArray(wfWorkflows.slug, [...workflows])})`,
    );
  }
  const statuses = listOf(filter.status);
  if (statuses !== undefined && but !== "status") {
    conditions.push(inArray(wfRuns.status, [...statuses]));
  }
  if (filter.version !== undefined && but !== "version") {
    conditions.push(eq(wfRuns.version, filter.version));
  }
  if (filter.from !== undefined) {
    conditions.push(sql`${wfRuns.createdAt} >= ${filter.from.toISOString()}`);
  }
  if (filter.to !== undefined) {
    conditions.push(sql`${wfRuns.createdAt} < ${filter.to.toISOString()}`);
  }
  if (filter.minDuration !== undefined) {
    conditions.push(sql`${durationOf(wfRuns)} >= ${filter.minDuration}`);
  }
  if (filter.maxDuration !== undefined) {
    conditions.push(sql`${durationOf(wfRuns)} <= ${filter.maxDuration}`);
  }
  if (filter.error !== undefined) {
    conditions.push(sql`${wfRuns.error}::text ilike ${contains(filter.error)}`);
  }
  if (filter.input !== undefined) {
    // Among what is shown: a search that reached the secrets would give them away, letter by letter.
    conditions.push(sql`${searchedInput(wfRuns.input)} ilike ${contains(filter.input)}`);
  }
  if (filter.step !== undefined) {
    conditions.push(
      sql`exists (select 1 from ${wfSteps} where ${wfSteps.runId} = ${wfRuns.id} and ${wfSteps.stepKey} = ${filter.step})`,
    );
  }
  return conditions;
}

/**
 * What a row of the journal stands for. Compensations and emissions are written as steps (their
 * keys say so: `undo:<key>`, `<key>.emit:<event>#<n>`): an operator, and a statistic, must not
 * read them as steps of the workflow itself.
 */
export const STEP_ROLES = ["step", "sleep", "wait", "emit", "undo"] as const;
export type StepRole = (typeof STEP_ROLES)[number];

export function stepRole(key: string, kind: string): StepRole {
  if (key.startsWith("undo:")) {
    return "undo";
  }
  if (kind === "sleep" || kind === "wait") {
    return kind;
  }
  return /(?:^|\.)emit:.+#\d+$/.test(key) ? "emit" : "step";
}

function runOf(row: typeof wfRuns.$inferSelect & { workflow: string }) {
  return {
    id: row.id,
    workflow: row.workflow,
    version: row.version,
    status: row.status,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
    /** When it is due next: a sleep, the end of a wait, or a retry. */
    wakeAt: row.wakeAt,
  };
}

/**
 * The turn a run of a workflow that runs one at a time waits for, and the run that has it, unless a
 * request does: a workflow HTTP is not recorded.
 */
async function turnOfRun(db: WorkflowDb, run: typeof wfRuns.$inferSelect, slug: string) {
  if (run.status !== "pending" || run.turnKey === null) {
    return null;
  }
  const [turn] = await db
    .select({
      holder: wfTurns.holder,
      run: { id: wfRuns.id, status: wfRuns.status, createdAt: wfRuns.createdAt },
    })
    .from(wfTurns)
    .leftJoin(wfRuns, eq(wfRuns.id, wfTurns.holder))
    .where(and(eq(wfTurns.slug, slug), eq(wfTurns.value, run.turnKey)));
  // Its own turn, or that of nobody: it waits for a worker, as any other run.
  if (!turn || turn.holder === run.id) {
    return null;
  }
  return {
    /** The value the workflow runs one at a time by, as JSON; empty for the whole workflow. */
    value: run.turnKey,
    /** None when a request has the turn: it is no run. */
    behind: turn.run,
  };
}

/** The clock of Postgres, which decides every delay: a reader compares with it, not with its own. */
const now = () => sql<Date>`now()`.mapWith(wfRuns.createdAt);

/** An instant of `db.execute`, which gives a timestamptz as the text Postgres writes. */
function toDate(value: Date | string | null | undefined) {
  return value === null || value === undefined ? null : new Date(value);
}

async function clockOf(db: WorkflowDb) {
  const { rows } = await db.execute<{ now: string }>(sql`select now() as now`);
  return toDate(rows[0]?.now);
}

/** A span of the statistics, its end now by the clock of Postgres when not given. */
async function spanOf(db: WorkflowDb, { from, to }: { from: Date; to?: Date | undefined }) {
  const end = to ?? (await clockOf(db)) ?? new Date();
  if (!(end.getTime() > from.getTime())) {
    throw new StatWindowError("The window ends before it starts: `to` must come after `from`");
  }
  return { from, to: end };
}

/** A window and its buckets, from `from` on, the last one cut by `to`. */
async function windowOf(db: WorkflowDb, window: StatWindow) {
  const { from, to } = await spanOf(db, window);
  const size = STAT_BUCKETS[window.bucket] * 1000;
  const count = Math.ceil((to.getTime() - from.getTime()) / size);
  if (count > MAX_BUCKETS) {
    throw new StatWindowError(
      `At most ${MAX_BUCKETS} buckets in a window, not ${count}: a longer bucket than ${window.bucket}`,
    );
  }
  return {
    from,
    to,
    bucket: window.bucket,
    size,
    buckets: Array.from({ length: count }, (_, index) => new Date(from.getTime() + index * size)),
  };
}
type Window = Awaited<ReturnType<typeof windowOf>>;

/** The bucket of an instant of the window, by its index from 0. */
const bucketOf = (window: Window, instant: SQL) =>
  sql`floor(extract(epoch from ${instant} - ${window.from.toISOString()}::timestamptz) * 1000 / ${window.size}::int)::int`;

/**
 * The runs `r` of the workflows a window names. On the runs' own column, as `conditionsOf` does:
 * the planner then reads their runs off (workflow_id, created_at).
 */
function ofWorkflows(workflow: StatWindow["workflow"]) {
  const workflows = listOf(workflow);
  if (workflows === undefined) {
    return sql``;
  }
  return workflows.length === 0
    ? sql`and false`
    : sql`and r.workflow_id in (select id from wf.workflows where slug in ${[...workflows]})`;
}

/** The counters of the workflows run in the request, of the slugs a window names. */
function ofSlugs(workflow: StatWindow["workflow"]) {
  const workflows = listOf(workflow);
  if (workflows === undefined) {
    return sql``;
  }
  return workflows.length === 0 ? sql`and false` : sql`and c.slug in ${[...workflows]}`;
}

/**
 * The key of a step without the numbers of its repetitions (`log#2` is `log`, `try#3.call` is
 * `try.call`): a statistic counts a step of the code, whatever the turn of a loop.
 */
const stepOf = (key: SQL) => sql`regexp_replace(${key}, '#[0-9]+', '', 'g')`;

/** How a run ended, as the statistics count it: running, sleeping or waiting is not ended yet. */
export const RUN_OUTCOMES = ["completed", "failed", "cancelled", "unfinished"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

const outcomeOf = (status: RunStatus): RunOutcome =>
  status === "completed" || status === "failed" || status === "cancelled" ? status : "unfinished";

/** A count per bucket, every bucket there, empty or not. */
const zeros = (window: Window) => window.buckets.map(() => 0);

function addTo(counts: number[], index: number, value: number) {
  if (index >= 0 && index < counts.length) {
    counts[index] = (counts[index] ?? 0) + value;
  }
}

/** A duration out of Postgres, in whole milliseconds; none when no run gave one. */
const milliseconds = (value: number | string | null | undefined) =>
  value === null || value === undefined ? null : Math.round(Number(value));

/** Which app of the project serves the admin API: its id in the definition. */
export interface AdminApp {
  id: string;
}

/**
 * The reads of the admin API, on the database of the app. Every app of a project reads the whole
 * database; `app` says which one answers, so that a client that reached another app than the one
 * it meant sees it.
 */
export function createAdmin(
  db: WorkflowDb,
  {
    app,
    branch = null,
    commit = null,
    test = false,
    instance = { id: randomUUID(), startedAt: new Date() },
    people = false,
  }: {
    app: AdminApp;
    branch?: string | null;
    /** Revision 11: the commit of the code that runs, as it was told at its start; none unknown. */
    commit?: string | null;
    /** Whether the test mode is open: in development by default. */
    test?: boolean;
    /**
     * Revision 9: this process, as its telemetry names it (`service.instance.id`): several
     * instances of one app each answer for themselves. When it started: a console of the test mode
     * sends its breakpoints again after it.
     */
    instance?: { id: string; startedAt: Date };
    /** Revision 26: whether people sign in to the APIs, whose access the app then changes. */
    people?: boolean;
  },
) {
  const { startedAt } = instance;
  return {
    /** What this admin API serves, for a client that reads projects of several revisions. */
    async meta() {
      const clock = await clockOf(db);
      return {
        api: "admin" as const,
        version: 1 as const,
        revision: ADMIN_REVISION,
        features: [...ADMIN_FEATURES, ...(people ? PEOPLE_FEATURES : [])],
        limits: { runs: MAX_RUNS, steps: MAX_STEPS },
        now: clock,
        app: { id: app.id },
        // The branch of the code that runs, read once at its start: none in production.
        branch,
        commit,
        test,
        startedAt,
        instance: { id: instance.id },
      };
    },

    /**
     * The emissions of the project, in the order they were recorded, for the test mode: those
     * after `after` (a `seq`), or the last ones. Each with what emitted it, a run or none (an
     * emission from outside the engine: a route of the app, or the test mode).
     */
    /**
     * Revision 12: the processes of every app of the project, each with the commit and the
     * description of its code, and whether it still runs: seen within the last 30 s.
     */
    async instances() {
      const [now, instances] = await Promise.all([clockOf(db), readInstances(db)]);
      return { now, instances };
    },

    async emissions({ after, limit = MAX_EMISSIONS }: { after?: number; limit?: number } = {}) {
      const rows = await db
        .select({
          id: wfEventOccurrences.id,
          seq: wfEventOccurrences.seq,
          event: wfEvents.name,
          payload: wfEventOccurrences.payload,
          sourceRunId: wfEventOccurrences.sourceRunId,
          sourceStepKey: wfEventOccurrences.sourceStepKey,
          createdAt: wfEventOccurrences.createdAt,
          dispatchedAt: wfEventOccurrences.dispatchedAt,
        })
        .from(wfEventOccurrences)
        .innerJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
        .where(after === undefined ? undefined : sql`${wfEventOccurrences.seq} > ${after}`)
        .orderBy(after === undefined ? desc(wfEventOccurrences.seq) : asc(wfEventOccurrences.seq))
        .limit(limit);
      const ordered = after === undefined ? rows.toReversed() : rows;
      return {
        emissions: ordered.map((row) => ({
          ...row,
          seq: Number(row.seq),
          payload: shownInput(row.payload),
        })),
        last: ordered.at(-1)?.seq ?? after ?? null,
      };
    },

    /**
     * Every workflow the apps of the project synced, with its versions, its runs by status (all of
     * them, or the active ones), what happened in the last `RECENT_HOURS` hours, and when a run of
     * it last failed.
     */
    async workflows({ counts = "all" }: { counts?: WorkflowCounts } = {}) {
      // Three statements, so that the pool of the admin API serves them at once.
      const [workflows, versions, statusCounts] = await Promise.all([
        // Per workflow, each count a range of an index, never the whole table: the runs started in
        // the window on (workflow_id, created_at), and those that failed in it, whenever they
        // started, on (workflow_id, finished_at) of the failed runs, whose last entry also says
        // when one last failed.
        db.execute<{
          id: string;
          slug: string;
          name: string;
          enabled: boolean;
          current_version: number;
          since: string;
          runs: number;
          failed: number;
          last: string | null;
          last_failed: string | null;
        }>(sql`
          with recent as (select now() - make_interval(hours => ${RECENT_HOURS}::int) as since)
          select w.id, w.slug, w.name, w.enabled, w.current_version, recent.since,
            r.runs, f.failed, l.last, lf.last_failed
          from wf.workflows w
          cross join recent
          cross join lateral (
            select count(*)::int as runs
            from wf.runs
            where workflow_id = w.id and created_at >= recent.since
          ) r
          cross join lateral (
            select count(*)::int as failed
            from wf.runs
            where workflow_id = w.id and status = 'failed' and finished_at >= recent.since
          ) f
          cross join lateral (select max(created_at) as last from wf.runs where workflow_id = w.id) l
          cross join lateral (
            select max(finished_at) as last_failed
            from wf.runs
            where workflow_id = w.id and status = 'failed'
          ) lf
          order by w.slug
        `),
        db
          .select({
            workflowId: wfWorkflowVersions.workflowId,
            version: wfWorkflowVersions.version,
            status: wfWorkflowVersions.status,
            trigger: wfWorkflowVersions.triggerType,
            createdAt: wfWorkflowVersions.createdAt,
          })
          .from(wfWorkflowVersions)
          .orderBy(asc(wfWorkflowVersions.version)),
        counts === "all"
          ? db
              .select({
                workflowId: wfRuns.workflowId,
                version: wfRuns.version,
                status: wfRuns.status,
                runs: count(),
              })
              .from(wfRuns)
              .groupBy(wfRuns.workflowId, wfRuns.version, wfRuns.status)
          : // Three branches, each on its partial index of wf.runs: the due runs, the running ones,
            // the blocked ones.
            db
              .execute<{
                workflowId: string;
                version: number;
                status: RunStatus;
                runs: number;
              }>(sql`
                select workflow_id as "workflowId", version, status, count(*)::int as runs
                from wf.runs where status in ('pending', 'sleeping', 'waiting')
                group by workflow_id, version, status
                union all
                select workflow_id, version, status, count(*)::int
                from wf.runs where status = 'running'
                group by workflow_id, version, status
                union all
                select workflow_id, version, status, count(*)::int
                from wf.runs where status = 'blocked'
                group by workflow_id, version, status
              `)
              .then(({ rows }) => rows),
      ]);
      const versionsOf = Map.groupBy(versions, (version) => version.workflowId);
      const countsOf = Map.groupBy(statusCounts, (row) => row.workflowId);
      return workflows.rows.map((workflow) => ({
        slug: workflow.slug,
        name: workflow.name,
        enabled: workflow.enabled,
        currentVersion: workflow.current_version,
        versions: (versionsOf.get(workflow.id) ?? []).map(
          ({ workflowId: _workflow, ...version }) => ({
            ...version,
            /** Its runs not finished, among those `counts` reads: retiring it waits for none. */
            unfinished: (countsOf.get(workflow.id) ?? [])
              .filter(
                (row) => row.version === version.version && outcomeOf(row.status) === "unfinished",
              )
              .reduce((sum, row) => sum + row.runs, 0),
          }),
        ),
        runs: (countsOf.get(workflow.id) ?? []).reduce<Partial<Record<RunStatus, number>>>(
          (runs, row) => ({ ...runs, [row.status]: (runs[row.status] ?? 0) + row.runs }),
          {},
        ),
        /** Which runs `runs` counts. */
        counts,
        recent: {
          hours: RECENT_HOURS,
          since: toDate(workflow.since),
          runs: workflow.runs,
          failed: workflow.failed,
        },
        lastRunAt: toDate(workflow.last),
        /** When a run of it last failed, however long ago. */
        lastFailedAt: toDate(workflow.last_failed),
      }));
    },

    /**
     * The runs a filter keeps, the most recent first (or the longest, or the other way round), a
     * page at a time. By duration, a run not finished counts up to now: it lasts longer at each
     * read, and can move from one page to another while a client reads them.
     */
    async runs({ sort = "createdAt", order = "desc", after, limit, ...filter }: RunFilter) {
      const conditions = conditionsOf(filter);
      // What the runs are sorted by: `by` on the rows of the page, `of` on the run `after` alone.
      const { by, of } =
        sort === "duration"
          ? {
              by: durationOf(wfRuns),
              of: durationOf({ createdAt: sql`created_at`, finishedAt: sql`finished_at` }),
            }
          : { by: sql`${wfRuns.createdAt}`, of: sql`created_at` };
      const { direction, comparison } =
        order === "desc"
          ? { direction: desc, comparison: sql`<` }
          : { direction: asc, comparison: sql`>` };
      if (after !== undefined) {
        // Ids are not ordered by time across workers: the page goes on from where the last run
        // was, by what it is sorted by, then by id.
        conditions.push(
          sql`(${by}, ${wfRuns.id}) ${comparison} (select ${of}, id from wf.runs where id = ${after})`,
        );
      }
      const rows = await db
        .select({ run: wfRuns, workflow: wfWorkflows.slug })
        .from(wfRuns)
        .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
        .where(and(...conditions))
        .orderBy(direction(by), direction(wfRuns.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit).map((row) => runOf({ ...row.run, workflow: row.workflow }));
      return { runs: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
    },

    /**
     * How many runs a filter keeps, by status, by workflow and by version: each count with the
     * conditions on the other dimensions only, so that a facet says what choosing it would give.
     */
    async facets(filter: RunConditions) {
      const [statuses, workflows, versions] = await Promise.all([
        db
          .select({ value: wfRuns.status, runs: count() })
          .from(wfRuns)
          .where(and(...conditionsOf(filter, "status")))
          .groupBy(wfRuns.status),
        db
          .select({ value: wfWorkflows.slug, runs: count() })
          .from(wfRuns)
          .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
          .where(and(...conditionsOf(filter, "workflow")))
          .groupBy(wfWorkflows.slug),
        db
          .select({ value: wfRuns.version, runs: count() })
          .from(wfRuns)
          .where(and(...conditionsOf(filter, "version")))
          .groupBy(wfRuns.version),
      ]);
      const counts = (rows: { value: string | number; runs: number }[]) =>
        Object.fromEntries(rows.map((row) => [String(row.value), row.runs]));
      return {
        status: counts(statuses) as Partial<Record<RunStatus, number>>,
        workflow: counts(workflows),
        version: counts(versions),
      };
    },

    /**
     * Revision 25: the calls of each workflow run in the request in the last `RECENT_HOURS` hours,
     * with the last one that was refused or failed. Counted by 5 minutes: those of the bucket the
     * window starts in are in it.
     */
    async calls() {
      const { rows } = await db.execute<{
        since: string;
        slug: string | null;
        completed: number;
        refused: number;
        failed: number;
        problem_at: string | null;
        problem_status: number | null;
        last_failed: string | null;
      }>(sql`
        with recent as (select now() - make_interval(hours => ${RECENT_HOURS}::int) as since),
        counted as (
          select c.slug, sum(c.completed)::int as completed, sum(c.refused)::int as refused,
            sum(c.failed)::int as failed, max(c.at) filter (where c.failed > 0) as failed_at
          from wf.sync_counts c, recent
          where c.at > recent.since - interval '5 minutes'
          group by c.slug
        )
        select recent.since, c.slug, c.completed, c.refused, c.failed,
          p.at as problem_at, p.status as problem_status,
          -- A failure the refusals after it pushed out of the kept calls: its 5 minutes are known.
          coalesce(f.at, c.failed_at) as last_failed
        from recent
        left join counted c on true
        left join lateral (
          select at, status from wf.sync_failures
          where slug = c.slug and at >= recent.since
          order by at desc, id desc limit 1
        ) p on true
        left join lateral (
          select at from wf.sync_failures
          where slug = c.slug and at >= recent.since and not (status between 400 and 499)
          order by at desc, id desc limit 1
        ) f on true
        order by c.slug
      `);
      return {
        hours: RECENT_HOURS,
        since: toDate(rows[0]?.since),
        /** Those called in the window, by slug. */
        workflows: rows.flatMap((row) =>
          row.slug === null
            ? []
            : [
                {
                  slug: row.slug,
                  completed: row.completed,
                  refused: row.refused,
                  failed: row.failed,
                  lastProblem:
                    row.problem_at === null || row.problem_status === null
                      ? null
                      : { at: toDate(row.problem_at), status: row.problem_status },
                  lastFailedAt: toDate(row.last_failed),
                },
              ],
        ),
      };
    },

    /**
     * Revision 25: the last calls of a workflow run in the request that were refused or failed,
     * the newest first, however long ago: those the engine keeps.
     */
    async callProblems(workflow: string) {
      const problems = await db
        .select({
          id: wfSyncFailures.id,
          at: wfSyncFailures.at,
          status: wfSyncFailures.status,
          message: wfSyncFailures.message,
          traceId: wfSyncFailures.traceId,
        })
        .from(wfSyncFailures)
        .where(eq(wfSyncFailures.slug, workflow))
        .orderBy(desc(wfSyncFailures.at), desc(wfSyncFailures.id))
        // Two calls that end at once may leave one more than is kept, until the next one.
        .limit(KEPT_PROBLEMS);
      return { problems };
    },

    /**
     * Revision 8: the runs started in each bucket of a window, by workflow and by how they ended
     * so far. On the indexes of the runs by start: those of the window, never the whole table.
     */
    async runStats(filter: StatWindow) {
      const window = await windowOf(db, filter);
      const { rows } = await db.execute<{
        workflow: string;
        bucket: number;
        status: RunStatus;
        runs: number;
      }>(sql`
        select w.slug as workflow, ${bucketOf(window, sql`r.created_at`)} as bucket, r.status,
          count(*)::int as runs
        from wf.runs r
        join wf.workflows w on w.id = r.workflow_id
        where r.created_at >= ${window.from.toISOString()}
          and r.created_at < ${window.to.toISOString()}
          ${ofWorkflows(filter.workflow)}
        group by 1, 2, 3
      `);
      // Revision 22: those run in the request, counted by 5 minutes.
      const requests = await db.execute<{
        workflow: string;
        bucket: number;
        completed: number;
        failed: number;
        refused: number;
      }>(sql`
        select c.slug as workflow, ${bucketOf(window, sql`c.at`)} as bucket,
          sum(c.completed)::int as completed, sum(c.failed)::int as failed,
          sum(c.refused)::int as refused
        from wf.sync_counts c
        where c.at >= ${window.from.toISOString()}
          and c.at < ${window.to.toISOString()}
          ${ofSlugs(filter.workflow)}
        group by 1, 2
      `);
      const workflows = new Map<string, Record<RunOutcome | "refused", number[]>>();
      const countsOf = (slug: string) => {
        const counts = workflows.get(slug) ?? {
          completed: zeros(window),
          failed: zeros(window),
          cancelled: zeros(window),
          unfinished: zeros(window),
          refused: zeros(window),
        };
        workflows.set(slug, counts);
        return counts;
      };
      for (const row of rows) {
        addTo(countsOf(row.workflow)[outcomeOf(row.status)], row.bucket, row.runs);
      }
      for (const row of requests.rows) {
        const counts = countsOf(row.workflow);
        addTo(counts.completed, row.bucket, row.completed);
        addTo(counts.failed, row.bucket, row.failed);
        addTo(counts.refused, row.bucket, row.refused);
      }
      return {
        from: window.from,
        to: window.to,
        bucket: window.bucket,
        buckets: window.buckets,
        /** Those that started a run in the window, by slug. */
        workflows: [...workflows]
          .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([slug, counts]) => ({ slug, ...counts })),
      };
    },

    /**
     * Revision 8: how long the runs started in each bucket lasted, once ended (completed or
     * failed), in percentiles: in all, and active, without their sleeps and waits.
     */
    async durationStats(filter: StatWindow) {
      const window = await windowOf(db, filter);
      // Each pause from its start to its end, or to the end of the run if it never ended, and
      // never below zero: the clock of Postgres can go back a little between two statements.
      const { rows } = await db.execute<{
        overall: number;
        bucket: number | null;
        runs: number;
        total_p50: number | null;
        total_p95: number | null;
        total_p99: number | null;
        active_p50: number | null;
        active_p95: number | null;
        active_p99: number | null;
      }>(sql`
        with ended as (
          select ${bucketOf(window, sql`r.created_at`)} as bucket,
            greatest(0, extract(epoch from r.finished_at - r.created_at) * 1000)::float8 as total,
            greatest(0, extract(epoch from r.finished_at - r.created_at) * 1000 - coalesce((
              select sum(greatest(0, extract(epoch from
                least(coalesce(s.finished_at, r.finished_at), r.finished_at) - s.started_at) * 1000))
              from wf.steps s
              where s.run_id = r.id and s.kind in ('sleep', 'wait') and s.started_at is not null
            ), 0))::float8 as active
          from wf.runs r
          where r.created_at >= ${window.from.toISOString()}
            and r.created_at < ${window.to.toISOString()}
            and r.status in ('completed', 'failed')
            ${ofWorkflows(filter.workflow)}
        )
        select grouping(bucket) as overall, bucket, count(*)::int as runs,
          percentile_cont(0.5) within group (order by total) as total_p50,
          percentile_cont(0.95) within group (order by total) as total_p95,
          percentile_cont(0.99) within group (order by total) as total_p99,
          percentile_cont(0.5) within group (order by active) as active_p50,
          percentile_cont(0.95) within group (order by active) as active_p95,
          percentile_cont(0.99) within group (order by active) as active_p99
        from ended
        group by grouping sets ((bucket), ())
      `);
      const series = () => window.buckets.map((): number | null => null);
      const total = { p50: series(), p95: series(), p99: series() };
      const active = { p50: series(), p95: series(), p99: series() };
      const runs = zeros(window);
      let overall = {
        runs: 0,
        total: { p50: null, p95: null, p99: null } as Record<"p50" | "p95" | "p99", number | null>,
        active: { p50: null, p95: null, p99: null } as Record<"p50" | "p95" | "p99", number | null>,
      };
      for (const row of rows) {
        const percentiles = {
          total: {
            p50: milliseconds(row.total_p50),
            p95: milliseconds(row.total_p95),
            p99: milliseconds(row.total_p99),
          },
          active: {
            p50: milliseconds(row.active_p50),
            p95: milliseconds(row.active_p95),
            p99: milliseconds(row.active_p99),
          },
        };
        if (Number(row.overall) === 1) {
          overall = { runs: row.runs, ...percentiles };
          continue;
        }
        const index = row.bucket ?? -1;
        if (index < 0 || index >= runs.length) {
          continue;
        }
        runs[index] = row.runs;
        for (const [kind, of] of [
          ["total", total],
          ["active", active],
        ] as const) {
          of.p50[index] = percentiles[kind].p50;
          of.p95[index] = percentiles[kind].p95;
          of.p99[index] = percentiles[kind].p99;
        }
      }
      return {
        from: window.from,
        to: window.to,
        bucket: window.bucket,
        buckets: window.buckets,
        /** The runs ended in each bucket, which the percentiles are of. */
        runs,
        total,
        active,
        /** The same over the whole window. */
        overall,
      };
    },

    /**
     * Revision 8: the steps of the code that took the longest, by their 95th percentile, among the
     * runs started in a window. Each step counted under its key without its repetitions (`log#2`
     * is `log`); compensations, emissions, sleeps and waits are not steps of the code.
     */
    async stepStats(filter: Omit<StatWindow, "bucket"> & { limit?: number | undefined }) {
      const { from, to } = await spanOf(db, filter);
      const limit = Math.min(filter.limit ?? 10, MAX_STAT_ROWS);
      const { rows } = await db.execute<{
        workflow: string;
        step: string;
        count: number;
        runs: number;
        p50: number | null;
        p95: number | null;
        p99: number | null;
        max: number | null;
      }>(sql`
        with timed as (
          select r.workflow_id, s.run_id, ${stepOf(sql`s.step_key`)} as step,
            greatest(0, extract(epoch from s.finished_at - s.started_at) * 1000)::float8 as took
          from wf.runs r
          join wf.steps s on s.run_id = r.id
          where r.created_at >= ${from.toISOString()}
            and r.created_at < ${to.toISOString()}
            ${ofWorkflows(filter.workflow)}
            and s.kind = 'step' and s.status in ('completed', 'failed')
            and s.started_at is not null and s.finished_at is not null
            and s.step_key not like 'undo:%'
            and s.step_key !~ '(^|[.])emit:.+#[0-9]+$'
        )
        select w.slug as workflow, timed.step, count(*)::int as count,
          count(distinct timed.run_id)::int as runs,
          percentile_cont(0.5) within group (order by took) as p50,
          percentile_cont(0.95) within group (order by took) as p95,
          percentile_cont(0.99) within group (order by took) as p99,
          max(took) as max
        from timed
        join wf.workflows w on w.id = timed.workflow_id
        group by w.slug, timed.step
        order by p95 desc, workflow, step
        limit ${limit}
      `);
      return {
        from,
        to,
        steps: rows.map((row) => ({
          workflow: row.workflow,
          step: row.step,
          /** How many times it ran: a step in a loop runs several times in a run. */
          count: row.count,
          /** In how many runs. */
          runs: row.runs,
          p50: milliseconds(row.p50),
          p95: milliseconds(row.p95),
          p99: milliseconds(row.p99),
          max: milliseconds(row.max),
        })),
      };
    },

    /**
     * Revision 8: the runs that failed in a window (by when they failed, whenever they started),
     * grouped by workflow, the step that failed, and the name and message of their error; the
     * groups with the most failures first, each with its failures per bucket. On the index of the
     * failed runs by when they ended.
     */
    async errorStats(filter: StatWindow & { limit?: number | undefined }) {
      const window = await windowOf(db, filter);
      const limit = Math.min(filter.limit ?? 10, MAX_STAT_ROWS);
      const { rows } = await db.execute<{
        workflow: string;
        step: string | null;
        name: string;
        message: string;
        runs: number;
        first: string;
        last: string;
        series: [number, number][] | null;
        failed: number;
        groups: number;
      }>(sql`
        with failed as (
          select w.slug as workflow, r.finished_at,
            ${bucketOf(window, sql`r.finished_at`)} as bucket,
            coalesce(r.error->>'name', 'Error') as name,
            left(coalesce(r.error->>'message', ''), ${STAT_MESSAGE_LENGTH}::int) as message,
            (
              select ${stepOf(sql`s.step_key`)} from wf.steps s
              where s.run_id = r.id and s.status = 'failed' and s.step_key not like 'undo:%'
              order by s.finished_at desc nulls last, s.step_key
              limit 1
            ) as step
          from wf.runs r
          join wf.workflows w on w.id = r.workflow_id
          where r.status = 'failed'
            and r.finished_at >= ${window.from.toISOString()}
            and r.finished_at < ${window.to.toISOString()}
            ${ofWorkflows(filter.workflow)}
        ),
        grouped as (
          select workflow, step, name, message, count(*)::int as runs,
            min(finished_at) as first, max(finished_at) as last
          from failed
          group by workflow, step, name, message
        ),
        top as (
          select * from grouped
          order by runs desc, last desc, workflow, message
          limit ${limit}
        )
        select top.*,
          (
            select json_agg(json_build_array(b.bucket, b.runs))
            from (
              select f.bucket, count(*)::int as runs
              from failed f
              where f.workflow = top.workflow and f.step is not distinct from top.step
                and f.name = top.name and f.message = top.message
              group by f.bucket
            ) b
          ) as series,
          (select count(*)::int from failed) as failed,
          (select count(*)::int from grouped) as groups
        from top
        order by top.runs desc, top.last desc, top.workflow, top.message
      `);
      return {
        from: window.from,
        to: window.to,
        bucket: window.bucket,
        buckets: window.buckets,
        /** The runs that failed in the window, all groups together. */
        failed: rows[0]?.failed ?? 0,
        /** How many groups they make, of which `errors` gives the first ones. */
        groups: rows[0]?.groups ?? 0,
        errors: rows.map((row) => {
          const series = zeros(window);
          for (const [bucket, runs] of row.series ?? []) {
            addTo(series, bucket, runs);
          }
          return {
            workflow: row.workflow,
            /** The step that failed, under its key without repetitions; none outside a step. */
            step: row.step,
            name: row.name,
            message: row.message,
            runs: row.runs,
            first: toDate(row.first),
            last: toDate(row.last),
            series,
          };
        }),
      };
    },

    /**
     * A run and its timeline: its steps in the order they started, without what they hold, which
     * `step` reads one at a time; but with the name and message of a step that failed.
     */
    async run(id: string) {
      // The steps need only the id: both are read at once, the steps dropped if there is no run.
      const [[row], steps, relaunches] = await Promise.all([
        db
          .select({
            run: wfRuns,
            workflow: wfWorkflows.slug,
            triggerEvent: wfEvents.name,
            triggerAt: wfEventOccurrences.createdAt,
            now: now(),
          })
          .from(wfRuns)
          .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
          .leftJoin(wfEventOccurrences, eq(wfEventOccurrences.id, wfRuns.triggerOccurrenceId))
          .leftJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
          .where(eq(wfRuns.id, id)),
        db
          .select({
            key: wfSteps.stepKey,
            kind: wfSteps.kind,
            status: wfSteps.status,
            attempts: wfSteps.attempts,
            interruptions: wfSteps.interruptions,
            wakeAt: wfSteps.wakeAt,
            startedAt: wfSteps.startedAt,
            finishedAt: wfSteps.finishedAt,
            errorName: sql<string | null>`${wfSteps.error}->>'name'`,
            errorMessage: sql<string | null>`left(${wfSteps.error}->>'message', 300)`,
          })
          .from(wfSteps)
          .where(eq(wfSteps.runId, id))
          .orderBy(sql`${wfSteps.startedAt} asc nulls last`, asc(wfSteps.stepKey))
          .limit(MAX_STEPS + 1),
        db
          .select({ id: wfRuns.id, status: wfRuns.status, createdAt: wfRuns.createdAt })
          .from(wfRuns)
          .where(eq(wfRuns.relaunchOf, id))
          .orderBy(asc(wfRuns.createdAt), asc(wfRuns.id))
          .limit(MAX_RUNS),
      ]);
      if (!row) {
        return undefined;
      }
      const { run } = row;
      return {
        ...runOf({ ...run, workflow: row.workflow }),
        input: shownInput(run.input),
        output: readable(run.output),
        error: readable(run.error),
        /** Running: the worker holds it until then, and another takes it over after. */
        leaseUntil: run.leaseUntil,
        /** The worker that holds it, while it runs. */
        leaseOwner: run.leaseOwner,
        idempotencyKey: run.idempotencyKey,
        /** Revision 17: the run « Relancer avec la même entrée » made it from, if it did. */
        relaunchOf: run.relaunchOf,
        /** Revision 17: the runs made from it the same way, the oldest first, `MAX_RUNS` at most. */
        relaunches,
        /** Revision 18: the turn it waits for, if it does. */
        turn: await turnOfRun(db, run, row.workflow),
        /** The emission that started it, if an event did. */
        trigger:
          run.triggerOccurrenceId === null
            ? null
            : { occurrenceId: run.triggerOccurrenceId, event: row.triggerEvent, at: row.triggerAt },
        now: row.now,
        steps: steps.slice(0, MAX_STEPS).map(({ errorName, errorMessage, ...step }) => ({
          ...step,
          role: stepRole(step.key, step.kind),
          error:
            errorName === null && errorMessage === null
              ? null
              : { name: errorName, message: errorMessage },
        })),
        truncated: steps.length > MAX_STEPS,
        /** Revision 16: its retries, the oldest first, with the steps each started again. */
        retries: (run.retries ?? []).map(({ at, steps: before }) => ({
          at: new Date(at),
          steps: before.map((step) => ({
            ...step,
            startedAt: toDate(step.startedAt),
            finishedAt: toDate(step.finishedAt),
          })),
        })),
      };
    },

    /** One step of a run, with what it worked on, what it gave and how it failed. */
    async step(runId: string, key: string) {
      const [row] = await db
        .select({ step: wfSteps, event: wfEvents.name })
        .from(wfSteps)
        .leftJoin(wfEvents, eq(wfEvents.id, wfSteps.eventId))
        .where(and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, key)));
      if (!row) {
        return undefined;
      }
      const { step } = row;
      return {
        key: step.stepKey,
        kind: step.kind,
        role: stepRole(step.stepKey, step.kind),
        status: step.status,
        attempts: step.attempts,
        interruptions: step.interruptions,
        input: shownInput(step.input),
        output: readable(step.output),
        error: readable(step.error),
        wakeAt: step.wakeAt,
        /** A sleep or a wait the test mode cut short: when it was to wake. */
        plannedWakeAt: step.plannedWakeAt,
        startedAt: step.startedAt,
        finishedAt: step.finishedAt,
        /** A wait: the event it expects, what its payload must hold, the emission that came. */
        event: row.event,
        match: step.match as Json | null,
        matchedOccurrenceId: step.matchedOccurrenceId,
      };
    },

    /**
     * How the engine is doing, each count on a partial index: the emissions the dispatcher has
     * not handled, the runs due for longer than the catch-up allows and of which workflows, the
     * leases, the workers that hold runs, the open waits. One statement: one connection of the
     * pool, and every count read in one snapshot, at the instant of the clock it gives.
     */
    async engine() {
      // A lease is "<worker>:<claim>", one claim per run: the worker is what comes before.
      const { rows } = await db.execute<{
        now: string;
        pending: number;
        outbox_oldest: string | null;
        overdue: number;
        overdue_oldest: string | null;
        overdue_workflows: { slug: string; runs: number; oldest: string }[] | null;
        running: number;
        expired: number;
        workers: { worker: string; running: number }[] | null;
        open_waits: number;
      }>(sql`
        select now() as now, o.pending, o.oldest as outbox_oldest, d.runs as overdue,
          d.oldest as overdue_oldest, d.workflows as overdue_workflows, l.running, l.expired,
          w.workers,
          (select count(*)::int from wf.steps where kind = 'wait' and status = 'pending') as open_waits
        from
          (
            select count(*)::int as pending, min(created_at) as oldest
            from wf.event_occurrences where dispatched_at is null
          ) o,
          (
            -- The overdue runs by workflow, every one of them: a client splits the count between
            -- the apps, and the parts must add up. The total and the oldest are those of the
            -- parts, read in the same scan. As many rows as workflows at most.
            select json_agg(json_build_object('slug', ow.slug, 'runs', g.runs, 'oldest', g.oldest)
                order by g.oldest, ow.slug) as workflows,
              coalesce(sum(g.runs), 0)::int as runs, min(g.oldest) as oldest
            from (
              select workflow_id, count(*)::int as runs, min(wake_at) as oldest
              from wf.runs
              where status in ('pending', 'sleeping', 'waiting')
                and wake_at < now() - make_interval(secs => ${OVERDUE_SECONDS}::double precision)
              group by workflow_id
            ) g
            join wf.workflows ow on ow.id = g.workflow_id
          ) d,
          (
            select count(*)::int as running,
              count(*) filter (where lease_until <= now())::int as expired
            from wf.runs where status = 'running'
          ) l,
          (
            select json_agg(json_build_object('worker', worker, 'running', running)
              order by running desc, worker) as workers
            from (
              select regexp_replace(lease_owner, ':[^:]*$', '') as worker, count(*)::int as running
              from wf.runs where status = 'running' and lease_owner is not null
              group by 1 order by running desc, worker limit 50
            ) g
          ) w
      `);
      const [row] = rows;
      return {
        now: toDate(row?.now),
        outbox: { pending: row?.pending ?? 0, oldest: toDate(row?.outbox_oldest) },
        overdue: {
          seconds: OVERDUE_SECONDS,
          runs: row?.overdue ?? 0,
          oldest: toDate(row?.overdue_oldest),
          /** The same runs by workflow, the one overdue the longest first. */
          workflows: (row?.overdue_workflows ?? []).map((workflow) => ({
            slug: workflow.slug,
            runs: workflow.runs,
            oldest: toDate(workflow.oldest),
          })),
        },
        leases: { running: row?.running ?? 0, expired: row?.expired ?? 0 },
        workers: row?.workers ?? [],
        openWaits: row?.open_waits ?? 0,
      };
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;
