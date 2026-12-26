import { STATUS_CODES } from "node:http";

import type { RouteResult } from "./define-route";

/** The code of an error whose author gives none, by status: what a client tests, whatever the message. */
const CODES: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  410: "gone",
  413: "too_large",
  422: "invalid",
  429: "too_many_requests",
  503: "unavailable",
};

/**
 * The body of every error the runtime writes: that of Nest (`statusCode`, `error`, `message`), so
 * that a client reads one form on the routes of the project and on those of its extensions, and
 * the `code` that stays when the message changes. `more` adds fields (the `issues` of an input).
 */
export function errorBody(
  status: number,
  message: string,
  code: string,
  more: Record<string, unknown> = {},
) {
  return { statusCode: status, error: STATUS_CODES[status] ?? "Error", message, code, ...more };
}

/** An answer a route throws: the runtime turns it into its status, its message and its code. */
export class RouteError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string> | undefined;

  constructor(status: number, message: string, code: string, headers?: Record<string, string>) {
    super(message);
    this.name = "RouteError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }

  get result(): RouteResult {
    const { status, message, code, headers } = this;
    return { status, body: errorBody(status, message, code), ...(headers ? { headers } : {}) };
  }
}

/**
 * The error to throw from a route: `throw error(404, "No such order")`. The answer holds the
 * message, in English, and a code that stays when the message changes: that of the status, or
 * the one given (`{ code: "email_taken" }`).
 */
export function error(
  status: number,
  message: string,
  options: { code?: string; headers?: Record<string, string> } = {},
): RouteError {
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new RangeError(`${status} is not the status of an error: 400 to 599`);
  }
  return new RouteError(
    status,
    message,
    options.code ?? CODES[status] ?? `error_${status}`,
    options.headers,
  );
}
