import type { z } from "zod";

import type { ExtensionContext } from "../extension/context";
import type { Label } from "../extension/label";

export type NodeDefinition<I extends z.ZodType, O extends z.ZodType> = {
  name: Label;
  description?: Label;
  category: string;
  icon?: string;
  input: I;
  /** How the form of its step names the fields of its input: by their own names without it. */
  fields?: { [Field in keyof z.input<NoInfer<I>>]?: { label: Label } };
  output?: O;
  run: (input: z.output<I>, context: ExtensionContext) => Promise<z.input<O>> | z.input<O>;
};

/** A node as the application lists it, whatever its input and output: its schema checks the input. */
export type ExtensionNode = Omit<NodeDefinition<z.ZodType, z.ZodType>, "run" | "category"> & {
  category?: string;
  kind: "node";
  run: (input: never, context: ExtensionContext) => unknown;
};

export function defineNode<I extends z.ZodType, O extends z.ZodType = z.ZodUnknown>(
  definition: NodeDefinition<I, O>,
) {
  return { kind: "node" as const, ...definition };
}
