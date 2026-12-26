import { INSTANCE } from "#src/instance";

/**
 * The revision of the admin API this answers: the last the platform knows (packages/schemas of the
 * tool, ADMIN_FEATURES). It lists the features it serves, `explicit` among them (ADR 0032), so the
 * console shows nothing of the runs and the workflows an API with no engine has not.
 */
const REVISION = 28;

/** What an API with no workflow engine serves of its admin API. */
const FEATURES = [
  "meta",
  "meta.app",
  "meta.branch",
  "meta.commit",
  "meta.instance",
  "app",
  "metrics",
  "logs",
  "variables",
  "explicit",
] as const;

/** `tables`, `tables.values` and `tables.private` come with the database. */
const TABLE_FEATURES = [
  "tables",
  "tables.values",
  "tables.private",
  "rows.groups",
  "rows.duplicates",
] as const;

/** Revision 26: the route that changes the access of a person, with the people who sign in. */
const PEOPLE_FEATURES = ["people"] as const;

/** What `GET /admin/v1/meta` answers, as the engine's admin API shapes it. */
export interface LeanAdmin {
  meta(): Promise<{
    api: "admin";
    version: 1;
    revision: number;
    features: string[];
    limits: { runs: number; steps: number };
    now: string;
    app: { id: string };
    branch: string | null;
    commit: string | null;
    test: boolean;
    startedAt: string;
    instance: { id: string };
  }>;
}

/**
 * The admin API of an app with no engine: no run, no workflow and no test mode, so the limits are
 * zero, and the clock is that of the process.
 */
export function createLeanAdmin({
  app,
  branch,
  commit,
  tables,
  people = false,
}: {
  app: { id: string };
  branch: string | null;
  commit: string | null;
  tables: boolean;
  /** Whether people sign in to the APIs of the project (ADR 0069). */
  people?: boolean;
}): LeanAdmin {
  return {
    async meta() {
      return {
        api: "admin",
        version: 1,
        revision: REVISION,
        features: [
          ...FEATURES,
          ...(tables ? TABLE_FEATURES : []),
          ...(people ? PEOPLE_FEATURES : []),
        ],
        limits: { runs: 0, steps: 0 },
        now: new Date().toISOString(),
        app: { id: app.id },
        branch,
        commit,
        test: false,
        startedAt: INSTANCE.startedAt.toISOString(),
        instance: { id: INSTANCE.id },
      };
    },
  };
}
