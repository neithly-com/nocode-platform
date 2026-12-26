import { z } from "zod";

import type { ExtensionContext } from "../extension/context";
import { both, type Label } from "../extension/label";
import { givenBy, type HandlerContext } from "../extension/register";
import { type Described, type SchemaOf, schemaOf } from "../extension/shape";
import type { ExtensionNode } from "./define-node";

/** A field of a node, with the name its form shows. */
export type Field<S extends z.ZodType> = { name: string; schema: S };

/** A field of the input of a node: `field("Password", z.string().min(10))`. */
export const field = <S extends z.ZodType>(name: string, schema: S): Field<S> => ({ name, schema });

type Fields = Record<string, Field<z.ZodType>>;
type InputOf<F extends Fields> = z.ZodObject<{ [Name in keyof F]: F[Name]["schema"] }>;
type OutputOf<O> = O extends Described ? SchemaOf<O> : z.ZodUnknown;

export type NodeOptions<F extends Fields, O> = {
  /** What it does, under its name in the editor. */
  description?: string;
  /** The group it is listed under: that of the extension without it. */
  category?: string;
  /** The name of a Lucide icon: `key-round`. */
  icon?: string;
  input: F;
  /** What it gives to the next steps: checked, and cut to these fields. */
  output?: O;
};

export type NodeHandlerContext<F extends Fields> = HandlerContext & {
  input: z.output<InputOf<F>>;
  /** The person whose request started the run, if it is one: see `ExtensionContext`. */
  caller: ExtensionContext["caller"];
};

/** What `node()` makes: what `defineNode` makes, typed by its fields. */
export type ShortNode<F extends Fields, O> = {
  kind: "node";
  name: Label;
  description?: Label;
  category?: string;
  icon?: string;
  input: InputOf<F>;
  fields: { [Name in keyof F]: { label: Label } };
  output?: OutputOf<O>;
  run: (input: z.output<InputOf<F>>, context: ExtensionContext) => Promise<z.input<OutputOf<O>>>;
};

/**
 * A node of the editor: `node("Hash a password", { input: { … } }, async ({ input }) => …)`. It
 * makes what `defineNode` makes.
 */
export function node<F extends Fields, O extends Described | undefined = undefined>(
  name: string,
  options: NodeOptions<F, O>,
  handler: (context: NodeHandlerContext<F>) => z.input<OutputOf<O>> | Promise<z.input<OutputOf<O>>>,
): ShortNode<F, O>;
export function node(
  name: string,
  options: NodeOptions<Fields, Described | undefined>,
  handler: (context: NodeHandlerContext<Fields>) => unknown,
): ExtensionNode {
  const { description, category, icon, output } = options;
  const fields = Object.entries(options.input);
  return {
    kind: "node",
    name: both(name),
    ...(description === undefined ? {} : { description: both(description) }),
    ...(category === undefined ? {} : { category }),
    ...(icon === undefined ? {} : { icon }),
    input: z.object(Object.fromEntries(fields.map(([key, { schema }]) => [key, schema]))),
    fields: Object.fromEntries(fields.map(([key, each]) => [key, { label: both(each.name) }])),
    ...(output === undefined ? {} : { output: schemaOf(output) }),
    run: async (input: NodeHandlerContext<Fields>["input"], context: ExtensionContext) =>
      handler({ input, caller: context.caller, ...givenBy(context) }),
  };
}
