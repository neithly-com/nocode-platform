// An extension that asks services of the project (ADR 0104), which check-project adds to an
// application: it keeps files itself, and the code of the project is to send the e-mails.
import { email, files, route } from "@neithly-com/sdk";
import { z } from "zod";

export default route.post(
  "/letters",
  { access: "public", body: { to: z.email(), text: z.string() } },
  async ({ body }) => {
    await files.save(`${body.to}.txt`, body.text);
    const link = await files.link(`${body.to}.txt`, { expires: "1h" });
    if (body.text === "send") await email.send({ to: body.to, subject: "A letter", text: link });
    return { link };
  },
);
