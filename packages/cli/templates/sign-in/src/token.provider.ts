import { defineProvider } from "@neithly-com/sdk";

import { readToken } from "./token";

/** Who calls: the routes of the project with the access `user` ask it. */
export default defineProvider({
  kind: "auth",
  name: "my-extension",
  authenticate({ headers }, { env }) {
    const header = headers["authorization"];
    // Without its key this extension recognises nobody, and lets the others of the project answer.
    const secret = env["MY_EXTENSION_SECRET"];
    if (!header?.startsWith("Bearer ") || !secret || secret.length < 32) return null;
    const id = readToken(header.slice("Bearer ".length).trim(), secret);
    return id === null ? null : { id };
  },
});
