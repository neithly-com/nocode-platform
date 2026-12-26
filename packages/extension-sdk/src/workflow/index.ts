import type { DynamicModule, InjectionToken } from "@nestjs/common";
import type { z } from "zod";

import { lendSender, type Sender } from "../event/emit";
import type { ExtensionEvent } from "../event/event";

export { eventKey } from "../event/emit";
export { workflowKey, workflowsModule } from "./run-workflow";

/**
 * What binds the events and the workflows of the extensions to the workflow engine of an application (ADR 0097), in
 * the list the tool writes. The engine is given, not imported: this package is the same in a project
 * that has none.
 */

/** An event of an extension as the engine declares one, and as the code of the project uses it. */
export type EngineEvent<S extends z.ZodType = z.ZodType> = {
  name: string;
  source: "custom";
  schema: S;
  description: string;
};

/**
 * An event under the name the engine knows it by. The list exports one constant for each, which the
 * workflows of the project start on as on their own events.
 */
export function engineEvent<S extends z.ZodType>(
  name: string,
  event: ExtensionEvent<S>,
): EngineEvent<S> {
  return { name, source: "custom", schema: event.schema, description: event.name.en };
}

/** What the application gives of its engine: `src/workflows` of a generated API. */
export type EngineParts = {
  WorkflowsModule: {
    forFeature(declared: { events: readonly EngineEvent[] }): DynamicModule;
  };
  /** The token of the engine. */
  ENGINE: InjectionToken;
  /** The `emit` of the code of a workflow, which records the event with the step it is in. */
  emit: Sender;
};

/** What the `emit` of the engine says when no workflow runs around the call: nothing is sent then. */
const OUTSIDE = "is called by the code of a workflow";

/**
 * Sends within the run of a workflow when there is one, so that a step done again sends nothing
 * twice; straight to the engine anywhere else, such as in a route.
 */
export function senderOf(emit: Sender, engine: { emit: Sender }): Sender {
  return async (event, content) => {
    try {
      return await emit(event, content);
    } catch (error) {
      if (!(error instanceof Error && error.message.includes(OUTSIDE))) throw error;
    }
    return engine.emit(event, content);
  };
}

class ExtensionEventsModule {}

/** Declares the events of the extensions to the engine, and lends it to their `emit`. */
export function eventsModule(events: readonly EngineEvent[], parts: EngineParts): DynamicModule {
  return {
    module: ExtensionEventsModule,
    imports: [parts.WorkflowsModule.forFeature({ events })],
    providers: [
      {
        provide: Symbol("extension events"),
        inject: [parts.ENGINE],
        useFactory: (engine: { emit: Sender }) => {
          lendSender(senderOf(parts.emit, engine));
          return true;
        },
      },
    ],
  };
}
