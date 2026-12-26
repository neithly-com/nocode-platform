import type { LoggerService } from "@nestjs/common";

/** What an error says, for a log or an answer: its message, never its stack. */
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * A `.catch` for a step whose failure is no reason to fail what asked for it, but may hide a
 * fault: it leaves a line in the log, with the cause, where `() => undefined` left nothing.
 */
export function logged(logger: Pick<LoggerService, "warn">, what: string) {
  return (error: unknown) => {
    logger.warn(`${what}: ${messageOf(error)}`);
  };
}

/** A file or folder that is not there: an expected case for a read, where any other error is not. */
export const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
