# Les commandes

## Dans votre projet

| Commande                             | Fait                                                               |
| ------------------------------------ | ------------------------------------------------------------------ |
| `pnpm bootstrap`                     | Écrit les fichiers `.env`, démarre PostgreSQL et Valkey, migre     |
| `pnpm dev`                           | Lance les applications, redémarrées à chaque changement            |
| `pnpm infra:up`                      | Démarre PostgreSQL et Valkey                                       |
| `pnpm infra:down`                    | Les arrête                                                         |
| `pnpm db:seed`                       | Écrit les données d'exemple tant que les tables sont vides         |
| `pnpm db:seed --reset`               | Vide d'abord toutes les tables. Jamais en production               |
| `pnpm --filter @repo/db db:generate` | Écrit la migration d'un changement de tables                       |
| `pnpm --filter @repo/db db:migrate`  | Applique les migrations                                            |
| `pnpm format`                        | Met le code en forme                                               |
| `pnpm format:check`                  | Vérifie la mise en forme                                           |
| `pnpm lint`                          | Analyse les scripts racine ; `pnpm turbo run lint` analyse tout    |
| `pnpm typecheck`                     | Vérifie les types racine ; `pnpm turbo run typecheck` vérifie tout |
| `pnpm turbo run test`                | Lance les tests                                                    |

## Depuis le dépôt de l'outil

`--root <dossier>` désigne votre projet.

| Commande                                                          | Fait                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm neithly-studio check`                                       | Liste les problèmes du code                                                             |
| `pnpm neithly-studio check --env <nom>`                           | Compare le code avec un environnement en marche                                         |
| `pnpm neithly-studio extension init <folder> --id <owner>/<name>` | Commence une extension ; `--model screens`, `nodes` ou `sign-in` choisit de quoi partir |
| `pnpm neithly-studio extension build <folder>`                    | Écrit les plans d'une extension                                                         |
| `pnpm neithly-studio extension check <folder>`                    | Dit ce qui manque avant de la publier                                                   |
