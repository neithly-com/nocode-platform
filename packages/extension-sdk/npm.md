# @neithly/sdk

What an extension of [Neithly Studio](https://github.com/neithly-com/neithly-studio) is written with:
routes, nodes of the workflow editor, tables, sign-in and settings, in TypeScript.

```bash
npx neithly-studio extension init my-extension --id <owner>/my-extension --model sign-in
```

```ts
// src/hello.route.ts
import { route } from "@neithly/sdk";
import { z } from "zod";

export default route.get(
  "/hello/:name",
  { access: "public", output: { text: z.string() }, limit: "60/min" },
  ({ params }) => ({ text: `Hello ${params.name}` }),
);
```

| Import                 | What it has                                            |
| ---------------------- | ------------------------------------------------------ |
| `@neithly/sdk`         | `defineExtension`, `route`, `node`, `field`, `toggle`… |
| `@neithly/sdk/table`   | `table` and `secret`; needs `drizzle-orm`              |
| `@neithly/sdk/testing` | `callRoute`, `authenticate`, `callHook`                |

[Guide](https://github.com/neithly-com/neithly-studio/blob/main/docs/user/reference/extensions.md).
MIT license, for this package alone: Neithly Studio has its own.
