import type { AnyPgColumn } from "drizzle-orm/pg-core";

/** What an identifier of a table is: the type of a column that points at it, and which texts are one. */
export type IdentifierKind = { sqlType: string; accepts: (id: string) => boolean };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A whole number that fits in `bits` bits: PostgreSQL refuses the query of a larger one. */
const integerOf = (bits: number) => (id: string) =>
  /^-?\d{1,19}$/.test(id) && BigInt.asIntN(bits, BigInt(id)) === BigInt(id);

const KINDS: Readonly<Record<string, IdentifierKind>> = {
  uuid: { sqlType: "uuid", accepts: (id) => UUID.test(id) },
  smallint: { sqlType: "smallint", accepts: integerOf(16) },
  integer: { sqlType: "integer", accepts: integerOf(32) },
  bigint: { sqlType: "bigint", accepts: integerOf(64) },
  // A serial fills itself; what points at it is a plain number.
  smallserial: { sqlType: "smallint", accepts: integerOf(16) },
  serial: { sqlType: "integer", accepts: integerOf(32) },
  bigserial: { sqlType: "bigint", accepts: integerOf(64) },
};

/** The kind of the identifier `id`: one the extensions cannot point at is refused with its type. */
export function identifierKind(id: AnyPgColumn): IdentifierKind {
  const sqlType = id.getSQLType();
  const kind = KINDS[sqlType];
  if (kind) return kind;
  // PostgreSQL stores no NUL in a text, and fails on a query that holds one.
  if (/^(?:text|varchar|char)\b/.test(sqlType)) {
    return { sqlType, accepts: (text) => !text.includes("\0") };
  }
  throw new Error(`An identifier of type ${sqlType} is not one an extension can point at`);
}
