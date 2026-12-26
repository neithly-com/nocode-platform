import { error, route } from "@neithly-com/sdk";
import { z } from "zod";

import { email, session } from "./credentials";
import { hashPassword } from "./password";
import { makeToken } from "./token";
import { users } from "./users.table";

export default route.post(
  "/auth/register",
  {
    access: "public",
    summary: "Create an account with an email and a password",
    body: { email, password: z.string().min(10).max(200) },
    output: session,
    status: 201,
    errors: [409],
    limit: "5/min",
  },
  async ({ body, db, settings }) => {
    const [user] = await db
      .insert(users)
      .values({ email: body.email, passwordHash: await hashPassword(body.password) })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!user) throw error(409, "An account already has this email", { code: "email_taken" });
    return {
      token: makeToken(user.id, settings.tokenTtl, settings.secret),
      expiresIn: settings.tokenTtl,
    };
  },
);
