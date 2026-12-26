import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import type { Db } from "@repo/db";
import { wfRuns } from "@repo/workflow/tables";
import { sql } from "drizzle-orm";
import {
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  snakeCase,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_DB, ADMIN_WRITE_DB, dataWritesOpen } from "#src/admin/admin.module";
import { createData, tablesOf } from "#src/admin/data/data";
import { DATA } from "#src/admin/data/data.controller";
import { createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { apiEnv } from "#src/env";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";

// Tables of these tests only, made and dropped here: those of a project are read the same way,
// from what `@repo/db` exports.
const parents = snakeCase.table("admin_probe_parents", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  name: text().notNull(),
});
const items = snakeCase.table("admin_probe_items", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  label: text().notNull(),
  count: integer(),
  tags: jsonb(),
  parentId: uuid().references(() => parents.id),
  seenAt: timestamp({ withTimezone: true }),
});
const pairs = snakeCase.table(
  "admin_probe_pairs",
  { x: integer().notNull(), y: integer().notNull() },
  (table) => [primaryKey({ columns: [table.x, table.y] })],
);
// Revision 15: a key whose rows go with the row they point at.
const tags = snakeCase.table("admin_probe_tags", {
  id: integer().primaryKey(),
  itemId: uuid()
    .notNull()
    .references(() => items.id, { onDelete: "cascade" }),
});
const mood = pgEnum("admin_probe_mood", ["calm", "busy"]);
const lines = snakeCase.table("admin_probe_lines", {
  line: text(),
  // An enum as the generator writes one of a definition, and one of Postgres.
  kind: text({ enum: ["short", "long"] }),
  mood: mood(),
});

const PARENT = "01900000-0000-7000-8000-000000000001";
const OTHER_PARENT = "01900000-0000-7000-8000-000000000002";

/** The tables of the tests, and one of the engine, which the admin API leaves out. */
const SCHEMA = { parents, items, pairs, lines, tags, wfRuns, notATable: { name: "items" } };

/** The app, with the tables of the tests in place of those of the project. */
function startWithTables(env: Record<string, string> = {}) {
  return startApp({
    env: { ADMIN_API_KEY: ADMIN_TEST_KEY, ...env },
    override: (builder) =>
      builder.overrideProvider(DATA).useFactory({
        factory: (read: Db, write: Db | null) => createData(tablesOf(SCHEMA), { read, write }),
        inject: [ADMIN_DB, ADMIN_WRITE_DB],
      }),
  });
}

describe("the data of the admin API", () => {
  let app: INestApplication;
  /** The first item, the one a test may change. */
  let first: string;

  const get = (path: string) => asAdmin(app, "get", path);
  const rowsOf = (table: string, query: Record<string, string> = {}) =>
    get(`/admin/v1/tables/${table}/rows?${new URLSearchParams(query).toString()}`);

  beforeAll(async () => {
    app = await startWithTables();
    const db = app.get<Db>(DB);
    await db.execute(sql`
      drop table if exists admin_probe_tags, admin_probe_items, admin_probe_parents,
        admin_probe_pairs, admin_probe_lines
    `);
    await db.execute(sql`drop type if exists admin_probe_mood`);
    await db.execute(sql`create type admin_probe_mood as enum ('calm', 'busy')`);
    await db.execute(sql`
      create table admin_probe_parents (id uuid primary key default uuidv7(), name text not null)
    `);
    await db.execute(sql`
      create table admin_probe_items (
        id uuid primary key default uuidv7(),
        label text not null,
        count integer,
        tags jsonb,
        parent_id uuid references admin_probe_parents (id),
        seen_at timestamptz
      )
    `);
    await db.execute(sql`
      create table admin_probe_tags (
        id integer primary key,
        item_id uuid not null references admin_probe_items (id) on delete cascade
      )
    `);
    await db.execute(
      sql`create table admin_probe_pairs (x integer not null, y integer not null, primary key (x, y))`,
    );
    await db.execute(
      sql`create table admin_probe_lines (line text, kind text, mood admin_probe_mood)`,
    );
    await db.execute(sql`
      insert into admin_probe_parents (id, name) values
        (${PARENT}::uuid, 'Chaises'), (${OTHER_PARENT}::uuid, 'Tables')
    `);
    // Labels sorted as their counts are not, and one count missing.
    await db.execute(sql`
      insert into admin_probe_items (label, count, tags, parent_id, seen_at) values
        ('b-50%_off', 3, '{"sale": true}', ${PARENT}::uuid, '2026-11-15 09:42:17+00'),
        ('a-plain', 1, null, ${OTHER_PARENT}::uuid, null),
        ('c-plain', null, '["x"]', null, '2026-11-14 08:00:00+00')
    `);
    await db.execute(sql`insert into admin_probe_pairs (x, y) values (1, 2), (1, 3), (2, 1)`);
    await db.execute(sql`insert into admin_probe_lines (line) values ('one'), ('two')`);
    const { rows } = await db.execute<{ id: string }>(
      sql`select id from admin_probe_items where label = 'a-plain'`,
    );
    first = rows[0]!.id;
  });

  afterAll(async () => {
    await app
      .get<Db>(DB)
      .execute(
        sql`drop table if exists admin_probe_tags, admin_probe_items, admin_probe_parents, admin_probe_pairs, admin_probe_lines`,
      );
    await app.get<Db>(DB).execute(sql`drop type if exists admin_probe_mood`);
    await app.close();
  });

  it("needs the key, as the rest of the admin API", async () => {
    await request(app.getHttpServer()).get("/admin/v1/tables").expect(401);
    await request(app.getHttpServer()).get("/admin/v1/tables/admin_probe_items/rows").expect(401);
    await asAdmin(app, "post", "/admin/v1/tables/admin_probe_items/rows", "")
      .send({ values: {} })
      .expect(401);
  });

  it("describes the tables of the code, by name, and none of the engine", async () => {
    const { body } = await get("/admin/v1/tables").expect(200);

    expect(body.writes).toBe(true);
    expect(body.tables.map((table: { name: string }) => table.name)).toEqual([
      "admin_probe_items",
      "admin_probe_lines",
      "admin_probe_pairs",
      "admin_probe_parents",
      "admin_probe_tags",
    ]);
    expect(body.tables[0]).toEqual({
      name: "admin_probe_items",
      columns: [
        { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
        { name: "label", type: "text", notNull: true, hasDefault: false, primaryKey: false },
        { name: "count", type: "integer", notNull: false, hasDefault: false, primaryKey: false },
        { name: "tags", type: "jsonb", notNull: false, hasDefault: false, primaryKey: false },
        { name: "parent_id", type: "uuid", notNull: false, hasDefault: false, primaryKey: false },
        {
          name: "seen_at",
          type: "timestamp with time zone",
          notNull: false,
          hasDefault: false,
          primaryKey: false,
        },
      ],
      primaryKey: ["id"],
      foreignKeys: [
        // Revision 15: what deleting the row it points at does; nothing said, `no action`.
        {
          columns: ["parent_id"],
          table: "admin_probe_parents",
          foreignColumns: ["id"],
          onDelete: "no action",
        },
      ],
    });
    expect(body.tables[4].foreignKeys).toEqual([
      {
        columns: ["item_id"],
        table: "admin_probe_items",
        foreignColumns: ["id"],
        onDelete: "cascade",
      },
    ]);
    // A key of two columns, and none.
    expect(body.tables[2].primaryKey).toEqual(["x", "y"]);
    expect(body.tables[1].primaryKey).toEqual([]);
  });

  it("gives the values a column takes where its code lists them (revision 7)", async () => {
    const { body } = await get("/admin/v1/tables").expect(200);

    // Only there: a column with no list has no `values`.
    expect(body.tables[1].columns).toEqual([
      { name: "line", type: "text", notNull: false, hasDefault: false, primaryKey: false },
      {
        name: "kind",
        type: "text",
        notNull: false,
        hasDefault: false,
        primaryKey: false,
        values: ["short", "long"],
      },
      {
        name: "mood",
        type: "admin_probe_mood",
        notNull: false,
        hasDefault: false,
        primaryKey: false,
        values: ["calm", "busy"],
      },
    ]);
  });

  it("reads a page of rows, sorted by a column then by the key, with how many there are", async () => {
    const { body } = await rowsOf("admin_probe_items", { sort: "label", limit: "2" }).expect(200);

    expect(body.total).toBe(3);
    expect(body.rows.map((row: { label: string }) => row.label)).toEqual(["a-plain", "b-50%_off"]);
    // Every column, as plain JSON: a date as Postgres writes it, a JSON value as itself.
    expect(body.rows[1]).toEqual({
      id: expect.any(String),
      label: "b-50%_off",
      count: 3,
      tags: { sale: true },
      parent_id: PARENT,
      seen_at: expect.stringMatching(/^2026-11-15[ T]09:42:17/),
    });

    const next = await rowsOf("admin_probe_items", { sort: "label", limit: "2", offset: "2" });
    expect(next.body.rows.map((row: { label: string }) => row.label)).toEqual(["c-plain"]);
    const reversed = await rowsOf("admin_probe_items", { sort: "count", order: "desc" });
    // Postgres puts the empty first in a descending order.
    expect(reversed.body.rows.map((row: { count: number | null }) => row.count)).toEqual([
      null,
      3,
      1,
    ]);
    // A key of two columns orders the pages without a sort.
    const pairPage = await rowsOf("admin_probe_pairs").expect(200);
    expect(pairPage.body.rows).toEqual([
      { x: 1, y: 2 },
      { x: 1, y: 3 },
      { x: 2, y: 1 },
    ]);
  });

  it("keeps the rows every filter keeps, a value read in the type of its column", async () => {
    const filtered = async (filter: unknown[]) => {
      const { body } = await rowsOf("admin_probe_items", {
        sort: "label",
        filter: JSON.stringify(filter),
      }).expect(200);
      return { labels: body.rows.map((row: { label: string }) => row.label), total: body.total };
    };

    expect(await filtered([{ column: "count", op: "gte", value: "2" }])).toEqual({
      labels: ["b-50%_off"],
      total: 1,
    });
    expect(await filtered([{ column: "parent_id", op: "eq", value: PARENT }])).toEqual({
      labels: ["b-50%_off"],
      total: 1,
    });
    // A part of the text of any column; `%` and `_` as themselves.
    expect((await filtered([{ column: "label", op: "contains", value: "50%_" }])).labels).toEqual([
      "b-50%_off",
    ]);
    expect((await filtered([{ column: "label", op: "contains", value: "PLAIN" }])).labels).toEqual([
      "a-plain",
      "c-plain",
    ]);
    expect(
      (await filtered([{ column: "seen_at", op: "contains", value: "11-14" }])).labels,
    ).toEqual(["c-plain"]);
    expect(
      (
        await filtered([
          { column: "count", op: "null" },
          { column: "tags", op: "notNull" },
        ])
      ).labels,
    ).toEqual(["c-plain"]);
    expect(
      (await filtered([{ column: "seen_at", op: "lt", value: "2026-11-15T00:00:00Z" }])).labels,
    ).toEqual(["c-plain"]);
  });

  it("keeps the rows whose column is one of a list of values (revision 15)", async () => {
    const { body } = await rowsOf("admin_probe_items", {
      sort: "label",
      filter: JSON.stringify([
        { column: "parent_id", op: "in", value: [PARENT, OTHER_PARENT, randomUUID()] },
      ]),
    }).expect(200);
    expect(body.rows.map((row: { label: string }) => row.label)).toEqual(["a-plain", "b-50%_off"]);
    expect(body.total).toBe(2);

    // A list of 1 to 100 values, each read in the type of the column.
    for (const value of [[], "not a list", Array.from({ length: 101 }, () => PARENT)]) {
      const refused = await rowsOf("admin_probe_items", {
        filter: JSON.stringify([{ column: "parent_id", op: "in", value }]),
      }).expect(400);
      expect(refused.body.message).toBe(
        "The filter in on parent_id needs a list of 1 to 100 values",
      );
    }
    const wrong = await rowsOf("admin_probe_items", {
      filter: JSON.stringify([{ column: "parent_id", op: "in", value: [PARENT, "nope"] }]),
    }).expect(400);
    expect(wrong.body.message).toMatch(/invalid input syntax for type uuid/);
  });

  it("keeps the rows that meet all or any of the filters of a group, groups in groups (revision 24)", async () => {
    const labels = async (filter: unknown) =>
      (
        await rowsOf("admin_probe_items", { sort: "label", filter: JSON.stringify(filter) }).expect(
          200,
        )
      ).body.rows.map((row: { label: string }) => row.label);

    // Any one of: a label, or a count of exactly 1 made of two filters that must both hold.
    expect(
      await labels([
        {
          any: [
            { column: "label", op: "eq", value: "c-plain" },
            {
              all: [
                { column: "count", op: "gte", value: 1 },
                { column: "count", op: "lte", value: 1 },
              ],
            },
          ],
        },
      ]),
    ).toEqual(["a-plain", "c-plain"]);
    // The list of a request is all of its items, groups or not.
    expect(
      await labels([
        { column: "count", op: "notNull" },
        {
          any: [
            { column: "label", op: "contains", value: "b-" },
            { column: "count", op: "eq", value: 1 },
          ],
        },
      ]),
    ).toEqual(["a-plain", "b-50%_off"]);

    // At most 5 levels, and a group has a filter.
    let deep: unknown = { column: "label", op: "notNull" };
    for (let level = 0; level < 6; level++) deep = { all: [deep] };
    const tooDeep = await rowsOf("admin_probe_items", { filter: JSON.stringify([deep]) }).expect(
      400,
    );
    expect(tooDeep.body.message).toBe("Filters grouped over 5 levels deep");
    await rowsOf("admin_probe_items", { filter: JSON.stringify([{ any: [] }]) }).expect(400);
  });

  it("keeps the rows whose value another row holds too, without a value coming out (revision 29)", async () => {
    const db = app.get<Db>(DB);
    // A table with no key, so that the probe adds and removes its own rows.
    await db.execute(
      sql`insert into admin_probe_lines (line, kind) values ('two', 'x'), ('Two', 'x'), ('three', 'y'), (null, 'y'), (null, 'y')`,
    );
    const lines = async (value?: unknown, column = "line") =>
      (
        await rowsOf("admin_probe_lines", {
          filter: JSON.stringify([{ column, op: "duplicate", ...(value ? { value } : {}) }]),
        }).expect(200)
      ).body;
    try {
      // 'two' twice, as the index compares; the empty values are shared with none.
      expect((await lines()).total).toBe(2);
      expect((await lines({ ignoreCase: true })).total).toBe(3);
      // Over two columns: 'two' with 'x' and 'Two' with 'x' differ, but not without case.
      expect((await lines({ with: ["kind"] })).total).toBe(0);
      expect((await lines({ with: ["kind"], ignoreCase: true })).total).toBe(2);
      // Another column of the same table, alone.
      expect((await lines(undefined, "kind")).total).toBe(5);
      for (const value of ["text", ["kind"], { with: "kind" }, { ignoreCase: "yes" }]) {
        await rowsOf("admin_probe_lines", {
          filter: JSON.stringify([{ column: "line", op: "duplicate", value }]),
        }).expect(400);
      }
      await rowsOf("admin_probe_lines", {
        filter: JSON.stringify([{ column: "line", op: "duplicate", value: { with: ["nope"] } }]),
      }).expect(400);
    } finally {
      await db.execute(
        sql`delete from admin_probe_lines where line in ('Two', 'three') or line is null or (line = 'two' and kind = 'x')`,
      );
    }
  });

  it("refuses a table or a column the code does not declare, and a value Postgres refuses", async () => {
    await rowsOf("wf.runs").expect(404);
    await rowsOf("runs").expect(404);
    await rowsOf("admin_probe_missing").expect(404);
    await rowsOf("admin_probe_items", { sort: "nope" }).expect(400);
    await rowsOf("admin_probe_items", {
      filter: JSON.stringify([{ column: "nope", op: "eq", value: 1 }]),
    }).expect(400);
    await rowsOf("admin_probe_items", { filter: "not json" }).expect(400);
    await rowsOf("admin_probe_items", {
      filter: JSON.stringify([{ column: "count", op: "eq" }]),
    }).expect(400);
    await rowsOf("admin_probe_items", { limit: "101" }).expect(400);
    // In the words of Postgres.
    const { body } = await rowsOf("admin_probe_items", {
      filter: JSON.stringify([{ column: "parent_id", op: "eq", value: "not-a-uuid" }]),
    }).expect(400);
    expect(body.message).toMatch(/invalid input syntax for type uuid/);
  });

  it("adds a row, the columns not given taking their default, and gives it back", async () => {
    const { body } = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_items/rows")
      .send({ values: { label: "d-new", count: "7", tags: [1, 2], parent_id: OTHER_PARENT } })
      .expect(201);

    expect(body.row).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      label: "d-new",
      count: 7,
      tags: [1, 2],
      parent_id: OTHER_PARENT,
      seen_at: null,
    });
    await asAdmin(app, "post", "/admin/v1/tables/admin_probe_lines/rows")
      .send({ values: {} })
      .expect(201);
  });

  it("refuses a row that breaks a constraint, in the words of Postgres", async () => {
    const missing = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_items/rows")
      .send({ values: { count: 1 } })
      .expect(400);
    expect(missing.body.message).toMatch(/null value in column "label"/);
    const foreign = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_items/rows")
      .send({ values: { label: "orphan", parent_id: randomUUID() } })
      .expect(400);
    expect(foreign.body.message).toMatch(/foreign key constraint/);
    const twice = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_pairs/rows")
      .send({ values: { x: 1, y: 2 } })
      .expect(400);
    expect(twice.body.message).toMatch(/duplicate key/);
    await asAdmin(app, "post", "/admin/v1/tables/admin_probe_items/rows")
      .send({ values: { label: "x", unknown: 1 } })
      .expect(400);
  });

  it("adds rows by the hundred, all of them, and gives them back in order (revision 15)", async () => {
    const { body } = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_parents/rows/batch")
      .send({
        rows: [{ name: "Bancs" }, { name: "Lampes", id: "01900000-0000-7000-8000-000000000003" }],
      })
      .expect(201);

    expect(body.rows).toEqual([
      { id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "Bancs" },
      { id: "01900000-0000-7000-8000-000000000003", name: "Lampes" },
    ]);
  });

  it("adds no row when one is refused, and says which, numbered from 1 (revision 15)", async () => {
    const count = async () =>
      (await rowsOf("admin_probe_parents").expect(200)).body.total as number;
    const before = await count();
    const batch = (rows: unknown[]) =>
      asAdmin(app, "post", "/admin/v1/tables/admin_probe_parents/rows/batch").send({ rows });

    // Refused by Postgres, after the first was written: it is undone.
    const missing = await batch([{ name: "Vases" }, { id: randomUUID() }]).expect(400);
    expect(missing.body.message).toMatch(/^Row 2: null value in column "name"/);
    // A column the code does not declare, before Postgres is asked.
    const unknown = await batch([{ name: "a" }, { name: "b" }, { nope: 1 }]).expect(400);
    expect(unknown.body.message).toBe("Row 3: No column nope in the table admin_probe_parents");
    await batch([]).expect(400);
    await batch(Array.from({ length: 101 }, (_, index) => ({ name: `p${index}` }))).expect(400);

    expect(await count()).toBe(before);
  });

  it("changes the columns given of the row a key names, and says when there is none", async () => {
    const { body } = await asAdmin(app, "patch", "/admin/v1/tables/admin_probe_items/rows")
      .send({ key: { id: first }, values: { count: 11, seen_at: "2026-12-01 10:00:00+00" } })
      .expect(200);

    expect(body.row).toMatchObject({ id: first, label: "a-plain", count: 11 });
    expect(body.row.seen_at).toMatch(/^2026-12-01[ T]10:00:00/);
    await asAdmin(app, "patch", "/admin/v1/tables/admin_probe_items/rows")
      .send({ key: { id: randomUUID() }, values: { count: 1 } })
      .expect(404);
    // The whole key, and something to change.
    await asAdmin(app, "patch", "/admin/v1/tables/admin_probe_pairs/rows")
      .send({ key: { x: 1 }, values: { y: 9 } })
      .expect(400);
    await asAdmin(app, "patch", "/admin/v1/tables/admin_probe_items/rows")
      .send({ key: { id: first }, values: {} })
      .expect(400);
    // A table without a key is read only.
    await asAdmin(app, "patch", "/admin/v1/tables/admin_probe_lines/rows")
      .send({ key: { line: "one" }, values: { line: "uno" } })
      .expect(400);
  });

  it("deletes the rows the keys name, in one statement, and says how many there were", async () => {
    const { body } = await asAdmin(app, "delete", "/admin/v1/tables/admin_probe_pairs/rows")
      .send({
        keys: [
          { x: 1, y: 3 },
          { x: 2, y: 1 },
          { x: 5, y: 5 },
        ],
      })
      .expect(200);

    expect(body).toEqual({ deleted: 2 });
    const { body: left } = await rowsOf("admin_probe_pairs");
    expect(left.rows).toEqual([{ x: 1, y: 2 }]);
    // A row another one points at stays, in the words of Postgres.
    const held = await asAdmin(app, "delete", "/admin/v1/tables/admin_probe_parents/rows")
      .send({ keys: [{ id: PARENT }] })
      .expect(400);
    expect(held.body.message).toMatch(/foreign key constraint/);
    await asAdmin(app, "delete", "/admin/v1/tables/admin_probe_pairs/rows")
      .send({ keys: [] })
      .expect(400);
  });

  it("lets every write of the data through from another site in development, to the key: 401, never 403", async () => {
    // From the OpenAPI document: a write added to the controller and not to DATA_WRITES fails.
    const { paths } = createOpenApiDocument(app);
    const writes = Object.entries(paths)
      .filter(([path]) => path.startsWith("/admin/v1/tables"))
      .flatMap(([path, operations]) =>
        (["post", "put", "patch", "delete"] as const)
          .filter((method) => operations[method] !== undefined)
          .map((method) => ({ method, path: path.replaceAll(/\{[^}]+\}/g, "admin_probe_lines") })),
      );

    expect(writes).toHaveLength(4);
    for (const { method, path } of writes) {
      await request(app.getHttpServer())
        [method](path)
        .set("Origin", "https://outil.example.fr")
        .set("Sec-Fetch-Site", "cross-site")
        .expect(401);
    }
  });
});

describe("who writes the data", () => {
  it("opens the writes in development, and in production only when ADMIN_DATA_WRITES says so", () => {
    expect(dataWritesOpen({ NODE_ENV: "development", ADMIN_DATA_WRITES: undefined })).toBe(true);
    expect(dataWritesOpen({ NODE_ENV: "test", ADMIN_DATA_WRITES: undefined })).toBe(true);
    expect(dataWritesOpen({ NODE_ENV: "production", ADMIN_DATA_WRITES: undefined })).toBe(false);
    expect(dataWritesOpen({ NODE_ENV: "production", ADMIN_DATA_WRITES: "on" })).toBe(true);
    expect(dataWritesOpen({ NODE_ENV: "development", ADMIN_DATA_WRITES: "off" })).toBe(false);
  });

  // An app hosted without the Dockerfile, whose NODE_ENV was forgotten.
  it.each([undefined, ""])("closes them while NODE_ENV is %j, unless asked for", (NODE_ENV) => {
    const env = { ...process.env, NODE_ENV, ADMIN_DATA_WRITES: undefined };
    expect(dataWritesOpen(apiEnv(env))).toBe(false);
    expect(dataWritesOpen(apiEnv({ ...env, ADMIN_DATA_WRITES: "on" }))).toBe(true);
    expect(dataWritesOpen(apiEnv({ ...env, NODE_ENV: "development" }))).toBe(true);
  });

  it("reads but refuses to write where the writes are closed: 403", async () => {
    const app = await startWithTables({ NODE_ENV: "production" });
    try {
      const { body } = await asAdmin(app, "get", "/admin/v1/tables").expect(200);
      expect(body.writes).toBe(false);
      const refused = await asAdmin(app, "post", "/admin/v1/tables/admin_probe_lines/rows")
        .send({ values: { line: "three" } })
        .expect(403);
      expect(refused.body.message).toMatch(/ADMIN_DATA_WRITES/);
      await asAdmin(app, "delete", "/admin/v1/tables/admin_probe_pairs/rows")
        .send({ keys: [{ x: 1, y: 2 }] })
        .expect(403);
      await asAdmin(app, "post", "/admin/v1/tables/admin_probe_lines/rows/batch")
        .send({ rows: [{ line: "three" }] })
        .expect(403);
    } finally {
      await app.close();
    }
  });
});
