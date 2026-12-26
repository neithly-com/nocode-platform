import { fileURLToPath } from "node:url";

import { APP_KINDS } from "./index";
import { WORKFLOWS_POINT } from "./workflow-files";

/**
 * A folder of extensions as an import leaves them, for the tests of the servers: Example Python, with a
 * small model. The tool ships no extension (ADR 0036); the real ones live in
 * neithly-com/neithly-studio-extensions.
 */
export const FIXTURE_EXTENSIONS = fileURLToPath(new URL("../fixtures/extensions", import.meta.url));

/**
 * Lets a NestJS application take the workflows of an extension, which no kind declares yet: what
 * installs them is tested before an update can keep the code of their runs (ADR 0097). Gives what
 * takes the point back.
 */
export function withWorkflowsPoint() {
  const nestjs = APP_KINDS.find((kind) => kind.id === "nestjs")!;
  const { hookPoints = [] } = nestjs;
  nestjs.hookPoints = [...hookPoints, { id: WORKFLOWS_POINT, operation: "workflow" }];
  return () => void (nestjs.hookPoints = hookPoints);
}
