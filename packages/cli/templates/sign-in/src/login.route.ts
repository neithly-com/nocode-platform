import { error, route } from "@neithly-com/sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { email, session } from "./credentials";
import { hashPassword, verifyPassword } from "./password";
import { makeToken } from "./token";
import { users } from "./users.table";

// Compared against when the email is unknown, so that the time taken does not say which emails
// have an account.
const nobody = hashPassword("a password nobody has");

export default route.post(
  "/auth/login",
  {
    access: "public",
    summary: "Sign in with an email and a password",
    body: { email, password: z.string().max(200) },
    output: session,
    errors: [401],
    limit: "10/min",
  },
  async ({ body, db, settings }) => {
    const [user] = await db.select().from(users).where(eq(users.email, body.email));
    const valid = await verifyPassword(body.password, user?.passwordHash ?? (await nobody));
    if (!user || !valid) throw error(401, "Wrong email or password", { code: "wrong_password" });
    return {
      token: makeToken(user.id, settings.tokenTtl, settings.secret),
      expiresIn: settings.tokenTtl,
    };
  },
);
