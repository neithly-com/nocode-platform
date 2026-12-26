import { z } from "zod";

import type { InstalledExtension } from "../extension/installed";
import { type MountedRoute, routesToMount } from "./run-route";

/**
 * The routes of the extensions as OpenAPI 3.0 paths, for the document of the application (ADR 0051).
 *
 * Nest writes that document from its controllers; the routes of an extension are mounted on the HTTP
 * adapter (`./nestjs`) and no controller names them, so without this the console lists none of them.
 * The security schemes are those the application declares: `bearer` and `api-key`.
 */
export type OpenApiPaths = Record<string, Record<string, unknown>>;

/** Express writes `/orders/:id`, OpenAPI `/orders/{id}`. */
const openApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

/**
 * A schema as OpenAPI 3.0 reads it. A type with no JSON form (a transform, a date object) is left
 * open rather than failing the whole document: the route is listed, its field says no more.
 */
function schemaOf(schema: z.ZodType, io: "input" | "output"): Record<string, unknown> {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
    target: "openapi-3.0",
    io,
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return json;
}

/** The parameters a schema of an object gives, one per field, at `place`. */
function parametersOf(schema: z.ZodType, place: "query" | "header" | "path") {
  const json = schemaOf(schema, "input");
  const required = new Set(Array.isArray(json.required) ? (json.required as string[]) : []);
  const properties = (json.properties ?? {}) as Record<string, unknown>;
  return Object.entries(properties).map(([name, field]) => ({
    name,
    in: place,
    required: place === "path" || required.has(name),
    schema: field,
  }));
}

const SECURITY = { key: [{ "api-key": [] }], user: [{ bearer: [] }] } as const;

export function openApiPathsOf(
  extensions: readonly InstalledExtension[],
  /** The address a route answers at, when the app serves it under a prefix. */
  addressOf: (mounted: MountedRoute) => string = (mounted) => mounted.path,
): OpenApiPaths {
  const paths: OpenApiPaths = {};
  for (const mounted of routesToMount(extensions)) {
    const { route, access } = mounted;
    const path = addressOf(mounted);
    const input = route.input ?? {};
    const parameters = [
      ...(input.params ? parametersOf(input.params, "path") : []),
      ...(input.query ? parametersOf(input.query, "query") : []),
      ...(input.headers ? parametersOf(input.headers, "header") : []),
    ];
    // A path parameter the route gave no schema for is still one: the console shows it.
    for (const [, name] of path.matchAll(/:([A-Za-z0-9_]+)/g)) {
      if (!parameters.some((each) => each.in === "path" && each.name === name)) {
        parameters.push({ name: name!, in: "path", required: true, schema: { type: "string" } });
      }
    }
    const responses = Object.fromEntries(
      Object.entries(route.output ?? {}).map(([status, schema]) => [
        status,
        {
          description: status.startsWith("2") ? "Success" : "Error",
          content: { "application/json": { schema: schemaOf(schema, "output") } },
        },
      ]),
    );
    const security = access === "public" ? undefined : SECURITY[access === "key" ? "key" : "user"];
    const operation = {
      ...(route.summary === undefined ? {} : { summary: route.summary }),
      parameters,
      ...(input.body
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: schemaOf(input.body, "input") } },
            },
          }
        : {}),
      responses:
        Object.keys(responses).length > 0 ? responses : { 200: { description: "Success" } },
      ...(security ? { security } : {}),
    };
    const key = openApiPath(path);
    paths[key] = { ...paths[key], [route.method.toLowerCase()]: operation };
  }
  return paths;
}
