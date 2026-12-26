# Créer une extension

## 1. La commencer

Depuis le dépôt de l'outil :

```bash
pnpm neithly-studio extension init <folder> --id <owner>/<name>
```

`--model` dit de quoi vous partez :

| Modèle    | Donne                                                                      |
| --------- | -------------------------------------------------------------------------- |
| `screens` | Un écran, ses textes en deux langues et une route ; celui par défaut       |
| `nodes`   | Deux nœuds de l'éditeur, un réglage et leurs tests                         |
| `sign-in` | La connexion par email et mot de passe : sa table, ses routes et ses tests |

Le dossier a son `package.json` : lancez-y `npm install`, et votre éditeur complète ce que vous écrivez.

> `@neithly/sdk` et `neithly-studio` ne sont pas encore sur npm. En attendant, lancez `pnpm turbo run build --filter=@repo/cli --filter=@repo/extension-sdk` puis `node scripts/npm-packages.ts` dans le dépôt de l'outil, et donnez à `npm install` les deux fichiers écrits dans `npm-packages`.

## 2. Modifier sa route

Le modèle `screens` a `src/hello.route.ts`. Changez ce qu'elle répond :

```ts
import { route } from "@neithly/sdk";
import { z } from "zod";

export default route.get(
  "/<name>",
  { access: "public", summary: "Says hello", output: { text: z.string() } },
  () => ({ text: "Hello" }),
);
```

Le chemin figure aussi dans `permissions` de `extension.json` : changez les deux ensemble.

## 3. Construire et vérifier

`init` a écrit une icône grise provisoire dans `assets/icon.png` : remplacez-la par votre PNG de 256 × 256.

```bash
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

`check` dit ce qui manque avant de publier. Poussez-la ensuite sur un dépôt GitHub public et importez-la dans l'outil.

## Ensuite

- [Le SDK d'extension](../reference/extensions.md)
