import { Global, Module } from "@nestjs/common";

import { ExtensionSimulators } from "#src/admin/simulation/extension-simulators";
import { SimulationRegistry } from "#src/admin/simulation/simulation";
import { SimulationController, SimulationGuard } from "#src/admin/simulation/simulation.controller";

/**
 * Global so that the module of an extension registers its simulator without importing the admin
 * API.
 */
@Global()
@Module({
  controllers: [SimulationController],
  providers: [SimulationRegistry, SimulationGuard, ExtensionSimulators],
  exports: [SimulationRegistry],
})
export class SimulationModule {}
