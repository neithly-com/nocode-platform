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

### Quand une version retire ou renomme quelque chose

L'outil ne renomme rien dans les projets des autres. Avant une mise à jour, il liste les tables, les colonnes, les variables et les réglages que la nouvelle version n'a plus, à côté de ce que votre journal des versions en dit. Écrivez donc un `CHANGELOG.md` (ou le fichier que nomme `docs.changelog`), un titre par version, et nommez chacun d'eux comme du code :

```md
## 2.0.0 - 2026-12-26

- The table `users` is now `accounts`: rename it, the rows are kept.
- `BASIC_AUTH_TOKEN_TTL` is replaced by `BASIC_AUTH_SESSION_LENGTH`, same value in seconds.
```

`check` compare votre extension à sa version précédente, dans l'historique de git, et refuse un nom disparu que votre journal n'explique pas. Il lui faut tout l'historique : `check` le dit quand un clone partiel ne contient pas la version précédente.

## Ensuite

- [Le SDK d'extension](../reference/extensions.md)
