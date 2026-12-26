import { repositoriesTable } from "@repo/db";
import { type CommitConvention, REPOSITORY_HOSTS, type RepositoryHost } from "@repo/schemas";

export type Row = typeof repositoriesTable.$inferSelect;

/** What a row keeps, read back; a pattern lost meanwhile reads as no convention. */
export const conventionOf = (row: Row): CommitConvention =>
  row.commitConvention === "conventional"
    ? { kind: "conventional" }
    : row.commitConvention === "pattern" && row.commitPattern !== null
      ? { kind: "pattern", pattern: row.commitPattern }
      : { kind: "none" };

/** The host a row keeps, read back; one this version does not know reads as not recognized. */
export const hostOf = (row: Row) =>
  (REPOSITORY_HOSTS as readonly string[]).includes(row.host ?? "")
    ? { kind: row.host as RepositoryHost, chosen: row.hostChosen }
    : null;
