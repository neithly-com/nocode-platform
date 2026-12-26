import type { z } from "zod";

import { both, type Label } from "../extension/label";
import { type Described, type SchemaOf, schemaOf } from "../extension/shape";

/** An event as its extension says it: the name shown, and what it carries. */
export type ExtensionEvent<S extends z.ZodType = z.ZodType> = {
  kind: "event";
  name: Label;
  schema: S;
};

/**
 * An event the extension sends (`*.event.ts`, ADR 0097):
 * `event("Payment received", { orderId: z.string(), amount: z.number() })`. The workflows of the
 * project may start on it. Its file names it for good (`payment-received`): the text shown may
 * change. A release may add an optional field to it and nothing else, since a run that goes on
 * reads the content again; anything more is a new event, in a new file.
 */
export function event<const D extends Described>(
  name: string,
  content: D,
): ExtensionEvent<SchemaOf<D>> {
  return { kind: "event", name: both(name), schema: schemaOf(content) };
}
