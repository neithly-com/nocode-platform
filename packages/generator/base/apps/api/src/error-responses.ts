import type { OpenAPIObject } from "@nestjs/swagger";

/** The body of every error of the API, as Nest writes it. */
const API_ERROR = {
  type: "object",
  required: ["statusCode", "message"],
  properties: {
    statusCode: { type: "integer" },
    message: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    error: { type: "string" },
    // The routes of an extension add the code that stays when the message changes.
    code: { type: "string" },
  },
} as const;

const content = { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } };

const METHODS = ["get", "put", "post", "delete", "patch"] as const;

/**
 * The errors each route of the project can answer, which its callers have to handle and no
 * decorator says: an input refused (400), a key missing (401), what the database or a workflow
 * refuses of a write (409, 422), and any other. What a route declares itself keeps its words and
 * gets the shape of the body. Not the routes of the tool, `/health` and the admin API.
 */
export function addErrorResponses(document: OpenAPIObject) {
  const schemas = ((document.components ??= {}).schemas ??= {});
  schemas["ApiError"] ??= structuredClone(API_ERROR) as unknown as (typeof schemas)[string];

  for (const [path, operations] of Object.entries(document.paths)) {
    if (path === "/health" || path.startsWith("/admin/")) continue;
    for (const method of METHODS) {
      const operation = operations[method];
      if (!operation) continue;
      const takesInput =
        operation.requestBody !== undefined ||
        (operation.parameters ?? []).some(
          (parameter) => "in" in parameter && parameter.in !== "header",
        );
      const keyed = operation.security?.some((requirement) => "api-key" in requirement);
      const writes = method !== "get";
      const errors: [string, string][] = [
        ...(takesInput ? [["400", "An input that is not valid"] as [string, string]] : []),
        ...(keyed ? [["401", "The key of the API is missing or wrong"] as [string, string]] : []),
        ...(writes
          ? ([
              ["409", "It conflicts with what is there, or with a rule of the route"],
              ["422", "It is refused: a reference to no row, a value a rule does not take"],
            ] as [string, string][])
          : []),
        ["503", "The database is unavailable or busy: send the request again later"],
        ["default", "Another error"],
      ];
      for (const [status, description] of errors) {
        const declared = operation.responses[status];
        if (declared === undefined) {
          operation.responses[status] = { description, content };
        } else if (!("$ref" in declared) && declared.content === undefined) {
          declared.content = content;
        }
      }
    }
  }
  return document;
}
