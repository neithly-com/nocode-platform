import { linked, tableTypes } from "@repo/extension-sdk/table-types";

import { clientsTable } from "./tables/clients.table";
import { teamsTable } from "./tables/teams.table";

// Which tables of the project the extensions work on, and which columns answer what they ask
// (ADR 0100). The console writes here; a change by hand is kept.
export const types = tableTypes({
  users: linked(clientsTable, {
    id: "id",
    name: ["prenom", "nom"],
    columns: { "nocode--teams": { email: "courriel" } },
  }),
  "nocode--teams:groups": [
    linked(teamsTable, { id: "id", columns: { "nocode--teams": { label: "libelle" } } }),
  ],
});
