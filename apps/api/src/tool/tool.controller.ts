import { Controller, Inject } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { toolDiskSchema, toolUpdateSchema, toolVersionSchema } from "@repo/schemas";

import { Route } from "#src/routes/route";
import { ToolDiskService } from "#src/tool/tool-disk.service";
import { ToolUpdateService } from "#src/tool/tool-update.service";
import { ToolVersionService } from "#src/tool/tool-version.service";

@ApiTags("tool")
@Controller("tool")
export class ToolController {
  constructor(
    @Inject(ToolVersionService) private readonly versions: ToolVersionService,
    @Inject(ToolUpdateService) private readonly updates: ToolUpdateService,
    @Inject(ToolDiskService) private readonly disk: ToolDiskService,
  ) {}

  /**
   * The version the instance runs, and whether a newer one is out on the branch it follows
   * (ADR 0040). Never an error: GitHub out of reach is `unreachable`.
   */
  @Route.get("version", { returns: { schema: toolVersionSchema, id: "ToolVersion" } })
  readToolVersion() {
    return this.versions.read();
  }

  /** The room left on the disk of the tool. Never an error. */
  @Route.get("disk", { returns: { schema: toolDiskSchema, id: "ToolDisk" } })
  readToolDisk() {
    return this.disk.read();
  }

  /** Where the update is, or that there is no updater (ADR 0046). Never an error. */
  @Route.get("update", { returns: { schema: toolUpdateSchema, id: "ToolUpdate" } })
  readToolUpdate() {
    return this.updates.read();
  }

  /** Starts the update, for an admin: the updater backs up, replaces and checks the tool. */
  @Route.post("update", {
    access: "admin",
    returns: { schema: toolUpdateSchema, id: "ToolUpdate", status: 202 },
    errors: {
      403: "Only an admin may update the tool",
      409: "An update is already running",
      503: "No updater, or it does not answer",
    },
  })
  startToolUpdate() {
    return this.updates.start();
  }
}
