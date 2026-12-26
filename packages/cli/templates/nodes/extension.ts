import { defineExtension, number } from "@neithly-com/sdk";

export default defineExtension({
  id: "ada/my-extension",
  name: "My extension",
  version: "0.1.0",
  targets: ["nestjs"],
  settings: {
    longest: number("Longest address, in characters", { default: 80 }),
  },
  exclude: ["**/*.test.ts"],
});
