import { Injectable } from "@nestjs/common";
import { z } from "zod";

import { simulatedCost } from "#src/admin/simulation/cost";

/** Whether a person could do an action on a table: `depends` when it turns on who the person is. */
export const simulatedAnswer = z.enum(["yes", "no", "depends"]);

/**
 * How a count was made: `exact`, `approximate` (a statistic of the database, not a count),
 * `too-long` (the count was stopped, no number), or `depends` (their own rows or their group's:
 * a role and some profiles alone do not say, a person does), or `at-most` (`visible` is the most
 * the read could reach, not the number: the rows of a group when only their own are reached).
 */
export const simulatedCount = z.enum(["exact", "approximate", "too-long", "depends", "at-most"]);

/**
 * What a simulation gives back, and nothing else: numbers and words of this closed list, never a
 * row, a value or a column. A simulator that returns more has it cut by the schema.
 */
export const simulationResult = z
  .strictObject({
    rows: z
      .array(
        z.strictObject({
          table: z.string().min(1).max(100),
          count: simulatedCount,
          visible: z.int().min(0).nullable(),
          total: z.int().min(0).nullable(),
          // Only for a simulator that measures it (`withCost`): absent says nothing about the cost.
          cost: simulatedCost.optional(),
          // Only for a simulator that tells what gives each answer: `role`, or the id of a profile.
          from: z
            .strictObject({
              read: z.string().min(1).max(100).optional(),
              create: z.string().min(1).max(100).optional(),
              update: z.string().min(1).max(100).optional(),
              delete: z.string().min(1).max(100).optional(),
            })
            .optional(),
          // The scope that narrows an action, when it does and the simulator tells it: the rows reached
          // turn on a group or on the person themselves.
          scopes: z
            .strictObject({
              read: z.enum(["group", "own"]).optional(),
              create: z.enum(["group", "own"]).optional(),
              update: z.enum(["group", "own"]).optional(),
              delete: z.enum(["group", "own"]).optional(),
            })
            .optional(),
          // The actions the role turns down, when the simulator tells it.
          refused: z
            .array(z.enum(["read", "create", "update", "delete"]))
            .max(4)
            .optional(),
          actions: z.strictObject({
            read: simulatedAnswer,
            create: simulatedAnswer,
            update: simulatedAnswer,
            delete: simulatedAnswer,
          }),
        }),
      )
      .max(500),
  })
  .meta({ id: "AdminSimulationResult" });
export type SimulationResult = z.output<typeof simulationResult>;

/**
 * Who is simulated: a role and some profiles of the rules, and, when known, one person or one
 * group (the rows of its members count).
 */
export interface SimulationInput {
  role: string;
  profiles: string[];
  person?: string | undefined;
  group?: string | undefined;
}

/** What a simulator is given besides the input: the signal that stops its counts. */
export interface SimulationContext {
  signal: AbortSignal;
}

export type Simulator = (input: SimulationInput, context: SimulationContext) => Promise<unknown>;

/**
 * The simulators of the app, by extension (the key of its folder, `owner--name`). An extension
 * registers its own when its module starts: the code that decides who can do what (`can()`) is the
 * app's, so the simulation runs that same code, never a copy of its rules in the tool.
 */
@Injectable()
export class SimulationRegistry {
  private readonly simulators = new Map<string, Simulator>();

  register(extension: string, simulator: Simulator) {
    if (this.simulators.has(extension)) {
      throw new Error(`A simulator is already registered for ${extension}`);
    }
    this.simulators.set(extension, simulator);
  }

  get(extension: string) {
    return this.simulators.get(extension);
  }

  get size() {
    return this.simulators.size;
  }
}
