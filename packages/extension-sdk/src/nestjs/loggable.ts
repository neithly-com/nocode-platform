/** What the log keeps of an error of Postgres: names of the schema, never a value. */
const NAMES = ["code", "severity", "schema", "table", "column", "constraint", "routine"] as const;

/**
 * The error as the log keeps it, without the values of a query (an email, a hash, a whole row).
 * That of Drizzle carries them in its message: what Postgres said, under it, is logged in its
 * place. That of Postgres carries them in its `detail`, and, for a data exception (class 22),
 * quoted in its message. Its chain of causes is logged too, so it is read through, once each.
 */
export function loggable(error: unknown, seen = new Set<Error>()): unknown {
  if (!(error instanceof Error)) return error;
  if (seen.has(error)) return undefined;
  seen.add(error);
  const { cause, params, code, severity } = error as Error & Record<string, unknown>;
  if (params !== undefined && cause instanceof Error) return loggable(cause, seen);
  const fromPostgres = typeof code === "string" && typeof severity === "string";
  const under = loggable(cause, seen);
  if (!fromPostgres && under === cause) return error;
  const message =
    fromPostgres && code.startsWith("22")
      ? error.message.replace(/"[\s\S]*"/, '"[redacted]"')
      : error.message;
  const copy = new Error(message, under === undefined ? {} : { cause: under });
  copy.name = error.name;
  const frames = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
  copy.stack = [`${error.name}: ${message}`, ...frames].join("\n");
  for (const name of NAMES) {
    const value = (error as Error & Record<string, unknown>)[name];
    if (typeof value === "string") {
      Object.assign(copy, { [name]: value });
    }
  }
  return copy;
}
