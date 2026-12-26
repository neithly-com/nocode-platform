import { workflow } from "@neithly-com/sdk";
import { lt } from "drizzle-orm";

import { users } from "./users.table";

export default workflow(
  "Forget the old accounts",
  { every: "day at 8:00", timezone: "Europe/Paris" },
  async ({ db, step }) => {
    await step("Remove them", () => db.delete(users).where(lt(users.id, "0")));
  },
);
