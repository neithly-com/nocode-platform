// Copied into the API of the project once the extension that works on its tables is added to it.
import { clientsTable, createDb, dbEnv, teamsTable } from "@repo/db";
import { groups } from "@repo/nocode--teams/src/groups.type";
import { members } from "@repo/nocode--teams/src/members.table";
import { people } from "@repo/nocode--teams/src/people";
import { eq } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

const db = createDb(dbEnv().DATABASE_URL);
afterAll(async () => db.$client.end());

/** Undoes what a test wrote: the others share the database. */
class Rollback extends Error {}
const undone = async (run: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => unknown) =>
  expect(
    db.transaction(async (tx) => {
      await run(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);

const LEA = { prenom: "Léa", nom: "Morel", courriel: "Lea@Example.fr" };

it("reads the people and the groups in the tables of the project, by the names it asked", () =>
  undone(async (tx) => {
    const [client] = await tx.insert(clientsTable).values(LEA).returning();
    const [team] = await tx.insert(teamsTable).values({ libelle: "Nord" }).returning();
    expect(await people.find(tx, { email: "lea@example.fr" })).toMatchObject({
      id: String(client!.id),
      name: "Léa Morel",
      email: "Lea@Example.fr",
    });
    expect(people.has("blocked")).toBe(false);
    expect(await groups.find(tx, { id: team!.id })).toMatchObject({ label: "Nord" });
  }));

it("forgets what it holds about a person whose row is deleted", () =>
  undone(async (tx) => {
    const [client] = await tx.insert(clientsTable).values(LEA).returning();
    const [team] = await tx.insert(teamsTable).values({ libelle: "Nord" }).returning();
    await tx.insert(members).values({ person: String(client!.id), group: team!.id, role: "Guide" });
    await tx.delete(clientsTable).where(eq(clientsTable.id, client!.id));
    expect(await tx.select().from(members)).toEqual([]);
  }));

it("cannot hold anything about somebody who is not in the table", async () => {
  await expect(
    db.transaction(async (tx) => {
      const [team] = await tx.insert(teamsTable).values({ libelle: "Nord" }).returning();
      await tx.insert(members).values({ person: "987654", group: team!.id, role: "Guide" });
    }),
  ).rejects.toMatchObject({ cause: { code: "23503" } });
});
