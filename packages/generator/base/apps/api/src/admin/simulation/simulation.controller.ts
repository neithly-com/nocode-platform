import {
  Body,
  type CanActivate,
  Controller,
  GatewayTimeoutException,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  SerializeOptions,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";
import {
  type SimulationInput,
  SimulationRegistry,
  simulationResult,
} from "#src/admin/simulation/simulation";
import { type ApiEnv, ENV, simulationOpen } from "#src/env";

/** The whole simulation is given up on after this long: a count never holds Dev for more. */
export const SIMULATION_TIMEOUT_MS = 8000;

const simulateParams = z.object({
  extension: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(100),
});
const simulateBody = z.strictObject({
  role: z.string().min(1).max(100),
  profiles: z.array(z.string().min(1).max(100)).max(50),
  person: z.string().min(1).max(200).optional(),
  group: z.string().min(1).max(200).optional(),
});

/**
 * The simulation is the development's, and that of an app ADMIN_SIMULATION opens it in (the Dev of
 * the platform): in production its route is not there, whatever the key.
 */
@Injectable()
export class SimulationGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  canActivate() {
    if (!simulationOpen(this.env)) {
      throw new NotFoundException(
        "No simulation here: ADMIN_SIMULATION=on opens it, in development or in Dev only",
      );
    }
    return true;
  }
}

/** Revision 28: what a role and some profiles could do, counted on the rows of this database. */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "No simulation here, or no simulator for this extension" })
@UseGuards(AdminKeyGuard, SimulationGuard)
@Controller("admin/v1/simulate")
export class SimulationController {
  constructor(@Inject(SimulationRegistry) private readonly registry: SimulationRegistry) {}

  /**
   * Reads only: the simulator of the extension counts, it never writes. The answer is cut to
   * numbers and the closed words of `simulationResult`.
   */
  @Post(":extension")
  @HttpCode(200)
  @SerializeOptions({ schema: simulationResult })
  @ApiOkResponse({ standardSchema: simulationResult })
  async adminSimulate(
    @Param({ schema: simulateParams }) params: z.output<typeof simulateParams>,
    @Body({ schema: simulateBody }) body: z.output<typeof simulateBody>,
  ) {
    const simulator = this.registry.get(params.extension);
    if (simulator === undefined) {
      throw new NotFoundException(`No simulator for ${params.extension} in this app`);
    }
    const input: SimulationInput = {
      role: body.role,
      profiles: body.profiles,
      person: body.person,
      group: body.group,
    };
    const signal = AbortSignal.timeout(SIMULATION_TIMEOUT_MS);
    const stopped = new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new GatewayTimeoutException("Too long")), {
        once: true,
      });
    });
    const result = await Promise.race([simulator(input, { signal }), stopped]);
    return simulationResult.parse(result);
  }
}
