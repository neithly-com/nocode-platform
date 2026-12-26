import { join } from "node:path";

import { defineConfig } from "vitest/config";

const sdk = join(import.meta.dirname, "../extension-sdk/src");

// The models of `extension init` are tested as they are, by the name their author installs the SDK by.
export default defineConfig({
  resolve: {
    alias: {
      "@neithly/sdk/table": join(sdk, "table/index.ts"),
      "@neithly/sdk/testing": join(sdk, "testing.ts"),
      "@neithly/sdk": join(sdk, "index.ts"),
    },
  },
  test: { include: ["src/**/*.test.ts", "templates/**/*.test.ts"] },
});
