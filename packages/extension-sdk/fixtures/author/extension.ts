import { choice, defineExtension, generated, number, toggle } from "@neithly-com/sdk";

/** An extension as its author writes one: the tests read what the editor offers in it. */
export default defineExtension({
  id: "ada/basic-auth",
  name: "Basic Auth",
  version: "1.0.0",
  targets: ["nestjs"],
  settings: {
    registration: toggle("Let people sign up", { default: true }),
    hashing: choice("How passwords are kept", ["scrypt", "argon2"], { default: "scrypt" }),
    tokenTtl: number("Token lifetime, in seconds", { default: 3600 }),
    secret: generated("Key that signs the tokens", { length: 32 }),
  },
  include: { "src/register.route.ts": ({ settings }) => settings.registration },
});
