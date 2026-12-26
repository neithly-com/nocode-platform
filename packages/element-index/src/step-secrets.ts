import type { Writer } from "./edit-writer";

// The secret columns of a table (`privateColumn(…)`, a password hash) a step of a workflow must not
// read: what a step gives is kept in the journal of the runs and returned by the route that ends the
// workflow, as what a route gives back is (route-table.ts). The writer knows only the file it
// edits, so the columns come from the elements the caller knows (`Writer.elements`).

/** The columns of the table `local` the index marks secret; none when it does not know the table. */
export function secretColumnsOf(writer: Writer, local: string): readonly string[] {
  const table = writer.elements.find(
    (element) => element.kind === "table" && element.declaredAs === local,
  );
  return table?.columns?.flatMap((column) => (column.private ? [column.name] : [])) ?? [];
}

/** The columns of the table a read may keep: all but the secret ones; undefined when none is secret. */
export function readableColumnsOf(writer: Writer, local: string): readonly string[] | undefined {
  const secret = secretColumnsOf(writer, local);
  if (secret.length === 0) return undefined;
  const table = writer.elements.find(
    (element) => element.kind === "table" && element.declaredAs === local,
  );
  return (table?.columns ?? [])
    .map((column) => column.name)
    .filter((name) => !secret.includes(name));
}
