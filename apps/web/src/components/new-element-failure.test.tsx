import { useState } from "react";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { useFailure } from "#src/components/new-element-dialog";

// A refusal of « Create » is about the folder it was sent for (staging, 26 Dec: "The constructor of
// HealthController does not receive Workflows" stayed red after another folder was chosen).
function Window() {
  const [folder, setFolder] = useState("apps/api/src/health");
  const [failure, setFailure] = useFailure([folder]);
  return (
    <>
      <button onClick={() => setFailure("The constructor does not receive Workflows")}>send</button>
      <button onClick={() => setFolder("apps/api/src/workflows")}>other folder</button>
      <button onClick={() => setFolder("apps/api/src/health")}>back</button>
      <p role="alert">{failure}</p>
    </>
  );
}

test("a refusal is said until the folder it was sent for changes", async () => {
  await render(<Window />);
  await page.getByRole("button", { name: "send" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("The constructor does not receive Workflows");
  await page.getByRole("button", { name: "other folder" }).click();
  await expect.element(page.getByRole("alert")).toBeEmptyDOMElement();
  // Back where it was refused, it is not said again: it is computed again on the next « Create ».
  await page.getByRole("button", { name: "back" }).click();
  await expect.element(page.getByRole("alert")).toBeEmptyDOMElement();
});
