import { defineExtension } from "@neithly-com/sdk";

export default defineExtension({
  id: "ada/my-extension",
  name: "My extension",
  version: "0.1.0",
  targets: ["nestjs"],
  // The schema is for your editor, not for the projects that install the extension.
  exclude: ["**/*.test.ts", "screens/screen.schema.json"],
});
