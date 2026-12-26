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

> `@neithly-com/sdk` et `neithly-studio` ne sont pas encore sur npm. En attendant, lancez `pnpm turbo run build --filter=@repo/cli --filter=@repo/extension-sdk` puis `node scripts/npm-packages.ts` dans le dépôt de l'outil, et donnez à `npm install` les deux fichiers écrits dans `npm-packages`.

## 2. Modifier sa route

Le modèle `screens` a `src/hello.route.ts`. Changez ce qu'elle répond :

```ts
import { route } from "@neithly-com/sdk";
import { z } from "zod";

export default route.get(
  "/<name>",
  { access: "public", summary: "Says hello", output: { text: z.string() } },
  () => ({ text: "Hello" }),
);
```

Le chemin figure aussi dans `permissions` de `extension.json` : changez les deux ensemble.

## 3. Construire et vérifier

`init` a écrit une icône grise provisoire dans `assets/icon.png` : remplacez-la par la vôtre. L'outil l'affiche sur la carte et la page de votre extension, et affiche la bannière en haut de la page. Nommez-les dans `extension.json`, relativement à son dossier :

```json
{ "icon": "assets/icon.svg", "banner": "assets/banner.png" }
```

- **Icône** (obligatoire) : un SVG carré, ou un PNG de 256 × 256, de 100 Ko au plus.
- **Bannière** (facultative) : un PNG, JPEG ou WebP de 1280 × 320, de 500 Ko au plus.
- Un SVG est un simple dessin : un script, un document embarqué (`<foreignObject>`, `<iframe>`), un gestionnaire d'événement (`onload`…), un lien animé ou toute adresse hors du fichier (sauf `#id` et les images `data:`) est refusé par `check`, et l'outil n'affiche jamais un tel fichier. Exportez-le en SVG simple.

Une image que l'outil ne peut pas afficher est laissée de côté : la carte garde la marque de son type.

```bash
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

`check` dit ce qui manque avant de publier. Poussez-la ensuite sur un dépôt GitHub public et importez-la dans l'outil.

## Ensuite

- [Le SDK d'extension](../reference/extensions.md)
