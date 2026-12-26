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

> `@neithly-com/sdk` and `neithly-studio` are not on npm yet. Until they are, run `pnpm turbo run build --filter=@repo/cli --filter=@repo/extension-sdk` then `node scripts/npm-packages.ts` in the repository of the tool, and give `npm install` the two files it writes in `npm-packages`.

## 2. Change its route

The model `screens` has `src/hello.route.ts`. Change what it answers:

```ts
import { route } from "@neithly-com/sdk";
import { z } from "zod";

export default route.get(
  "/<name>",
  { access: "public", summary: "Says hello", output: { text: z.string() } },
  () => ({ text: "Hello" }),
);
```

The path is also listed in `permissions` of `extension.json`: change both together.

## 3. Build and check

`init` wrote a grey placeholder icon at `assets/icon.png`: replace it with your own. The tool shows it on the card and the page of your extension, and shows the banner at the top of the page. Name them in `extension.json`, relative to its folder:

```json
{ "icon": "assets/icon.svg", "banner": "assets/banner.png" }
```

- **Icon** (required): a square SVG, or a 256 × 256 PNG, at most 100 KB.
- **Banner** (optional): a 1280 × 320 PNG, JPEG or WebP, at most 500 KB.
- A SVG is plain drawing: a script, an embedded document (`<foreignObject>`, `<iframe>`), an event handler (`onload`…), an animated link, or any address outside the file (except `#id` and `data:` images) is refused by `check`, and the tool never shows such a file. Export it as a plain SVG.

An image the tool may not show is left out: the card keeps the mark of its type.

```bash
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

`check` says what is missing before you publish. Then push it to a public GitHub repository and import it in the tool.

### When a version drops or renames something

The tool renames nothing in the projects of others. Before an update, it lists the tables, columns, variables and settings the new version no longer has, beside what your changelog says of them. So write a `CHANGELOG.md` (or the file `docs.changelog` names), one heading by version, and name each of them as code:

```md
## 2.0.0 - 2026-12-26

- The table `users` is now `accounts`: rename it, the rows are kept.
- `BASIC_AUTH_TOKEN_TTL` is replaced by `BASIC_AUTH_SESSION_LENGTH`, same value in seconds.
```

`check` compares your extension with its version before, in the history of git, and refuses a name that is gone and that your changelog does not explain. It needs the whole history: `check` says when a shallow clone holds no version before.

## Next

- [Extension SDK](../reference/extensions.md)
