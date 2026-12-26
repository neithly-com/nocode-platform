import { route } from "@neithly/sdk";
import { z } from "zod";

export default route.get(
  "/my-extension",
  { access: "public", summary: "Says hello", output: { text: z.string() } },
  () => ({ text: "Hello" }),
);
