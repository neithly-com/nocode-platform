# Créer une extension

## 1. La commencer

Depuis le dépôt de l'outil :

```bash
pnpm neithly-studio extension init <folder> --id <owner>/<name>
```

## 2. Modifier sa route

`init` y a écrit `src/hello.route.ts`. Changez ce qu'elle répond :

```ts
import { defineRoute } from "@repo/extension-sdk";

export default defineRoute({
  method: "GET",
  path: "/<name>",
  summary: "Says hello",
  access: "public",
  handle: () => ({ status: 200, body: { text: "Hello" } }),
});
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
