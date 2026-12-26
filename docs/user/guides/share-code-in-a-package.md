# Share code in a package

A package holds code that several applications use.

## 1. Create the package

In the explorer, right-click the `packages` folder, choose **New file…** and type `money/package.json`: the folders are created. Do the same for `money/src/index.ts`, with your code.

```json
{
  "name": "@repo/money",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" }
}
```

## 2. Use it

In the `package.json` of each application, add `"@repo/money": "workspace:*"` to `dependencies`, then import `@repo/money`.

## 3. Commit

The package is installed by the commit: until then, an import of it is not counted as an error. The tool writes `pnpm-lock.yaml` again after the commit.

A package your code brings from npm goes in the same `dependencies`, with its version: [the Packages tab](add-a-package.md) adds it for you.

## Next

- [Projects](../projects.md)
