import type pg from "pg";
import { describe, expect, it } from "vitest";

import type { Migration } from "#src/migrations/migration-replay";
import { tryMigrations } from "#src/migrations/migration-trial";
import { addressOf, inTrialDatabase } from "#src/migrations/trial-database";

// The trial of the migrations Dev has not applied, on rows that are there (ADR 0087): test-plan
// docs/test-plan/migrations.md, « Fix the migration ». Run in the Postgres of docker/compose.yaml.

const migration = (name: string, ...statements: string[]): Migration => ({
  path: `packages/db/migrations/${name}/migration.sql`,
  sql: statements.join("\n--> statement-breakpoint\n"),
});

/** A database with a few tables and rows, as Dev's is once its earlier migrations ran. */
const withRows = <T>(work: (client: pg.Client) => Promise<T>) =>
  inTrialDatabase(async (client) => {
    await client.query(`
      CREATE TABLE clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
      INSERT INTO clients (name) SELECT 'c' || n FROM generate_series(1, 5) n;
      CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_ref uuid);
      INSERT INTO orders (client_ref) SELECT id FROM clients, generate_series(1, 2);
      CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), price text);
      INSERT INTO products (price) VALUES ('1'), ('2'), ('abc'), ('x'), ('5');
      CREATE TYPE status AS ENUM ('open', 'closed');
      CREATE TABLE tickets (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      INSERT INTO tickets DEFAULT VALUES;`);
    return work(client);
  });

/** The tables and columns left after the trial: nothing of it may stay. */
const shape = async (client: pg.Client) =>
  (
    await client.query<{ line: string }>(
      "SELECT table_name || '.' || column_name AS line FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1",
    )
  ).rows.map((row) => row.line);

describe("the trial of the migrations Dev has not applied", { timeout: 60_000 }, () => {
  it("says there is nothing to try when no migration is waiting", async () => {
    await withRows(async (client) => {
      expect(await tryMigrations(client, [])).toEqual({ state: "none" });
    });
  });

  it("passes a migration the rows accept", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261201_ok",
          'ALTER TABLE "clients" ADD COLUMN "note" text;',
          'ALTER TABLE "clients" ADD COLUMN "tag" text DEFAULT \'x\' NOT NULL;',
        ),
      ]);
      expect(trial).toEqual({ state: "passed" });
    });
  });

  it("finds every blocking column at once, and leaves the database as it was", async () => {
    await withRows(async (client) => {
      const before = await shape(client);
      const file = "packages/db/migrations/20261202_block/migration.sql";
      const trial = await tryMigrations(client, [
        migration(
          "20261202_block",
          'ALTER TABLE "clients" ADD COLUMN "phone" text NOT NULL;',
          'ALTER TABLE "clients" ADD COLUMN "birth" date NOT NULL;',
          'ALTER TABLE "orders" ADD COLUMN "client_id" uuid;',
          'UPDATE "orders" SET "client_id" = gen_random_uuid() WHERE "id" IN (SELECT "id" FROM "orders" LIMIT 3);',
          'ALTER TABLE "orders" ADD CONSTRAINT "orders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id");',
          'ALTER TABLE "products" ALTER COLUMN "price" SET DATA TYPE integer USING "price"::integer;',
          'ALTER TABLE "tickets" ADD COLUMN "state" "status" NOT NULL;',
        ),
      ]);
      expect(trial).toEqual({
        state: "blocked",
        blockers: [
          {
            kind: "required",
            migration: file,
            table: "clients",
            column: "phone",
            type: "text",
            tableRows: 5,
            rows: 5,
          },
          {
            kind: "required",
            migration: file,
            table: "clients",
            column: "birth",
            type: "date",
            tableRows: 5,
            rows: 5,
          },
          {
            kind: "reference",
            migration: file,
            table: "orders",
            column: "client_id",
            type: "uuid",
            tableRows: 10,
            rows: 3,
          },
          {
            kind: "type",
            migration: file,
            table: "products",
            column: "price",
            type: "integer",
            tableRows: 5,
            rows: 2,
          },
          {
            kind: "required",
            migration: file,
            table: "tickets",
            column: "state",
            type: "status",
            choices: ["open", "closed"],
            tableRows: 1,
            rows: 1,
          },
        ],
      });
      expect(await shape(client)).toEqual(before);
    });
  });

  it("counts the rows a unique column, a group of columns and a lower() index refuse, never their values", async () => {
    await withRows(async (client) => {
      await client.query(`
        CREATE TABLE members (id serial PRIMARY KEY, email text, city text, code text);
        INSERT INTO members (email, city, code) VALUES
          ('ann@x.org', 'Paris', 'a'), ('Ann@x.org', 'Paris', 'b'), ('bob@x.org', 'Lyon', 'c'),
          ('bob@x.org', 'Lyon', 'd'), ('bob@x.org', 'Nice', 'e'), (NULL, 'Nice', NULL), (NULL, 'Nice', NULL)`);
      const file = "packages/db/migrations/20261207_unique/migration.sql";
      const trial = await tryMigrations(client, [
        migration(
          "20261207_unique",
          'ALTER TABLE "members" ADD CONSTRAINT "members_email_unique" UNIQUE("email");',
          'ALTER TABLE "members" ADD CONSTRAINT "members_city_code_unique" UNIQUE("city","code");',
          'CREATE UNIQUE INDEX "members_email_lower_unique" ON "members" USING btree (lower("email"));',
          'ALTER TABLE "members" ADD CONSTRAINT "members_code_unique" UNIQUE("code");',
        ),
      ]);
      expect(trial).toEqual({
        state: "blocked",
        blockers: [
          // bob three times; the two empty emails are shared with none.
          {
            kind: "duplicate",
            migration: file,
            table: "members",
            column: "email",
            columns: ["email"],
            tableRows: 7,
            rows: 3,
          },
          // The pair (Lyon, c) and (Lyon, d) differ: no row shares both; empties are shared with none.
          {
            kind: "duplicate",
            migration: file,
            table: "members",
            column: "email",
            columns: ["email"],
            ignoreCase: true,
            tableRows: 7,
            rows: 5,
          },
        ],
      });
      expect(JSON.stringify(trial)).not.toContain("bob@x.org");
    });
  });

  it("lists no duplicate where a unique column has none", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261208_unique_ok",
          'ALTER TABLE "clients" ADD CONSTRAINT "clients_name_unique" UNIQUE("name");',
          'CREATE UNIQUE INDEX "clients_name_lower_unique" ON "clients" USING btree (lower("name"));',
        ),
      ]);
      expect(trial).toEqual({ state: "passed" });
    });
  });

  it("says a required column that a later statement makes a foreign key", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261205_required_key",
          'ALTER TABLE "orders" ADD COLUMN "owner_id" uuid NOT NULL;',
          'ALTER TABLE "orders" ADD CONSTRAINT "orders_owner_id_clients_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."clients"("id");',
        ),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [{ kind: "required", column: "owner_id", references: true, rows: 10 }],
      });
    });
  });

  it("counts the rows of a column made required that are empty, not all of them", async () => {
    await withRows(async (client) => {
      await client.query("UPDATE clients SET name = NULL WHERE name IN ('c1', 'c2')");
      const trial = await tryMigrations(client, [
        migration("20261203_required", 'ALTER TABLE "clients" ALTER COLUMN "name" SET NOT NULL;'),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [{ kind: "required", column: "name", tableRows: 5, rows: 2 }],
      });
    });
  });

  it("counts every value of a type that cannot be cast, though a value could be read", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261204_cast",
          'ALTER TABLE "products" ALTER COLUMN "price" SET DATA TYPE integer;',
        ),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [{ kind: "type", column: "price", rows: 5 }],
      });
    });
  });

  it("counts two type changes of one trial, each with its own cast", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261204_two_casts",
          'ALTER TABLE "products" ADD COLUMN "code" text DEFAULT \'zz\';',
          'ALTER TABLE "products" ALTER COLUMN "price" SET DATA TYPE integer USING "price"::integer;',
          'ALTER TABLE "products" ALTER COLUMN "code" SET DATA TYPE integer USING "code"::integer;',
        ),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [
          { kind: "type", column: "price", rows: 2 },
          { kind: "type", column: "code", rows: 5 },
        ],
      });
    });
  });

  it("does not report what an earlier refusal made fail after it", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration(
          "20261205_follow",
          'ALTER TABLE "clients" ADD COLUMN "phone" text NOT NULL;',
          'CREATE INDEX "clients_phone_index" ON "clients" ("phone");',
        ),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [{ kind: "required", column: "phone" }],
      });
      if (trial.state === "blocked") expect(trial.blockers).toHaveLength(1);
    });
  });

  it("reports a refusal no fix settles as another, with what Postgres said", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration("20261206_other", 'ALTER TABLE "nowhere" ADD COLUMN "x" text;'),
      ]);
      expect(trial).toMatchObject({
        state: "blocked",
        blockers: [{ kind: "other", table: null, message: expect.stringContaining("nowhere") }],
      });
    });
  });

  it("tries the migrations in the order of their names", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration("20261208_second", 'ALTER TABLE "clients" ALTER COLUMN "note" SET NOT NULL;'),
        migration("20261207_first", 'ALTER TABLE "clients" ADD COLUMN "note" text DEFAULT \'-\';'),
      ]);
      expect(trial).toEqual({ state: "passed" });
    });
  });

  it("does not try a migration written by hand, and runs nothing of it", async () => {
    await withRows(async (client) => {
      const custom: Migration = {
        path: "packages/db/migrations/20261209_custom/migration.sql",
        sql: "-- Custom SQL migration file, put your code below! --\nDELETE FROM clients;",
      };
      expect(await tryMigrations(client, [custom])).toEqual({
        state: "untried",
        reason: "hand_written",
        migration: custom.path,
      });
      const { rows } = await client.query("SELECT 1 FROM clients");
      expect(rows).toHaveLength(5);
    });
  });

  it("does not try a statement a transaction cannot hold", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        migration("20261210_index", 'CREATE INDEX CONCURRENTLY "i" ON "clients" ("name");'),
      ]);
      expect(trial).toMatchObject({ state: "untried", reason: "outside_transaction" });
    });
  });

  it("does not try a migration it could not read", async () => {
    await withRows(async (client) => {
      const trial = await tryMigrations(client, [
        { path: "packages/db/migrations/20261211_big/migration.sql", sql: null },
      ]);
      expect(trial).toMatchObject({ state: "untried", reason: "hand_written" });
    });
  });

  it("gives up on a table that stays locked, and leaves the lock alone", async () => {
    await withRows(async (client) => {
      const holder = new (client.constructor as typeof pg.Client)(addressOf(client));
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("LOCK TABLE clients IN ACCESS EXCLUSIVE MODE");
        const trial = await tryMigrations(client, [
          migration("20261212_locked", 'ALTER TABLE "clients" ADD COLUMN "z" text;'),
        ]);
        expect(trial).toMatchObject({ state: "untried", reason: "busy" });
      } finally {
        await holder.query("ROLLBACK");
        await holder.end();
      }
    });
  });
});
