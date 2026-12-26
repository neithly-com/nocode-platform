import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  checkNewEvent,
  checkNewFunction,
  checkNewModule,
  checkNewTable,
  checkNewWorkflow,
  controllerOf,
  createEvent,
  applyChanges,
  controllerFilesOf,
  createFunction,
  createModule,
  createTable,
  createWorkflow,
  decoratorPathOf,
  type ControllerEdit,
  editWorkflow,
  ENGINE_REGISTRY_PATH,
  guardPathOf,
  isEngineModule,
  kindOfPath,
  NEW_COLUMN_TYPES,
  NEW_FIELD_TYPES,
  NEW_ROUTE_ACCESSES,
  NEW_ROUTE_METHODS,
  readFile,
  type NewColumn,
  type NewEvent,
  type NewFieldType,
  type NewTable,
  type NewWorkflow,
  type TableEdit,
  ROLES_PATH,
  rolesOf,
  sameRole,
  SCHEMA_PATH,
  servesKey,
  servesOperations,
  servesSchedules,
  slugOf,
  userGuardPathOf,
  tableReferenceOf,
  type WrittenFile,
} from "@repo/element-index";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";

import { ApiError, type Api } from "#src/api";
import {
  formatted,
  headOf,
  migrationNote,
  orMissing,
  problemsOf,
  readShown,
  repository,
  type Shown,
  tableChangesOf,
} from "#src/files";
import { respond } from "#src/respond";

const projectId = z.uuid().describe("The id of the project, from list_projects");
const branch = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .describe("The name of a branch, from list_branches");
const folder = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."))
  .describe("A folder under the source of an application, e.g. apps/api/src/orders");

/** The source of the application of `folder`: `apps/api/src`; undefined outside one. */
const sourceOf = (path: string) => /^apps\/[^/]+\/src(?=\/|$)/.exec(path)?.[0];

const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const triggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("http"),
    method: z.enum(NEW_ROUTE_METHODS),
    path: z.string().min(1).max(500).describe("e.g. /orders/:id/ship"),
    status: z.union([z.literal(200), z.literal(201), z.literal(202), z.literal(204)]).optional(),
    // Required: a route with none is public, which an assistant never chose (test of 2026-12-23).
    access: z
      .enum(NEW_ROUTE_ACCESSES)
      .describe(
        "Who may call the route: `key` (the API key of the application, what the console proposes), `user` (a signed-in user) or `public` (anyone, no key). Choose; `public` is for a route open to the internet",
      ),
  }),
  z.object({
    type: z.literal("event"),
    event: z
      .string()
      .min(1)
      .describe("The name of an event of the application, e.g. order.shipped"),
  }),
  z.object({
    type: z.literal("cron"),
    schedule: z
      .string()
      .min(1)
      .max(200)
      .describe("A cron expression of five fields, e.g. 0 6 * * * for each day at 6"),
    timezone: z.string().min(1).max(100).describe("e.g. Europe/Paris or UTC"),
  }),
]);

/** Whether a time of the expression ever comes: not an hour 25, nor a 31st of February. */
function comes(schedule: string, timezone: string) {
  try {
    CronExpressionParser.parse(schedule.trim(), { tz: timezone }).next();
    return true;
  } catch {
    return false;
  }
}

type TableChange =
  | {
      kind: "add-column";
      column: Omit<NewColumn, "references" | "default"> & {
        references?: string;
        default?: boolean | string | number;
      };
    }
  | { kind: "set-unique"; column: string; unique: boolean }
  | { kind: "set-optional"; column: string; optional: boolean }
  | { kind: "add-index"; index: { kind: "unique" | "index"; columns: string[]; name?: string } };

/** The table a relation points at, by its name. */
function referenced(known: readonly IndexElement[], name: string) {
  const tables = known.flatMap((element) => {
    if (element.kind !== "table") return [];
    const reference = tableReferenceOf({
      name: element.name!,
      declaredAs: element.declaredAs!,
      path: element.path,
      columns: element.columns ?? [],
    });
    return reference ? [reference] : [];
  });
  const target = tables.find((candidate) => candidate.name === name);
  if (!target) {
    throw new ApiError(
      `No table named ${name} with a key id: tables are ${tables.map((item) => item.name).join(", ") || "none yet"}`,
    );
  }
  return target;
}

/** A change of `edit_table` as the table editor of the console writes it. */
function tableEdit(
  change: TableChange,
  table: number,
  columns: readonly { name: string; at?: { from: number } }[],
  known: readonly IndexElement[],
): TableEdit {
  if (change.kind === "add-index") return { kind: "index-add", table, index: change.index };
  if (change.kind === "add-column") {
    const { references, default: given, ...rest } = change.column;
    const column: NewColumn = {
      ...rest,
      ...(given === undefined
        ? {}
        : { default: typeof given === "number" ? String(given) : given }),
      ...(references === undefined ? {} : { references: referenced(known, references) }),
    };
    return { kind: "column-add", table, column };
  }
  const column = columns.find((item) => item.name === change.column);
  if (!column) throw new ApiError(`No column named ${change.column} in this table`);
  return change.kind === "set-unique"
    ? { kind: "column-unique", table, column: column.name, unique: change.unique }
    : { kind: "column-optional", at: column.at!.from, optional: change.optional };
}

interface IndexElement {
  kind: string;
  path: string;
  name?: string;
  declaredAs?: string;
  columns?: {
    name: string;
    type: string;
    array?: boolean;
    primaryKey?: boolean;
    private?: boolean;
  }[];
}

/**
 * What the dialogs "new workflow / event / function / table" of the editor do, for the assistant
 * (ADR 0050): the generators of `@repo/element-index` write the files where the project's
 * conventions want them, all or none, as drafts; each file is formatted, and the checks of the
 * editor read it again, so that the answer lists what is wrong.
 */
export function registerElementTools(server: McpServer, api: Api, { writes }: { writes: boolean }) {
  if (!writes) return;

  function define(
    name: string,
    description: string,
    shape: z.ZodRawShape,
    run: (input: never) => Promise<unknown>,
  ) {
    server.registerTool(
      name,
      {
        description: `${description} Saves drafts of the branch (commit them with commit_changes); needs the role Developer or Admin.`,
        inputSchema: shape,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      (input) => respond(() => run(input as never)),
    );
  }

  /** The module nearest `at`, from it up to the source, as the editor's new-element window finds it. */
  async function nearestModule(project: string, name: string, at: string) {
    const root = sourceOf(at);
    if (root === undefined) {
      throw new ApiError(
        `${at} is not in an application: choose a folder under apps/<application>/src`,
      );
    }
    const drafts = (await api.get(`${repository(project)}/drafts`, { branch: name })) as {
      drafts: { path: string; kind: string }[];
    };
    const added = drafts.drafts.filter((draft) => draft.kind === "added");
    const deleted = new Set(
      drafts.drafts.filter((draft) => draft.kind === "deleted").map((draft) => draft.path),
    );
    for (let here = at; ; here = parent(here)) {
      const tree = await orMissing<{ entries: { type: string; path: string }[] }>(
        api.get(`${repository(project)}/tree`, { branch: name, path: here }),
      );
      const modules = [
        ...(tree?.entries ?? []).flatMap((entry) => (entry.type === "file" ? [entry.path] : [])),
        ...added.flatMap((draft) => (parent(draft.path) === here ? [draft.path] : [])),
      ]
        .filter(
          (path) => path.endsWith(".module.ts") && !deleted.has(path) && !isEngineModule(path),
        )
        .toSorted((a, b) => base(a).localeCompare(base(b)));
      const found =
        modules.find((path) => path === `${here}/${base(here)}.module.ts`) ?? modules[0];
      if (found) {
        const shown = await readShown(api, project, name, found);
        if (!shown) throw new ApiError(`${found} is not a text file the tool can read`);
        return { path: found, shown };
      }
      if (here === root) {
        throw new ApiError(
          `No module in ${at} up to ${root}: nothing would provide the new element`,
        );
      }
    }
  }

  /**
   * The tables and events of a branch as the editor shows them. The index reads committed code
   * only: the files drafted since are read here and take its place, or a table and the relation
   * that points at it would need a commit between them.
   */
  async function elements(project: string, name: string): Promise<IndexElement[]> {
    const [index, { drafts }] = await Promise.all([
      api.get(`${repository(project)}/index`, { branch: name }) as Promise<{
        elements: IndexElement[];
      }>,
      api.get(`${repository(project)}/drafts`, { branch: name }) as Promise<{
        drafts: { path: string }[];
      }>,
    ]);
    const changed = drafts
      .map((draft) => draft.path)
      .filter((path) => ["table", "event"].includes(kindOfPath(path) ?? ""));
    const drafted = await Promise.all(
      changed.map(async (path) => {
        const shown = await readShown(api, project, name, path);
        return shown ? (readFile(path, shown.text).elements as IndexElement[]) : [];
      }),
    );
    return [
      ...index.elements.filter((element) => !changed.includes(element.path)),
      ...drafted.flat(),
    ];
  }

  /** Saves what a creation wrote, all or none, formatted: an added file from the head, a changed one from what was read. */
  async function save(
    project: string,
    name: string,
    files: readonly WrittenFile[],
    read: ReadonlyMap<string, Shown>,
  ) {
    const head = await headOf(api, project, name);
    const written = await Promise.all(
      files.map(async (file) => ({
        ...file,
        text: await formatted(api, project, name, file.path, file.text),
      })),
    );
    await api.send("PUT", `${repository(project)}/drafts/batch`, {
      branch: name,
      drafts: written.map((file) => {
        const was = read.get(file.path);
        return file.added || !was
          ? { path: file.path, content: file.text, base: head, baseSha: null }
          : {
              path: file.path,
              content: file.text,
              base: was.base,
              baseSha: was.baseSha,
              previous: was.previous,
            };
      }),
    });
    return {
      saved: written.map((file) => ({ path: file.path, added: file.added })),
      problems: written.flatMap((file) =>
        problemsOf(file.path, file.text).map((problem) => ({ path: file.path, ...problem })),
      ),
      // What the change of a table does to the rows there is said now, not at the merge (#1481).
      ...migrationNote(
        await tableChangesOf(
          api,
          project,
          name,
          written.map((file) => ({ path: file.path, next: file.text })),
        ),
      ),
    };
  }

  const refused = (creation: { refused: string } | { files: WrittenFile[] }) => {
    if ("refused" in creation) throw new ApiError(creation.refused);
    return creation.files;
  };

  define(
    "create_table",
    'Creates a table: a file in packages/db/src/tables, listed in the schema; the migration is written when you commit. `id` (the key) and `created_at` are added for you. Column types: string, int, decimal, number, boolean, uuid, date, datetime, enum (give `values`), relation (give `references`, the name of another table). Example: {projectId, branch, name: "shipments", columns: [{name: "status", type: "enum", values: ["pending", "sent"], default: "pending"}, {name: "order_id", type: "relation", references: "orders"}, {name: "carrier", type: "string", optional: true}]}.',
    {
      projectId,
      branch,
      name: z
        .string()
        .min(1)
        .max(63)
        .describe("The name in the database, snake_case, e.g. shipments"),
      columns: z
        .array(
          z.object({
            name: z.string().min(1).max(63),
            type: z.enum(NEW_COLUMN_TYPES),
            optional: z.boolean().optional(),
            default: z
              .union([z.boolean(), z.string(), z.number()])
              .optional()
              .describe("`now` for a date or datetime"),
            values: z.array(z.string()).optional(),
            references: z
              .string()
              .optional()
              .describe("For a relation: the name of the table pointed at"),
            array: z.boolean().optional(),
            unique: z.boolean().optional().describe("No two rows hold the same value"),
          }),
        )
        .max(100),
      indexes: z
        .array(
          z.object({
            kind: z.enum(["unique", "index"]),
            columns: z.array(z.string()).min(1).max(32),
            name: z.string().max(63).optional(),
          }),
        )
        .max(20)
        .optional()
        .describe("Uniqueness or indexes over columns of the table"),
    },
    async ({
      projectId: project,
      branch: name,
      name: table,
      columns,
      indexes = [],
    }: {
      projectId: string;
      branch: string;
      name: string;
      indexes?: { kind: "unique" | "index"; columns: string[]; name?: string }[];
      columns: (Omit<NewColumn, "references" | "default"> & {
        references?: string;
        default?: boolean | string | number;
        unique?: boolean;
      })[];
    }) => {
      const known = await elements(project, name);
      const spec: NewTable = {
        name: table,
        columns: columns.map(({ references, default: given, ...asked }) => {
          const rest = { ...asked };
          delete rest.unique;
          // The generator takes a number as it is typed, in a text.
          const column: NewColumn = {
            ...rest,
            ...(given === undefined
              ? {}
              : { default: typeof given === "number" ? String(given) : given }),
          };
          if (references === undefined) return column;
          return { ...column, references: referenced(known, references) };
        }),
      };
      const refusal = checkNewTable(spec);
      if (refusal) throw new ApiError(refusal);
      const schema = await readShown(api, project, name, SCHEMA_PATH);
      if (!schema)
        throw new ApiError(
          `${SCHEMA_PATH} is missing: the project has no schema file to list the table in`,
        );
      const files = refused(createTable(spec, { path: SCHEMA_PATH, text: schema.text }));
      // The constraints are added to the file as the table editor of the console adds them.
      const written = files.find((file) => file.path.endsWith(".table.ts"))!;
      const edits = [
        ...columns.flatMap((column) =>
          column.unique
            ? [{ kind: "column-unique" as const, table: 0, column: column.name, unique: true }]
            : [],
        ),
        ...indexes.map((index) => ({ kind: "index-add" as const, table: 0, index })),
      ];
      for (const edit of edits) {
        const result = editWorkflow(written.path, written.text, edit);
        if ("refused" in result) throw new ApiError(result.refused);
        written.text = applyChanges(written.text, result.changes);
      }
      return save(project, name, files, new Map([[SCHEMA_PATH, schema]]));
    },
  );

  define(
    "create_event",
    'Creates an event (a fact with a name and a payload) in the `events/` folder next to `folder`, and lists it in the nearest module. Field types: string, int, number, boolean, uuid, date, datetime, enum (give `values`), object. Example: {projectId, branch, folder: "apps/api/src/orders", name: "order.shipped", fields: [{name: "orderId", type: "uuid"}]}.',
    {
      projectId,
      branch,
      folder,
      name: z
        .string()
        .min(1)
        .max(100)
        .describe("Words separated by dots, lowercase: order.shipped"),
      description: z.string().max(500).optional(),
      fields: z
        .array(
          z.object({
            name: z.string().min(1).max(100),
            type: z.enum(Object.keys(NEW_FIELD_TYPES) as [NewFieldType, ...NewFieldType[]]),
            values: z.array(z.string()).optional(),
          }),
        )
        .max(50),
    },
    async ({
      projectId: project,
      branch: name,
      folder: at,
      name: eventName,
      description,
      fields,
    }: {
      projectId: string;
      branch: string;
      folder: string;
      name: string;
      description?: string;
      fields: NewEvent["fields"];
    }) => {
      const event: NewEvent = {
        folder: at,
        name: eventName,
        ...(description ? { description } : {}),
        fields,
      };
      const refusal = checkNewEvent(event);
      if (refusal) throw new ApiError(refusal);
      const taken = (await elements(project, name)).find(
        (element) => element.kind === "event" && element.name === eventName,
      );
      if (taken) throw new ApiError(`An event named ${eventName} exists already, in ${taken.path}`);
      const module = await nearestModule(project, name, at);
      const files = refused(createEvent(event, { path: module.path, text: module.shown.text }));
      return save(project, name, files, new Map([[module.path, module.shown]]));
    },
  );

  define(
    "create_module",
    'Makes a folder of an application a NestJS module, listed in the imports of the nearest module above it: the elements then created in the folder go in it. Example: {projectId, branch, folder: "apps/api/src/billing"}.',
    { projectId, branch, folder },
    async ({
      projectId: project,
      branch: name,
      folder: at,
    }: {
      projectId: string;
      branch: string;
      folder: string;
    }) => {
      const refusal = checkNewModule(at);
      if (refusal) throw new ApiError(refusal);
      const above = await nearestModule(project, name, parent(at));
      const listed = { path: above.path, text: above.shown.text };
      const read = new Map<string, Shown>([[above.path, above.shown]]);
      const controllers = [];
      for (const path of controllerFilesOf(listed)) {
        const shown = await readShown(api, project, name, path);
        if (!shown) continue;
        read.set(path, shown);
        controllers.push({ path, text: shown.text });
      }
      const files = refused(createModule(at, listed, controllers));
      return save(project, name, files, read);
    },
  );

  define(
    "create_function",
    'Creates a function (reusable steps) in the `functions/` folder next to `folder`, and lists it in the nearest module. Example: {projectId, branch, folder: "apps/api/src/orders", slug: "send-reminders"}.',
    {
      projectId,
      branch,
      folder,
      slug: z.string().min(1).max(100).describe("Lowercase words with dashes: send-reminders"),
    },
    async ({
      projectId: project,
      branch: name,
      folder: at,
      slug,
    }: {
      projectId: string;
      branch: string;
      folder: string;
      slug: string;
    }) => {
      const fn = { folder: at, slug };
      const refusal = checkNewFunction(fn);
      if (refusal) throw new ApiError(refusal);
      const module = await nearestModule(project, name, at);
      const files = refused(createFunction(fn, { path: module.path, text: module.shown.text }));
      return save(project, name, files, new Map([[module.path, module.shown]]));
    },
  );

  const createOne = async ({
    projectId: project,
    branch: name,
    folder: at,
    name: label,
    slug,
    trigger,
  }: {
    projectId: string;
    branch: string;
    folder: string;
    name: string;
    slug?: string;
    trigger: z.output<typeof triggerSchema>;
  }) => {
    const root = sourceOf(at);
    if (root === undefined)
      throw new ApiError(
        `${at} is not in an application: choose a folder under apps/<application>/src`,
      );
    let newTrigger: NewWorkflow["trigger"];
    if (trigger.type === "http") {
      newTrigger = {
        type: "http",
        method: trigger.method,
        path: trigger.path,
        status: trigger.status,
        access: trigger.access,
      };
    } else if (trigger.type === "cron") {
      newTrigger = trigger;
    } else {
      const app = root.slice(0, -"/src".length);
      const events = (await elements(project, name)).filter(
        (element) =>
          element.kind === "event" &&
          element.path.startsWith(`${app}/`) &&
          element.name !== undefined &&
          element.declaredAs !== undefined,
      );
      const found = events.find((element) => element.name === trigger.event);
      if (!found) {
        throw new ApiError(
          `No event named ${trigger.event} in ${app}: events are ${events.map((event) => event.name).join(", ") || "none yet"}; create it with create_event`,
        );
      }
      newTrigger = {
        type: "event",
        event: { name: found.name!, variable: found.declaredAs!, path: found.path },
      };
    }
    const workflow: NewWorkflow = {
      folder: at,
      slug: slug ?? slugOf(label),
      name: label,
      trigger: newTrigger,
    };
    const refusal = checkNewWorkflow(workflow);
    if (refusal) throw new ApiError(refusal);
    if (trigger.type === "cron" && !comes(trigger.schedule, trigger.timezone)) {
      throw new ApiError(
        `The schedule ${trigger.schedule} never starts: check the range of each field (minute, hour, day of the month, month, day of the week)`,
      );
    }
    const module = await nearestModule(project, name, at);
    const registry =
      trigger.type === "cron"
        ? await readShown(api, project, name, ENGINE_REGISTRY_PATH)
        : undefined;
    const place =
      workflow.trigger.type === "http"
        ? controllerOf({ path: module.path, text: module.shown.text })
        : undefined;
    if (place && "refused" in place) throw new ApiError(place.refused);
    const controller = place ? await readShown(api, project, name, place.path) : undefined;
    const decorator = place
      ? await readShown(api, project, name, decoratorPathOf(workflow.folder))
      : undefined;
    const guard = await readShown(api, project, name, guardPathOf(workflow.folder));
    const users = await readShown(api, project, name, userGuardPathOf(workflow.folder));
    const files = refused(
      createWorkflow(
        workflow,
        { path: module.path, text: module.shown.text },
        place && { ...place, text: controller?.text },
        {
          documented: decorator !== undefined && servesOperations(decorator.text),
          keyed: guard !== undefined && servesKey(guard.text),
          users: users !== undefined,
          scheduled: registry !== undefined && servesSchedules(registry.text),
        },
      ),
    );
    const read = new Map<string, Shown>([[module.path, module.shown]]);
    if (place && controller) read.set(place.path, controller);
    return save(project, name, files, read);
  };

  define(
    "create_workflow",
    'Creates a workflow in `folder`: its file, its class in the providers of the nearest module and, for an HTTP trigger, its route in the controller of that module. The trigger is a request (`http`: method, path, `access` `key`|`user`|`public`, optional status), an event of the same application (`event`: its name, from read_index), or the clock (`cron`: a `schedule` of five fields and a `timezone`; it takes no input). Example: {projectId, branch, folder: "apps/api/src/orders", name: "Ship order", trigger: {type: "http", method: "POST", path: "/orders/:id/ship", access: "key"}}. Then fill its steps with write_file, following the conventions of the guide.',
    {
      projectId,
      branch,
      folder,
      name: z.string().min(1).max(200).describe("What the console shows, e.g. Ship order"),
      slug: z
        .string()
        .max(100)
        .optional()
        .describe("Lowercase words with dashes; made from the name when left out"),
      trigger: triggerSchema,
    },
    createOne,
  );

  define(
    "create_workflows",
    'Creates several workflows of one folder or more, each as create_workflow does, in order; stops at the first refused and says which were made. Example: {projectId, branch, workflows: [{folder: "apps/api/src/orders", name: "List orders", trigger: {type: "http", method: "GET", path: "/orders", access: "key"}}]}.',
    {
      projectId,
      branch,
      workflows: z
        .array(
          z.object({
            folder,
            name: z.string().min(1).max(200),
            slug: z.string().max(100).optional(),
            trigger: triggerSchema,
          }),
        )
        .min(1)
        .max(30),
    },
    async ({
      projectId: project,
      branch: name,
      workflows,
    }: {
      projectId: string;
      branch: string;
      workflows: {
        folder: string;
        name: string;
        slug?: string;
        trigger: z.output<typeof triggerSchema>;
      }[];
    }) => {
      const made = [];
      for (const workflow of workflows) {
        try {
          made.push({
            name: workflow.name,
            ...(await createOne({ ...workflow, projectId: project, branch: name })),
          });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          const done = made.map((item) => item.name).join(", ") || "none";
          throw new ApiError(`${workflow.name}: ${error.message}. Already made: ${done}`);
        }
      }
      return { created: made };
    },
  );

  define(
    "edit_table",
    'Changes a table that exists, as the table editor of the console does: add a column, make it unique or optional, add a uniqueness or an index over columns. All the changes or none. The migration is written when you commit; a column made required or unique fails on rows that do not allow it. Example: {projectId, branch, table: "pets", changes: [{kind: "add-column", column: {name: "weight", type: "decimal", optional: true}}, {kind: "add-index", index: {kind: "unique", columns: ["owner_id", "name"]}}]}.',
    {
      projectId,
      branch,
      table: z.string().min(1).max(63).describe("The name of the table in the database"),
      changes: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("add-column"),
              column: z.object({
                name: z.string().min(1).max(63),
                type: z.enum(NEW_COLUMN_TYPES),
                optional: z.boolean().optional(),
                default: z.union([z.boolean(), z.string(), z.number()]).optional(),
                values: z.array(z.string()).optional(),
                references: z.string().optional(),
                array: z.boolean().optional(),
              }),
            }),
            z.object({
              kind: z.literal("set-unique"),
              column: z.string(),
              unique: z.boolean(),
            }),
            z.object({
              kind: z.literal("set-optional"),
              column: z.string(),
              optional: z.boolean(),
            }),
            z.object({
              kind: z.literal("add-index"),
              index: z.object({
                kind: z.enum(["unique", "index"]),
                columns: z.array(z.string()).min(1).max(32),
                name: z.string().max(63).optional(),
              }),
            }),
          ]),
        )
        .min(1)
        .max(50),
    },
    async ({
      projectId: project,
      branch: name,
      table,
      changes,
    }: {
      projectId: string;
      branch: string;
      table: string;
      changes: TableChange[];
    }) => {
      const known = await elements(project, name);
      const found = known.find((element) => element.kind === "table" && element.name === table);
      if (!found) throw new ApiError(`No table named ${table}`);
      const shown = await readShown(api, project, name, found.path);
      if (!shown) throw new ApiError(`${found.path} is not a text file the tool can read`);
      let text = shown.text;
      for (const change of changes) {
        // Read again: each change moves what follows it in the file.
        const tables = readFile(found.path, text).elements.filter(
          (element) => element.kind === "table",
        ) as (IndexElement & { columns: { name: string; at?: { from: number } }[] })[];
        const place = tables.findIndex((element) => element.name === table);
        const edit = tableEdit(change, place, tables[place]!.columns, known);
        const result = editWorkflow(found.path, text, edit);
        if ("refused" in result) throw new ApiError(result.refused);
        text = applyChanges(text, result.changes);
      }
      const file = { path: found.path, text, added: false };
      return save(project, name, [file], new Map([[found.path, shown]]));
    },
  );
  define(
    "edit_route",
    'Changes the routes of a controller, as the organigram of a route does in the console: add a route (`new-route`: one that does one thing to a table with `does` list|read|insert|update|delete, the five with `crud`, or an empty one), document it for Swagger (`document` a summary and a description, `document-input` a query or a path parameter, `document-response` a status), add a block to its method (`add-block` first or last: a `list`, `read`, `insert`, `update` or `delete` of a table, written as a developer would), or remove it. `table` is the name the code gives it (`ordersTable`). The method of a route that does one thing is derived from it (list and read GET, insert POST, update PATCH, delete DELETE: give the same), and `read`, `update` and `delete` add `/:id` to the path. `access: "user"` needs the application to have a sign-in (the guard `#src/apps/user.guard`) and its `roles` to exist in `packages/db/src/roles.ts`: the console adds them, this tool refuses a route whose guard or roles are missing. A block can be added here but not changed: to change one, remove the route or write the file. A simple route answers with its own code: use a workflow instead for several steps, a pause, a retry or the history of runs. All the changes or none. Example: {projectId, branch, path: "apps/api/src/orders/orders.controller.ts", changes: [{kind: "new-route", method: "GET", path: "orders", table: "ordersTable", does: "list", summary: "List the orders"}, {kind: "document-response", route: "GET /orders", status: 404, description: "No order"}]}.',
    {
      projectId,
      branch,
      path: z
        .string()
        .min(1)
        .max(500)
        .describe("The controller file: apps/api/src/orders/orders.controller.ts"),
      changes: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("new-route"),
              method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
              path: z.string().min(1).max(200),
              table: z.string().max(100).optional(),
              does: z.enum(["list", "read", "insert", "update", "delete"]).optional(),
              crud: z.boolean().optional(),
              summary: z.string().max(200).optional(),
              access: z
                .enum(["public", "key", "user"])
                .optional()
                .describe(
                  "Who may call it: public, key (the key of the API) or user (a signed-in user, of `roles` if given). Left out: the key of the API guards the route, reads included. With crud, it guards the five routes. Public on a table with secret columns is refused.",
                ),
              roles: z
                .array(z.string().max(60))
                .max(20)
                .optional()
                .describe(
                  "Only with access user: the roles that may call it, any signed-in user without them.",
                ),
              status: z
                .number()
                .int()
                .min(200)
                .max(299)
                .optional()
                .describe(
                  "The status of the answer when it is not Nest's (201 for POST, else 200).",
                ),
            }),
            z.object({
              kind: z.literal("document"),
              route: z.string().describe("The route as the index names it: GET /orders/:id"),
              summary: z.string().max(200).optional(),
              description: z.string().max(2000).optional(),
            }),
            z.object({
              kind: z.literal("document-input"),
              route: z.string(),
              name: z.string().max(100),
              in: z.enum(["query", "path"]),
              description: z.string().max(500).optional(),
              remove: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("document-response"),
              route: z.string(),
              status: z.number().int().min(100).max(599),
              description: z.string().max(500).optional(),
              remove: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("add-block"),
              route: z.string(),
              place: z.enum(["first", "last"]),
              block: z.object({
                does: z.enum(["list", "read", "insert", "update", "delete"]),
                table: z.string().max(100),
                orderBy: z.string().max(100).optional(),
              }),
            }),
            z.object({ kind: z.literal("remove-route"), route: z.string() }),
          ]),
        )
        .min(1)
        .max(50),
    },
    async ({
      projectId: project,
      branch: name,
      path,
      changes,
    }: {
      projectId: string;
      branch: string;
      path: string;
      changes: RouteChange[];
    }) => {
      if (!path.endsWith(".controller.ts")) {
        throw new ApiError(`${path} is not a controller file (*.controller.ts)`);
      }
      const shown = await readShown(api, project, name, path);
      if (!shown) {
        throw new ApiError(`${path} is not a controller file (*.controller.ts) the tool can read`);
      }
      const asked = changes.flatMap((change) =>
        change.kind === "new-route" && change.access === "user" ? [change] : [],
      );
      if (asked.length > 0) {
        // The console brings the guard and the roles with the route; here they must be there.
        const folder = path.slice(0, path.lastIndexOf("/"));
        if (!(await readShown(api, project, name, userGuardPathOf(folder)))) {
          throw new ApiError(
            `access "user" needs the sign-in of this application, whose guard ${userGuardPathOf(folder)} is missing: add a sign-in extension, or create the route in the console, which adds it`,
          );
        }
        const known = rolesOf((await readShown(api, project, name, ROLES_PATH))?.text ?? "") ?? [];
        const unknown = asked
          .flatMap((change) => change.roles ?? [])
          .filter((role) => !known.some((one) => sameRole(one, role)));
        if (unknown.length > 0) {
          throw new ApiError(
            `The roles ${unknown.join(", ")} are not in ${ROLES_PATH}: add them there first, a route that names a role nobody has cannot be called`,
          );
        }
      }
      // What a route on a table needs to be safe: its key and its secret columns, as the editor has them.
      const tables = changes.some((change) => "table" in change || "block" in change)
        ? (await elements(project, name)).filter((element) => element.kind === "table")
        : [];
      const columnsOf = (table: string) => {
        const found = tables.find((each) => each.declaredAs === table);
        if (!found) throw new ApiError(`No table named ${table} in this branch`);
        return (found.columns ?? []).map((column) => ({
          name: column.name,
          ...(column.primaryKey ? { primaryKey: true } : {}),
          ...(column.private ? { secret: true } : {}),
        }));
      };
      let text = shown.text;
      for (const raw of changes) {
        const change: RouteChange =
          raw.kind === "new-route" && raw.table !== undefined
            ? { ...raw, columns: columnsOf(raw.table) }
            : raw.kind === "add-block" && raw.block.table !== undefined
              ? { ...raw, block: { ...raw.block, columns: columnsOf(raw.block.table) } }
              : raw;
        const result = editWorkflow(path, text, routeEdit(change));
        if ("refused" in result) throw new ApiError(result.refused);
        text = applyChanges(text, result.changes);
      }
      return save(project, name, [{ path, text, added: false }], new Map([[path, shown]]));
    },
  );
}

type RouteChange =
  | {
      kind: "new-route";
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      table?: string;
      does?: "list" | "read" | "insert" | "update" | "delete";
      crud?: boolean;
      summary?: string;
      access?: "public" | "key" | "user";
      roles?: string[];
      status?: number;
      columns?: { name: string; primaryKey?: boolean; secret?: boolean }[];
    }
  | { kind: "document"; route: string; summary?: string; description?: string }
  | {
      kind: "document-input";
      route: string;
      name: string;
      in: "query" | "path";
      description?: string;
      remove?: boolean;
    }
  | {
      kind: "document-response";
      route: string;
      status: number;
      description?: string;
      remove?: boolean;
    }
  | {
      kind: "add-block";
      route: string;
      place: "first" | "last";
      block: {
        does: "list" | "read" | "insert" | "update" | "delete";
        table: string;
        orderBy?: string;
        columns?: { name: string; primaryKey?: boolean; secret?: boolean }[];
      };
    }
  | { kind: "remove-route"; route: string };

/** The edit of the editor that a change of `edit_route` is. */
function routeEdit(change: RouteChange): ControllerEdit {
  switch (change.kind) {
    case "new-route": {
      // What would be taken for a protection, or for an answer, and is neither: said, not ignored.
      if (change.roles !== undefined && change.access !== "user") {
        throw new ApiError(
          `roles only apply with access "user": this route would not be protected by ${change.roles.join(", ")}`,
        );
      }
      const reads = change.does === "list" || change.does === "read";
      if (
        change.status !== undefined &&
        (reads || change.crud === true || change.method === "GET")
      ) {
        throw new ApiError(
          "status is the answer of a write: not for a read (GET, list, read) nor for the five routes of crud",
        );
      }
      const { kind: _kind, ...rest } = change;
      return { kind: "route-new", ...rest };
    }
    case "document":
      return {
        kind: "route-doc",
        route: change.route,
        summary: change.summary,
        description: change.description,
      };
    case "document-input":
      return {
        kind: "route-doc-item",
        route: change.route,
        input: { name: change.name, in: change.in },
        ...(change.description === undefined ? {} : { description: change.description }),
        ...(change.remove ? { remove: true as const } : {}),
      };
    case "document-response":
      return {
        kind: "route-doc-item",
        route: change.route,
        response: change.status,
        ...(change.description === undefined ? {} : { description: change.description }),
        ...(change.remove ? { remove: true as const } : {}),
      };
    case "add-block":
      return {
        kind: "route-block-add",
        route: change.route,
        place: change.place,
        block: change.block,
      };
    case "remove-route":
      return { kind: "route-remove", route: change.route };
  }
}
