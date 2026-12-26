import { z } from "zod";

import { type Described, type SchemaOf, schemaOf } from "../extension/shape";
import { service } from "./service";

const model = service(
  "AI model",
  {
    ask: {
      input: {
        question: z.string().min(1),
        /** What the question is about: any value that can be written as JSON. */
        context: z.unknown(),
        /** The JSON Schema the reply has to match; a text is expected without it. */
        output: z.record(z.string(), z.unknown()).optional(),
      },
      output: z.unknown(),
    },
  },
  { name: "ai", nobody: "No one gives a model of AI to this project" },
);

/** Asks the model of the project, a text back, or the fields of `output` when it is given. */
type Ask = {
  (question: string, options?: { context?: unknown }): Promise<string>;
  <const D extends Described>(
    question: string,
    options: { context?: unknown; output: D },
  ): Promise<z.output<SchemaOf<D>>>;
};

function askerOf(asked: ReturnType<typeof model.of>) {
  const ask = async (
    question: string,
    { context, output }: { context?: unknown; output?: Described } = {},
  ): Promise<unknown> => {
    const schema = output === undefined ? z.string() : schemaOf(output);
    const reply = await asked.ask({
      question,
      context,
      ...(output === undefined ? {} : { output: z.toJSONSchema(schema, { io: "input" }) }),
    });
    const read = schema.safeParse(reply);
    if (read.success) return read.data;
    // A model may reply anything: the names of the fields, never what it said.
    const fields = read.error.issues.map((issue) => issue.path.join(".")).filter(Boolean);
    throw new Error(
      `The reply to ai.ask is not what was asked for${fields.length > 0 ? `: ${fields.join(", ")}` : ""}`,
    );
  };
  return {
    ask: ask as Ask,
    get available() {
      return asked.available;
    },
  };
}

/**
 * Asks a question to the model the project chose, never one the extension names:
 * `const { topic } = await ai.ask("What is it about?", { context, output: { topic: z.string() } })`.
 */
export const ai = Object.assign(askerOf(model), {
  answer: model.answer,
  of: (extension: string) => askerOf(model.of(extension)),
});
