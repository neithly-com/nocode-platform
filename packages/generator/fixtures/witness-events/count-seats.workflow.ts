import { workflow } from "@neithly-com/sdk";

import { say } from "./say";

export default workflow("Count the seats", { every: "minute" }, async ({ step }) => {
  await step("Count them", () => say(`counted ${new Date().toISOString().slice(0, 16)}`));
});
