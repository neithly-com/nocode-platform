# Travailler soi-même sur le code

Un projet est un monorepo TypeScript comme un autre. L'outil le lit, et n'a jamais besoin d'être
celui qui l'a écrit.

## Le lancer

Il vous faut Node 26, pnpm 12 et Docker.

```bash
pnpm install
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` écrit les fichiers `.env`, démarre PostgreSQL et Valkey dans Docker et applique les
migrations ; relancez-le quand vous voulez, il garde ce qui existe. Les autres jours, `pnpm infra:up`
puis `pnpm dev` suffisent.

PostgreSQL utilise le port 5432 et Valkey le 6379 : lancez `pnpm infra:down` dans un projet avant
d'en démarrer un autre.

Chaque API sert sa documentation OpenAPI sur `/swagger` ; en production, seule la clé admin l'ouvre ([environnements](environments.md)). Voir [Routes](routes.md).

## Où sont les choses

| Dossier             | Contenu                                                          |
| ------------------- | ---------------------------------------------------------------- |
| `apps/<app>`        | Les applications : un dossier par module, avec ses workflows     |
| `packages/db`       | Les tables (`src/tables`), leurs migrations, les données de base |
| `packages/workflow` | Le moteur de workflows                                           |
| `packages/<module>` | Ce que plusieurs API partagent                                   |

## Conventions

L'outil reconnaît un élément à la fin du nom de son fichier : `.workflow.ts`, `.function.ts`,
`.event.ts`, `.table.ts`. Un workflow, une fonction ou un événement doit aussi être déclaré dans un
`*.module.ts`, et une table exportée par `packages/db/src/schema.ts`. L'éditeur le fait pour ce
qu'il crée, et le panneau Problèmes signale ce qui manque.

### Une colonne privée

Une colonne qui garde un secret (un hash de mot de passe, un jeton) s'enveloppe dans
`privateColumn`, importé de `@repo/db` (`../private-column` dans `packages/db` ; un module le prend dans `@repo/extension-sdk`) :

```ts
password_hash: privateColumn(text().notNull()),
```

La page Base de données la masque par défaut. Un lecteur de l'outil n'en reçoit jamais le contenu. (Le hash du mot de passe de Basic Auth est protégé plus fort : voir **Colonnes secrètes d'un module** plus bas.) Pour les autres, et pour vos propres routes, c'est un réglage d'affichage, pas une protection : la colonne reste lue, écrite et exportée comme les autres (une route de l'API décide qui la voit). Dans la vue formulaire d'une table, l'option **Privée** écrit ou retire le `privateColumn(…)` à votre place.

### Colonnes secrètes d'un module

Un module peut nommer les colonnes de ses tables que personne ne lit par l'outil, quel que soit son rôle : la page Base de données, l'API de l'outil, la ligne qu'une écriture renvoie et le MCP ne les donnent jamais, et un tri ou un filtre dessus est refusé. Le hash du mot de passe de Basic Auth en est une. Le manifeste les dit, par le fichier de la table et la clé de chaque colonne (`"secretColumns": { "src/users.table.ts": ["passwordHash"] }`), et le verrou du projet les garde : un projet qui a ajouté le module avant cette règle est protégé sans le rajouter. Vos propres routes et workflows lisent toujours la colonne : seul l'outil en est écarté.
