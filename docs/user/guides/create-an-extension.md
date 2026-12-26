# Create an extension

## 1. Start it

From the repository of the tool:

```bash
pnpm neithly-studio extension init <folder> --id <owner>/<name>
```

`--model` says what you start from:

| Model     | Gives                                                             |
| --------- | ----------------------------------------------------------------- |
| `screens` | A screen, its texts in two languages and a route; the default one |
| `nodes`   | Two nodes of the editor, a setting and their tests                |
| `sign-in` | Sign-in with an email and a password: its table, routes and tests |

The folder has its `package.json`: `npm install` there, and your editor completes what you write.

> `@neithly/sdk` and `neithly-studio` are not on npm yet. Until they are, run `pnpm turbo run build --filter=@repo/cli --filter=@repo/extension-sdk` then `node scripts/npm-packages.ts` in the repository of the tool, and give `npm install` the two files it writes in `npm-packages`.

## 2. Change its route

The model `screens` has `src/hello.route.ts`. Change what it answers:

```ts
import { route } from "@neithly/sdk";
import { z } from "zod";

export default route.get(
  "/<name>",
  { access: "public", summary: "Says hello", output: { text: z.string() } },
  () => ({ text: "Hello" }),
);
```

The path is also listed in `permissions` of `extension.json`: change both together.

## 3. Build and check

`init` wrote a grey placeholder icon at `assets/icon.png`: replace it with your own 256 × 256 PNG.

```bash
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

`check` says what is missing before you publish. Then push it to a public GitHub repository and import it in the tool.

## Next

- [Extension SDK](../reference/extensions.md)
