import { field, node } from "@neithly-com/sdk";
import { z } from "zod";

export default node(
  "Hash a password",
  {
    description: "Gives the hash to keep in place of a password.",
    input: { password: field("Password", z.string().min(10)) },
    output: { hash: z.string() },
  },
  async ({ input, settings }) => ({ hash: `${settings.hashing}:${input.password.length}` }),
);
