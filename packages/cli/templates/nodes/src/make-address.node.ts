import { field, node } from "@neithly-com/sdk";
import { z } from "zod";

import { slugOf } from "./slug";

export default node(
  "Make an address from a title",
  {
    description: "Gives the end of the address of a page: letters, digits and dashes.",
    icon: "link",
    input: { title: field("Title", z.string().min(1)) },
    output: { slug: z.string() },
  },
  ({ input, settings }) => ({
    slug: slugOf(input.title).slice(0, settings.longest).replace(/-$/, ""),
  }),
);
