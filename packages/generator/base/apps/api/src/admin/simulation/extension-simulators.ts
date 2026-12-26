import { Inject, Injectable, type OnModuleInit, Optional } from "@nestjs/common";

import { type SimulationInput, SimulationRegistry } from "#src/admin/simulation/simulation";

/**
 * The token of the service of the extensions, by its name: its package is in the project only once
 * an extension is installed, so nothing is imported from it (as `user.guard.ts` does).
 */
const EXTENSION_USERS = Symbol.for("nocode.extension-users");

/** The part of the runtime of the extensions that tells who answers a simulation (`api.simulation@1`). */
interface ExtensionSimulation {
  simulators?(): string[];
  simulate?(slug: string, input: SimulationInput & { signal: AbortSignal }): Promise<unknown>;
}

/**
 * Registers, for each extension that plugs into `api.simulation@1`, a simulator that calls its hook:
 * the extension never imports the registry of the app, and the route and the schema of its answer
 * stay the app's. A runtime older than the point has no such method and registers nothing.
 */
@Injectable()
export class ExtensionSimulators implements OnModuleInit {
  constructor(
    @Inject(SimulationRegistry) private readonly registry: SimulationRegistry,
    @Optional() @Inject(EXTENSION_USERS) private readonly extensions?: ExtensionSimulation,
  ) {}

  onModuleInit() {
    const extensions = this.extensions;
    for (const slug of extensions?.simulators?.() ?? []) {
      // A module that registered its own simulator keeps it: `register` throws on a second one,
      // which would stop the whole app at start, with the order of the modules deciding.
      if (this.registry.get(slug) !== undefined) {
        console.warn(`${slug} has its own simulator: its hook at api.simulation@1 is not used`);
        continue;
      }
      this.registry.register(slug, (input, { signal }) => {
        if (extensions?.simulate === undefined) throw new Error("No runtime of the extensions");
        return extensions.simulate(slug, { ...input, signal });
      });
    }
  }
}
