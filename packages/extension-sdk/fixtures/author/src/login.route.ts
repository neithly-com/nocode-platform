import { error, route } from "@neithly-com/sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { users } from "./users.table";

export default route.post(
  "/auth/login",
  {
    access: "public",
    summary: "Sign in with an email and a password",
    body: { email: z.email(), password: z.string() },
    output: { token: z.string(), expiresIn: z.number() },
    errors: [401],
    limit: "10/min",
  },
  async ({ body, db, settings }) => {
    const [user] = await db.select().from(users).where(eq(users.email, body.email));
    if (!user || user.passwordHash !== body.password) {
      throw error(401, "Wrong email or password", { code: "wrong_password" });
    }
    return { token: `${user.id}.${settings.secret}`, expiresIn: settings.tokenTtl };
  },
);
