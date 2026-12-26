import { z } from "zod";

/** Named fields, each with its schema: `{ email: z.email() }`. */
export type Shape = Readonly<Record<string, z.ZodType>>;

/** What a handler takes or gives: its fields, or a whole schema when fields are not enough. */
export type Described = Shape | z.ZodType;

/** The schema `D` stands for. */
export type SchemaOf<D> = D extends z.ZodType
  ? D
  : D extends Shape
    ? z.ZodObject<{ -readonly [Field in keyof D]: D[Field] }>
    : never;

export function schemaOf<D extends Described>(described: D): SchemaOf<D>;
export function schemaOf(described: Described): z.ZodType {
  return described instanceof z.ZodType ? described : z.object(described);
}
