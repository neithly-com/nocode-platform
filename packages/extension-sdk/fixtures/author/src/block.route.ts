import { error, route } from "@neithly-com/sdk";
import { column } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";
import { z } from "zod";

import { groups } from "./groups.type";
import { owned } from "./owned.type";
import { people } from "./people";

// As an extension that uses the type of another one does.
const teams = groups.with({ channel: column("Channel", text(), { optional: true }) });

export default route.post(
  "/block",
  {
    access: { role: "admin" },
    body: { email: z.email() },
    output: { name: z.string().nullable(), channels: z.array(z.string()), rows: z.number() },
    errors: [404],
  },
  ({ body, db }) =>
    db.transaction(async (tx) => {
      const person = await people.find(tx, { email: body.email });
      if (!person) throw error(404, "Nobody has this email");
      if (people.has("blocked")) await people.update(tx, person.id, { blocked: true });
      const each = await teams.list(tx, { where: { parent: null }, limit: 50 });
      const rows = await Promise.all(
        owned.tables().map((table) => table.list(tx, { where: { owner: person.id }, limit: 10 })),
      );
      return {
        name: person.name,
        channels: each.map((team) => team.channel ?? team.label ?? team.id),
        rows: rows.flat().length,
      };
    }),
);
