import { AsyncLocalStorage } from "node:async_hooks";

import type { z } from "zod";

import type { ExtensionContext } from "../extension/context";
import { givenBy, type HandlerContext } from "../extension/register";
import { type Described, type SchemaOf, schemaOf } from "../extension/shape";
import { error } from "../route/error";
import { answerError } from "./answer-error";

/**
 * A service an extension asks of the project without knowing who gives it (ADR 0104): functions
 * whose input and output are schemas. `email`, `files`, `notify` and `ai` are each one description
 * made here; nothing knows them by their name.
 */

/** One function of a service: what it is given, and what it gives back. */
export type ServiceFunction = { input: Described; output: Described };
type Functions = Readonly<Record<string, ServiceFunction>>;

/** What a function of a service is written as by whoever answers. */
type Handler<F extends ServiceFunction> = (
  input: z.output<SchemaOf<F["input"]>>,
  context: HandlerContext,
) => z.input<SchemaOf<F["output"]>> | Promise<z.input<SchemaOf<F["output"]>>>;

/** Who answers a service: what a `*.answer.ts` exports by default, in an extension or in a project. */
export type ServiceAnswer = {
  kind: "answer";
  /** The service itself, not its name: two of the same name are two services. */
  service: object;
  functions: Readonly<
    Record<string, (input: unknown, context: ExtensionContext) => Promise<unknown>>
  >;
};

/** An answer with what gives its context, made anew for each call. */
export type LentAnswer = { answer: ServiceAnswer; context: () => ExtensionContext };
export type LentAnswers = ReadonlyMap<object, LentAnswer>;

let lent: LentAnswers = new Map();

/** The answers the project chose, lent as the application starts, as the services are to the nodes. */
export function lendAnswers(answers: LentAnswers) {
  lent = answers;
}

/** Those a test gives, for the time of one call: two tests running together do not share them. */
export const testAnswers = new AsyncLocalStorage<LentAnswers>();

const issuesOf = (failed: z.ZodError) =>
  failed.issues
    .map((issue) => [issue.path.join("."), issue.message].filter(Boolean).join(": "))
    .join("; ");

/** The names a service keeps for itself. */
type Free<F> = F & { answer?: never; available?: never };

export type Service<F extends Functions> = {
  /** Its input is checked before who answers sees it, and what they give back after. */
  readonly [N in keyof F]: (
    input: z.input<SchemaOf<F[N]["input"]>>,
  ) => Promise<z.output<SchemaOf<F[N]["output"]>>>;
} & {
  /** Whether someone answers it in this project: for an extension that can do without. */
  readonly available: boolean;
  /** Answers the service, in a `*.answer.ts` file, exported by default. */
  answer: (handlers: { [N in keyof F]: Handler<F[N]> }) => ServiceAnswer;
};

/**
 * Makes a service, whose functions are then called on it: `email.send(…)`. `label` is the name its
 * errors say, `nobody` what they say when no one answers.
 */
export function service<const F extends Functions>(
  label: string,
  functions: Free<F>,
  { nobody = `No one answers ${label} in this project` }: { nobody?: string } = {},
): Service<F> {
  const call = async (name: string, described: ServiceFunction, input: unknown) => {
    const who = found();
    if (!who) {
      throw error(503, `${nobody}. Choose who does in Project settings, Services.`, {
        code: "service_missing",
      });
    }
    const read = schemaOf(described.input).safeParse(input);
    if (!read.success) {
      throw new Error(`${label}, ${name}: the input is not valid: ${issuesOf(read.error)}`);
    }
    // The error of whoever answers goes up: a call never succeeds when they failed.
    const given = await who.answer.functions[name]!(read.data, who.context()).catch(
      (thrown: unknown) => {
        throw answerError(thrown, read.data);
      },
    );
    const output = schemaOf(described.output).safeParse(given);
    if (!output.success) {
      throw new Error(
        `${label}, ${name}: who answers gave back something else than asked: ${issuesOf(output.error)}`,
      );
    }
    return output.data;
  };

  const calls = Object.entries(functions as Functions).map(([name, described]) => [
    name,
    async (input: unknown) => call(name, described, input),
  ]);
  const answer = (handlers: Record<string, Handler<ServiceFunction>>): ServiceAnswer => ({
    kind: "answer",
    service: self,
    functions: Object.fromEntries(
      Object.entries(handlers).map(([name, handler]) => [
        name,
        async (input, context) => handler(input as Parameters<typeof handler>[0], givenBy(context)),
      ]),
    ),
  });
  // Each call is that of the function of its name: what `Service` says of it.
  const self = {
    ...Object.fromEntries(calls),
    answer,
    get available() {
      return found() !== undefined;
    },
  } as unknown as Service<F>;
  // The service itself finds its answer: made once, as the module that describes it is.
  const found = () => (testAnswers.getStore() ?? lent).get(self);
  return self;
}
