import { join } from "node:path";

import { defineConfig } from "vite";

// The name an author installs the SDK by, pointing to the source here, for the fixture of an author.
const sdk = (path: string) => join(import.meta.dirname, "src", path);

export default defineConfig({
  resolve: {
    alias: [
      { find: "@neithly-com/sdk/table", replacement: sdk("table/index.ts") },
      { find: /^@neithly-com\/sdk$/, replacement: sdk("index.ts") },
    ],
  },
  test: { include: ["src/**/*.test.ts"] },
});
