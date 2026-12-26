import type { z } from "zod";

import type { ExtensionContext } from "../extension/context";
import { contextOf, type InstalledExtension } from "../extension/installed";
import type { ExtensionNode } from "./define-node";

/** Why a node of a workflow cannot run: not installed in this application, or a wrong input. */
export class NodeError extends Error {}

/**
 * Runs the node `name` of `extension` in a step of a workflow: its input checked by its schema,
 * its output too when it declares one, so that the journal keeps what the step says it gives.
 */
export async function runNode(
  extensions: readonly InstalledExtension[],
  extension: string,
  name: string,
  input: unknown,
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<unknown> {
  const installed = extensions.find((each) => each.slug === extension);
  const node = installed?.nodes?.[name];
  if (!installed || !node) {
    throw new NodeError(`No node ${name} of ${extension} in this application: install it again`);
  }
  const read = node.input.safeParse(input);
  if (!read.success) {
    const issues = read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new NodeError(`The input of ${extension} ${name} is not valid: ${issues.join("; ")}`);
  }
  // The input its own schema read: what its `run` takes.
  const run = node.run as (input: unknown, context: ExtensionContext) => unknown;
  const output = await run(read.data, contextOf(installed, services, environment));
  return node.output ? node.output.parse(output) : output;
}

/**
 * The services lent to the nodes: a workflow calls a node outside a request, so the module of the
 * extensions lends them here as it starts, as it does to the routes.
 */
let lent: Record<string, unknown> = {};

export function lendToNodes(services: Record<string, unknown>) {
  lent = services;
}

/** The same, for the workflows of the extensions, which run outside a request too. */
export const lentServices = () => lent;

/** What `src/extensions.ts` of an app exports to its workflows: its nodes, by extension and name. */
export function nodeRunner(extensions: readonly InstalledExtension[]) {
  return (extension: string, name: string, input: unknown) =>
    runNode(extensions, extension, name, input, lent);
}

/** The type of a node, from what its `defineNode` says: its input, and `unknown` with no output. */
export type NodeCall<N> = N extends { input: infer I extends z.ZodType; output?: infer O }
  ? (
      input: z.input<I>,
    ) => Promise<NonNullable<O> extends z.ZodType ? z.output<NonNullable<O>> : unknown>
  : never;

/**
 * The nodes of one extension as functions, which `src/extensions.ts` of an app exports under the
 * name of the extension (ADR 0068): `BasicAuth.hashPassword({ password })`. Each runs as
 * `runExtensionNode` does; `nodes` is typed by the nodes themselves.
 */
export function nodeCalls<const N extends Record<string, ExtensionNode>>(
  extensions: readonly InstalledExtension[],
  extension: string,
  nodes: N,
): { readonly [K in keyof N]: NodeCall<N[K]> } {
  const installed = extensions.find((each) => each.slug === extension);
  const calls = Object.entries(nodes).map(([name, node]) => {
    const slug = Object.entries(installed?.nodes ?? {}).find(([, each]) => each === node)?.[0];
    return [
      name,
      (input: unknown) => runNode(extensions, extension, slug ?? name, input, lent),
    ] as const;
  });
  // Each entry is the call of the node of its key: what `NodeCall` says of it.
  return Object.fromEntries(calls) as { readonly [K in keyof N]: NodeCall<N[K]> };
}
