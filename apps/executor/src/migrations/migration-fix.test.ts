import type pg from "pg";
import { describe, expect, it } from "vitest";

import { FixRefused, fixStatements, literal } from "#src/migrations/migration-fix";
import type { Migration } from "#src/migrations/migration-replay";
import { type Blocker, tryMigrations } from "#src/migrations/migration-trial";
import { inTrialDatabase } from "#src/migrations/trial-database";

// The fixes written into the SQL of a migration (ADR 0087), and the trial that accepts it after.

const FILE = "packages/db/migrations/20261201_change/migration.sql";
const BREAK = "\n--> statement-breakpoint\n";

const sql = [
  'ALTER TABLE "clients" ADD COLUMN "phone" text NOT NULL;',
  'ALTER TABLE "orders" ALTER COLUMN "note" SET NOT NULL;',
  'ALTER TABLE "orders" ADD CONSTRAINT "orders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id");',
].join(BREAK);

const blocker = (kind: "required" | "reference", table: string, column: string, type: string) =>
  ({ kind, migration: FILE, table, column, type, tableRows: 3, rows: 3 }) as Extract<
    Blocker,
    { type: string }
  >;

const withRows = <T>(work: (client: pg.Client) => Promise<T>) =>
  inTrialDatabase(async (client) => {
    await client.query(`
      CREATE TABLE clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      INSERT INTO clients DEFAULT VALUES;
      INSERT INTO clients DEFAULT VALUES;
      CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), note text, client_id uuid);
      INSERT INTO orders (client_id) VALUES (gen_random_uuid()), ((SELECT id FROM clients LIMIT 1));`);
    return work(client);
  });

describe("the value of a column, typed for its type", () => {
  it.each([
    ["text", "it's", "'it''s'"],
    ["integer", "-12", "-12"],
    ["numeric(10,2)", "3.50", "3.50"],
    ["boolean", "true", "true"],
    ["date", "2000-01-01", "'2000-01-01'"],
    ["timestamp with time zone", "2000-01-01 00:00", "'2000-01-01 00:00'"],
    ["uuid", "ignored", "gen_random_uuid()"],
    ["jsonb", "{}", "'{}'"],
  ])("writes a %s", (type, value, expected) => {
    expect(literal(type, value)).toBe(expected);
  });

  it("takes a value of the list only", () => {
    expect(literal("status", "open", ["open", "closed"])).toBe("'open'");
    expect(() => literal("status", "later", ["open", "closed"])).toThrow(FixRefused);
  });

  it.each([
    ["integer", "abc"],
    ["integer", "1; DROP TABLE clients"],
    ["date", "2000-02-31"],
    ["boolean", "maybe"],
    ["jsonb", "{"],
    ["text", "a\0b"],
    ["bytea", "x"],
  ])("refuses %s %j, which no row could take", (type, value) => {
    expect(() => literal(type, value)).toThrow(FixRefused);
  });
});

describe("the fixes written in a migration", { timeout: 60_000 }, () => {
  it("gives the rows that are there a value for a column added, which keeps no default", async () => {
    const patched = fixStatements(sql, blocker("required", "clients", "phone", "text"), {
      table: "clients",
      column: "phone",
      action: "value",
      value: "unknown",
    });
    expect(patched).toContain("ADD COLUMN \"phone\" text NOT NULL DEFAULT 'unknown'");
    expect(patched).toContain('ALTER COLUMN "phone" DROP DEFAULT');
    await withRows(async (client) => {
      const migration: Migration = {
        path: FILE,
        sql: patched.split(BREAK).slice(0, 3).join(BREAK),
      };
      // The second statement still fails on `note`: only the first blocker was fixed.
      expect(await tryMigrations(client, [migration])).toMatchObject({
        state: "blocked",
        blockers: [{ column: "note" }],
      });
      await client.query(patched.split(BREAK)[0]!);
      await client.query(patched.split(BREAK)[1]!);
      const { rows } = await client.query(
        "SELECT phone, column_default FROM clients c, information_schema.columns i WHERE i.table_name = 'clients' AND i.column_name = 'phone'",
      );
      expect(rows.map((row) => row.phone)).toEqual(["unknown", "unknown"]);
      expect(rows[0].column_default).toBeNull();
    });
  });

  it("fills the empty values of a column made required before it is", async () => {
    const patched = fixStatements(sql, blocker("required", "orders", "note", "text"), {
      table: "orders",
      column: "note",
      action: "value",
      value: "none",
    });
    await withRows(async (client) => {
      const fixed = patched.replace(/^.*"phone".*$/m, "SELECT 1;");
      const [, update, setNotNull] = fixed.split(BREAK);
      await client.query(update!);
      await client.query(setNotNull!);
      const { rows } = await client.query("SELECT note FROM orders");
      expect(rows.map((row) => row.note)).toEqual(["none", "none"]);
    });
  });

  it("empties the rows of a foreign key that name nothing, and no other", async () => {
    const patched = fixStatements(sql, blocker("reference", "orders", "client_id", "uuid"), {
      table: "orders",
      column: "client_id",
      action: "optional",
    });
    await withRows(async (client) => {
      const parts = patched.split(BREAK);
      expect(parts).toHaveLength(4);
      await client.query(parts[2]!);
      await client.query(parts[3]!);
      const { rows } = await client.query(
        "SELECT client_id IS NULL AS empty FROM orders ORDER BY 1",
      );
      expect(rows.map((row) => row.empty)).toEqual([false, true]);
    });
  });

  it("changes no SQL for what the table file settles", () => {
    expect(
      fixStatements(sql, blocker("required", "clients", "phone", "text"), {
        table: "clients",
        column: "phone",
        action: "optional",
      }),
    ).toBe(sql);
  });

  it("says when the migration written again has nothing for the column", () => {
    expect(() =>
      fixStatements(sql, blocker("required", "clients", "age", "integer"), {
        table: "clients",
        column: "age",
        action: "value",
        value: "1",
      }),
    ).toThrow(FixRefused);
  });
});
