import { error, route } from "@neithly-com/sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { users } from "./users.table";

export default route.get(
  "/auth/me",
  {
    access: "user",
    summary: "The account of the person signed in",
    // The columns that are not here never leave: passwordHash is not sent.
    output: { id: z.string(), email: z.string() },
    errors: [404],
  },
  async ({ db, user }) => {
    // Another way to sign in may name a person by something else than a UUID, which Postgres refuses.
    const { data: id } = z.uuid().safeParse(user.id);
    const [account] = id ? await db.select().from(users).where(eq(users.id, id)) : [];
    if (!account) throw error(404, "This account no longer exists");
    return account;
  },
);
