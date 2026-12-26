# @neithly-com/sdk

What an extension of [Neithly Studio](https://github.com/neithly-com/neithly-studio) is written with:
routes, nodes of the workflow editor, tables, sign-in and settings, in TypeScript.

```bash
npx neithly-studio extension init my-extension --id <owner>/my-extension --model sign-in
```

```ts
// src/hello.route.ts
import { route } from "@neithly-com/sdk";
import { z } from "zod";

export default route.get(
  "/hello/:name",
  { access: "public", output: { text: z.string() }, limit: "60/min" },
  ({ params }) => ({ text: `Hello ${params.name}` }),
);
```

| Import                           | What it has                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `@neithly-com/sdk`               | `defineExtension`, `route`, `node`, `field`, `toggle`…                                                                             |
| `@neithly-com/sdk/table`         | `table` and `secret` for tables of its own; `users`, `tableType` and `column` to work on those of the project; needs `drizzle-orm` |
| `@neithly-com/sdk/table/testing` | `testTables`: tables that stand for those of a project                                                                             |
| `@neithly-com/sdk/testing`       | `callRoute`, `authenticate`, `callHook`                                                                                            |

[Guide](https://github.com/neithly-com/neithly-studio/blob/main/docs/user/reference/extensions.md).
MIT license, for this package alone: Neithly Studio has its own.
