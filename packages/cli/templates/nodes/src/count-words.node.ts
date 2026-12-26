import { field, node } from "@neithly-com/sdk";
import { z } from "zod";

export default node(
  "Count the words of a text",
  {
    description: "Gives the number of words, and the minutes it takes to read them.",
    icon: "book-open",
    input: {
      text: field("Text", z.string()),
      perMinute: field("Words read in a minute", z.number().int().positive().default(230)),
    },
    output: { words: z.number(), minutes: z.number() },
  },
  ({ input }) => {
    const words = input.text.split(/\s+/).filter(Boolean).length;
    return { words, minutes: Math.ceil(words / input.perMinute) };
  },
);
