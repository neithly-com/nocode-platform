import { defineExtension, generated, number, toggle } from "@neithly-com/sdk";

export default defineExtension({
  id: "ada/my-extension",
  name: "My extension",
  version: "0.1.0",
  targets: ["nestjs"],
  settings: {
    registration: toggle("Let people sign up", { default: true }),
    tokenTtl: number("Token lifetime, in seconds", { default: 3600 }),
    secret: generated("Key that signs the tokens", { length: 32 }),
  },
  // The file is copied into the project only when people may sign up.
  include: { "src/register.route.ts": ({ settings }) => settings.registration },
  exclude: ["**/*.test.ts"],
});
