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

<<<<<<< HEAD
Chaque API sert sa documentation OpenAPI sur `/swagger` ; en production, seule la clé admin l'ouvre ([environnements](environments.md)). Dans l'éditeur, l'onglet **Documentation** d'une route montre ce que sa méthode en dit (`@ApiOperation`, `@ApiQuery`, `@ApiParam`, `@ApiResponse`), à côté d'un aperçu de ce que Swagger affiche ; son résumé, sa description, ses entrées et ses réponses s'y écrivent, la description en Markdown avec la barre de la documentation d'un workflow. **Nouvelle route…** demande d'abord si la route est _simple_ (son propre code répond : elle liste, lit, ajoute, modifie ou supprime une ligne, ou les cinq routes d'une table ; l'_Accès_ est public, la clé de l'API ou un utilisateur connecté (avec rôles) quand l'application a une connexion, et vaut aussi pour les cinq routes ; sans choix, la clé de l'API protège la route ; les colonnes secrètes d'une table ne sont jamais lues ni écrites par ses routes, une requête n'écrit que les autres colonnes, et rendre publique une telle table est refusé) ou _avec un workflow_ (plusieurs étapes, reprise après un arrêt, attente, nouvelles tentatives, historique des runs), ce qui ouvre la création d'un workflow. L'organigramme d'une route est celui d'un workflow : une partie ouvre le même tiroir, Maj et un clic en choisissent plusieurs, un clic droit les met dans un bloc, un glisser les déplace et Ctrl Z reprend le dernier changement. Dans une route simple, le **+** de l'organigramme est le menu d'un workflow, sans ce qui demande un run durable (une pause, une attente, un événement envoyé, un verrou, une étape de fonction, un nœud, un groupe) : il ajoute un bloc (lire des lignes, lire, compter, additionner, ajouter, ajouter ou mettre à jour, modifier ou supprimer une ligne, lancer un workflow, appeler une adresse, un bloc de code, une condition, une boucle ou une transaction) ; une transaction est `this.db.transaction(async (tx) => { … })`, dessinée comme un bloc qui contient des blocs, et ce qu'on y met est écrit avec `tx` (ni transaction ni lancement de workflow n'y sont proposés ; un bloc de code ajouté là est le vôtre : utilisez-y `tx`). Le clic droit **Mettre dans un bloc** propose une Transaction autour des blocs choisis et écrit leurs requêtes avec `tx`, et sortir la transaction les remet sur `this.db` ; un glisser qui ferait entrer un bloc dans une transaction ou l'en ferait sortir est refusé, car le bloc garderait la mauvaise connexion ; un bloc choisi ouvre dans le tiroir le formulaire de sa requête, comme dans un workflow (table, conditions, ordre, limite, nom, sans reprises ni délais), et s'y supprime. L'onglet **Réglages** d'une route tient ce qui n'est pas son code : sa méthode et son chemin, qui peut l'appeler (public, la clé de l'API ou un utilisateur connecté avec rôles), le statut de sa réponse, et la corbeille rouge qui supprime la route. Chacun s'écrit dans le contrôleur (la garde et `@HttpCode` au-dessus de la méthode, le verbe et le chemin dans son décorateur) ; un chemin qui sort du contrôleur, change les `:paramètres` ou est déjà pris est refusé, de même qu'une route sous une garde de sa classe. Un bloc qui est la valeur d'un `return` (`return await this.workflows.run(…)`) est d'abord mis dans une variable, que la route renvoie ensuite, quand un geste comme un glisser le demande à part ; le lancement d'un workflow est refusé dans une transaction, car il n'est pas annulé avec elle. Ce que l'éditeur ne sait pas lire reste dans la vue Code.
=======

Chaque API sert sa documentation OpenAPI sur `/swagger` ; en production, seule la clé admin l'ouvre ([environnements](environments.md)). Voir [Routes](routes.md).

> > > > > > > origin/dev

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
