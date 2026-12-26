import { z } from "zod";

import { nothing } from "./nothing";
import { service } from "./service";

/** Tells a person something, by SMS or push: `await notify.send({ to: person.id, text: "…" })`. */
export const notify = service(
  "Notifications",
  {
    send: {
      input: {
        /** The id of a person of the project: whoever answers finds their phone or their device. */
        to: z.string().min(1),
        text: z.string().min(1),
      },
      output: nothing,
    },
  },
  { name: "notify", nobody: "No one sends notifications in this project" },
);
