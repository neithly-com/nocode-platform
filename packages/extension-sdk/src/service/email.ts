import { z } from "zod";

import { nothing } from "./nothing";
import { service } from "./service";

/**
 * Sends an e-mail through whoever the project chose:
 * `await email.send({ to: "ada@example.com", subject: "Your receipt", text: "Thank you." })`. The
 * sender's address is theirs to say.
 */
export const email = service(
  "E-mails",
  {
    send: {
      input: {
        to: z.email(),
        /** On one line: a second one would be read as a header of the e-mail. */
        subject: z.string().regex(/^[^\r\n]+$/, "one line of text"),
        text: z.string().min(1),
        /** The same message as a page; those who cannot show it read `text`. */
        html: z.string().min(1).optional(),
      },
      output: nothing,
    },
  },
  { name: "email", nobody: "No one sends e-mails in this project" },
);
