import { HttpException, Inject, Injectable } from "@nestjs/common";
import {
  servesAdmin,
  type simulatedExtensionSchema,
  simulatedRowSchema,
  type simulateExtensionSchema,
} from "@repo/schemas";
import { z } from "zod";

import { DraftsService } from "#src/projects/branches/drafts.service";
import { ExtensionScreensService } from "#src/projects/branches/extension-screens.service";
import { AdminClient } from "#src/projects/environments/admin-client";
import { ProjectsService } from "#src/projects/projects.service";
import { refuse } from "#src/refusals";

/** What the app of Dev gives back: the rows, and nothing else. */
const appAnswer = z.object({ rows: z.array(simulatedRowSchema).max(500) });

/** Whether a screen holds a `simulate` component, at any depth: its declaration of the feature. */
function holdsSimulation(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(holdsSimulation);
  if (node === null || typeof node !== "object") return false;
  const record = node as Record<string, unknown>;
  return record.type === "simulate" || Object.values(record).some(holdsSimulation);
}

/**
 * The simulation of an extension (ADR 0090): what a role and some profiles could do, counted on the
 * rows of Dev by the code of the extension that runs in the app there. Read only, and only for an
 * official extension that declares it in a screen the tool draws: the signature of the screens
 * decides, as it does for what the console shows. The tool sends who is simulated and keeps
 * nothing; the app answers with numbers and words of a closed list, which the schema enforces
 * again on this side.
 */
@Injectable()
export class ExtensionSimulationService {
  constructor(
    @Inject(ExtensionScreensService) private readonly screens: ExtensionScreensService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AdminClient) private readonly admin: AdminClient,
  ) {}

  async simulate(
    projectId: string,
    body: z.output<typeof simulateExtensionSchema>,
  ): Promise<z.output<typeof simulatedExtensionSchema>> {
    const drawn = await this.screens.of(projectId, body.branch);
    const declared = drawn.screens.some(
      (item) => item.extension === body.extension && holdsSimulation(item.screen),
    );
    if (!declared) {
      throw refuse.notFound(
        "no_simulation",
        "No official extension of this name simulates here: its screen must be signed and hold a simulation",
      );
    }
    const changes = await this.drafts.list(projectId, body.branch);
    const draftChanges = changes.drafts.filter((draft) =>
      draft.path.startsWith(`packages/${body.extension}/data/`),
    ).length;

    const environmentId = await this.projects.devEnvironmentId(projectId);
    const deployed = (await this.projects.deployed({ projectId, environmentId })).filter(
      servesAdmin,
    );
    // The apps of Dev that serve it: the first that holds a simulator of this extension answers.
    const { person, group, role, profiles } = body;
    for (const app of deployed) {
      const target = await app.target();
      const meta = await this.admin.meta(target);
      if (!meta.features.includes("simulate")) continue;
      let answer: z.output<typeof appAnswer> | "too-long";
      try {
        answer = await this.admin.simulate(
          target,
          body.extension,
          {
            role,
            profiles,
            ...(person === undefined ? {} : { person }),
            ...(group === undefined ? {} : { group }),
          },
          appAnswer,
        );
      } catch (error) {
        // An app that simulates for another extension answers 404 for this one: try the next.
        if (error instanceof HttpException && error.getStatus() === 404) continue;
        throw error;
      }
      if (answer === "too-long") {
        return { rules: "running", draftChanges, tooLong: true, rows: [] };
      }
      return { rules: "running", draftChanges, tooLong: false, rows: answer.rows };
    }
    throw refuse.conflict(
      "no_simulator",
      "No app of Dev can simulate yet: deploy Dev again with the extension installed",
    );
  }
}
