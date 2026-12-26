/**
 * The versions `extension init` writes in the package.json of an extension: those this command is
 * made with. In the code, as the command is one file; a test compares them with the catalog of
 * `pnpm-workspace.yaml` and with the packages.
 */
export const VERSIONS = {
  sdk: "^0.1.0",
  cli: "^0.1.0",
  drizzle: "1.0.0-rc.5",
  nodeTypes: "^26.6.6",
  typescript: "^7.0.2",
  vite: "^8.3.5",
  vitest: "^5.1.0",
  zod: "^4.6.7",
};
