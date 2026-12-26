/**
 * The SDK of an extension (ADR 0051). An extension is a TypeScript package laid out as its author
 * likes: `extension.ts` at its root says what it is, and each contribution lives in a file found by
 * its suffix (`*.route.ts`, `*.provider.ts`, `*.node.ts`, `*.table.ts`, `*.hook.ts`, `*.event.ts`, `*.workflow.ts`), exporting by default what
 * one of the functions below returns: `route.post(…)`, `node(…)`, `event(…)`, `workflow(…)`, or the `define…()` they are made on. Every other file is free code. The functions only give
 * their argument a type and a mark: the tool never runs them to install, it reads the plan that
 * `neithly-studio extension build` writes from them; the application runs them once installed.
 *
 * One folder per subject; what runs them in an application is `./nestjs`.
 */
export * from "./check/check";
export * from "./check/define-check";
export type { Emit } from "./event/emit";
export * from "./event/event";
export * from "./extension/context";
export * from "./extension/define-extension";
export type * from "./extension/label";
export type * from "./extension/register";
export type * from "./extension/shape";
export * from "./hook/define-hook";
export * from "./hook/hook";
export * from "./node/define-node";
export * from "./node/node";
export * from "./provider/define-provider";
export * from "./provider/provider";
export * from "./route/define-route";
export { error } from "./route/error";
export { reply, route } from "./route/route";
export * from "./settings/setting";
export * from "./settings/settings";
export * from "./table/define-table";
export * from "./workflow/workflow";

/**
 * What the editor knows of the extension being written. Its author's folder says it once, in
 * `neithly.d.ts`, and `settings` is then typed in every handler:
 *
 * ```ts
 * import type extension from "./extension";
 *
 * declare module "@neithly-com/sdk" {
 *   interface Register {
 *     extension: typeof extension;
 *   }
 * }
 * ```
 *
 * That file is not copied into the projects: several extensions are compiled together there, and
 * each would say its own.
 */
// oxlint-disable-next-line typescript/no-empty-object-type -- filled by the author, and by ./table
export interface Register {}
