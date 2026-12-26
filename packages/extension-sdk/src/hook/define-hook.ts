import type { ExtensionContext, ExtensionRequest } from "../extension/context";
import type { RouteResult } from "../route/define-route";

/** A NestJS module, as the `imports` of another take it. Said by its shape: this file knows no framework. */
export type NestImport =
  | (new (...injected: never[]) => object)
  | { module: new (...injected: never[]) => object };

/**
 * What plugs into a hook point of the application that no other contribution reaches (ADR 0076).
 * `at` and `order` are written as strings: the tool reads them without running the file.
 */
export type HookDefinition = {
  /** Among the extensions at the same point: before or after the others, else by their keys. */
  order?: "first" | "last";
} & (
  | {
      /** A NestJS module the application imports: its guards, interceptors and start-up code come with it. */
      at: "nestjs.imports@1";
      module: NestImport;
    }
  | {
      /**
       * Called before each request, to a route of the application or of an extension: what it gives
       * answers in place of the route, nothing lets the request go on. The admin API and `/health`
       * never go through it.
       */
      at: "api.request@1";
      run: (
        request: ExtensionRequest,
        context: ExtensionContext,
      ) => Promise<RouteResult | void> | RouteResult | void;
    }
  | {
      /**
       * Called when the application makes a person (the first call after a sign-in, or again after
       * their row was deleted), before that call goes on: the place to clear what the extension kept
       * under that id, a role, a profile, a group, so a person made again never takes it back. If a
       * hook throws, the person is not made and the call fails; the next call tries again.
       */
      at: "api.person-created@1";
      run: (person: CreatedPerson, context: ExtensionContext) => Promise<void> | void;
    }
  | {
      /**
       * Called by the simulation of Dev (`POST /admin/v1/simulate/<extension>`, ADR 0090) to tell what
       * a role, some profiles and maybe one person could do: the place to run the extension's own
       * `can()`. It reads, never writes; what it returns is cut by the closed schema of the answer
       * (numbers and the words of the list), and `input.signal` stops it after 8 s.
       */
      at: "api.simulation@1";
      run: (input: SimulationRequest, context: ExtensionContext) => unknown;
    }
);

/**
 * Who the simulation asks about: a role and some profiles of the rules, and, when known, one
 * person or one group (the rows of its members are counted).
 */
export type SimulationRequest = {
  role: string;
  profiles: string[];
  person?: string | undefined;
  group?: string | undefined;
  signal: AbortSignal;
};

/** The person the application has just made: who the sign-in said they are. */
export type CreatedPerson = { id: string; provider: string; name: string | null };
export type ExtensionHook = HookDefinition & { kind: "hook" };

export function defineHook(definition: HookDefinition): ExtensionHook {
  return { kind: "hook", ...definition };
}
