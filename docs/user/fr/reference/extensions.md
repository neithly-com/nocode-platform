# Le SDK d'extension

Ce avec quoi on écrit une extension : `@neithly-com/sdk`, sous licence MIT (`@repo/extension-sdk` est le même, sous le nom qu'il a dans un projet). Seul `extension.ts` est obligatoire ; chaque contribution est dans un fichier reconnu à la fin de son nom, et exportée par défaut.

## Contributions

| Fonction          | Fichier         | Ajoute                                                                                                                                                    |
| ----------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineExtension` | `extension.ts`  | L'extension : `id`, `name`, `version`                                                                                                                     |
| `defineRoute`     | `*.route.ts`    | Une route                                                                                                                                                 |
| `defineProvider`  | `*.provider.ts` | Une façon de connecter les gens (`kind: "auth"`), le rôle d'une personne (`kind: "roles"`), ou un service prêté aux autres extensions (`kind: "service"`) |
| `defineNode`      | `*.node.ts`     | Un nœud de l'éditeur                                                                                                                                      |
| `defineTable`     | `*.table.ts`    | Une table                                                                                                                                                 |
| `defineHook`      | `*.hook.ts`     | Du code branché sur une prise                                                                                                                             |
| `defineCheck`     | `*.check.ts`    | Un contrôle des règles que l'extension garde dans le projet, lancé avec les contrôles du projet et montré avec ses problèmes                              |
| `privateColumn`   |                 | Une colonne que la console cache par défaut                                                                                                               |

## Paquets npm

Les `dependencies` de votre `package.json` sont les paquets dont votre code a besoin dans un projet : `"nodemailer": "^7.0.0"`. `build` les écrit dans les plans, et l'installation les ajoute au projet, qui garde sa version d'un paquet qu'il a déjà. Écrivez les versions `^7.0.0`, `~7.1.0` ou `7.1.2`. Ce que vous êtes seul à utiliser, le SDK compris, reste dans `devDependencies`.

## Réglages demandés à l'installation

| Fonction                            | Demande                                      |
| ----------------------------------- | -------------------------------------------- |
| `setting.boolean()`                 | Oui ou non. Peut changer les fichiers copiés |
| `setting.choice([...])`             | Un choix dans une liste. Pareil              |
| `setting.string({ env })`           | Un texte, dans la variable `env`             |
| `setting.number({ env })`           | Un nombre, dans la variable `env`            |
| `setting.secret({ env, generate })` | Un secret, dans la variable `env`            |

`target(kind)`, dans `include`, ne copie des fichiers que dans les applications de ce type.

## Champs d'une route

| Champ        | Effet                                                       |
| ------------ | ----------------------------------------------------------- |
| `method`     | `GET`, `POST`, `PUT`, `PATCH` ou `DELETE`                   |
| `path`       | Le chemin, qui commence par `/`                             |
| `summary`    | Une ligne, affichée dans la console et le document OpenAPI  |
| `access`     | `public`, `key`, `user` ou `{ role }`                       |
| `input`      | Schémas Zod de `body`, `query`, `params`, `headers`         |
| `output`     | Le corps de chaque réponse par statut                       |
| `rateLimit`  | `{ requests, seconds }` par adresse d'appelant, puis un 429 |
| `enabled`    | Ne monte la route que si les réglages le disent             |
| `middleware` | Exécutés dans l'ordre avant `handle`                        |
| `handle`     | Répond `{ status, body, headers }`                          |

## Fonctions courtes

La même extension, avec des fonctions qui disent d'abord leur nom et donnent les types à l'éditeur. Elles font ce que font les fonctions ci-dessus, qui marchent toujours.

> Une extension qui s'en sert demande `"engines": { "neithly-studio": ">=2026.12.26" }` dans `extension.json` : un Neithly Studio plus ancien ne les a pas.

| Fonction                                          | Importée de              | Pareil que                                                                              |
| ------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------- |
| `route.get`, `.post`, `.put`, `.patch`, `.delete` | `@neithly-com/sdk`       | `defineRoute`                                                                           |
| `node(nom, options, handler)`                     | `@neithly-com/sdk`       | `defineNode`                                                                            |
| `signIn(nom, handler)`                            | `@neithly-com/sdk`       | `defineProvider({ kind: "auth" })` : qui appelle, ou `null`                             |
| `hook.beforeRequest`, `.personCreated`            | `@neithly-com/sdk`       | `defineHook` sur `api.request@1`, `api.person-created@1`                                |
| `hook.nestModule(module)`                         | `@neithly-com/sdk`       | `defineHook` sur `nestjs.imports@1`                                                     |
| `check(nom, handler)`                             | `@neithly-com/sdk`       | `defineCheck` : le handler dit chaque défaut avec `problem(fichier, message, chemin?)`  |
| `field(nom, schéma)`                              | `@neithly-com/sdk`       | Un champ d'un nœud, et son nom                                                          |
| `table(nom, colonnes)`                            | `@neithly-com/sdk/table` | `defineTable`                                                                           |
| `secret(colonne)`                                 | `@neithly-com/sdk/table` | `privateColumn`                                                                         |
| `event(nom, contenu)`                             | `@neithly-com/sdk`       | Un événement, dans un fichier `*.event.ts` : voir plus bas                              |
| `toggle(nom)`, `choice(nom, [...])`               | `@neithly-com/sdk`       | `setting.boolean`, `setting.choice`                                                     |
| `text(nom)`, `number(nom)`, `generated(nom)`      | `@neithly-com/sdk`       | `setting.string`, `setting.number`, `setting.secret` ; la variable est nommée pour vous |

```ts
import { error, route } from "@neithly-com/sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { orders } from "./orders.table";

export default route.get(
  "/orders/:id",
  { access: "user", output: { id: z.string(), total: z.number() }, errors: [404], limit: "60/min" },
  async ({ params, db }) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, params.id));
    if (!order) throw error(404, "No such order");
    return order;
  },
);
```

- Le handler reçoit `body`, `query`, `params`, `headers`, `request`, `user`, `settings`, `db` et `error`. Celui d'un nœud reçoit `input`, `caller`, `settings` et `db`. Tous deux reçoivent `emit`.
- `throw error(statut, message, { code })` répond `{ statusCode, error, message, code }`, la forme des erreurs du projet plus un `code` qui reste quand le message change. Sans `code`, c'est celui du statut : `not_found`. Les refus de l'outil en ont un aussi : `invalid_input` (400, avec `issues`), `sign_in_required`, `api_key_required` (401), `role_required` (403), `too_many_requests` (429).
- Les routes d'une extension suivent le projet : sous son préfixe global (`/api/orders` quand le projet sert tout sous `/api`), derrière les gardes et les intercepteurs qu'il a donnés à toutes ses routes, et listées à leur vraie adresse dans le document de l'API. Une garde du projet lit qui laisse entrer une route sur son handler : `Reflect.getMetadata(EXTENSION_ROUTE, context.getHandler())` (de `@repo/extension-sdk/nestjs`) donne `{ extension, method, path, access }`. Une garde ou un intercepteur limité à la requête (`Scope.REQUEST`) empêche l'application de démarrer quand une extension a des routes. Les pipes et les filtres du projet ne s'y appliquent pas.
- Ce que rend la route est vérifié et réduit à `output`. `status` change son statut, 200 sinon.
- `return reply(statut, corps, en-têtes)` répond avec un autre statut, de 200 à 399, ou avec des en-têtes. Son corps est lui aussi réduit à `output`.
- `errors` liste les statuts qu'elle lève, pour le document OpenAPI.
- Une extension peut être ajoutée avec une adresse de base (`/billing`) : toutes ses routes répondent dessous, après le préfixe du projet, et une mise à jour la garde. Une route sur `/` répond à l'adresse de base elle-même.
- `table("users", …)` s'appelle `basic_auth_users` dans le projet : le nom de l'extension est ajouté devant à l'installation. `permissions.tables` donne le nom entier.
- Un nœud sans `category` est rangé sous le nom de l'extension.
- `settings` tient ses types de `neithly.d.ts`, un fichier à côté de `extension.ts` qui reste chez l'auteur : il n'est pas copié dans les projets.
- Une route écrite pour `user` demande toujours un utilisateur : ouverte à une clé à l'installation, elle répond 401.
- `settings` contient aussi ce qui est gardé dans une variable. Une variable absente, ou un secret plus court que demandé, fait échouer l'appel qui la lit.

## Tables du projet

Une extension peut travailler sur des tables que le projet a déjà, comme ses clients, plutôt que sur une table à elle. Elle demande des colonnes sous ses propres noms :

```ts
// people.ts
import { column, users } from "@neithly-com/sdk/table";
import { boolean, text } from "drizzle-orm/pg-core";

export const people = users.with({
  email: column("E-mail", text(), { unique: true, ignoreCase: true }),
  blocked: column("Blocked account", boolean(), { optional: true }),
});
```

- La personne qui ajoute l'extension dit quelle table contient les utilisateurs, et quelle colonne répond à chaque demande. Une colonne ou une table qui manque peut être créée à ce moment-là.
- Une nouvelle colonne est toujours facultative dans la base : la table peut avoir des lignes. Une valeur peut donc être `null`.
- `people.find(db, { email })`, `people.list(db, { where, limit })` et `people.update(db, id, values)` lisent et écrivent avec vos noms. `people.has("blocked")` dit si une colonne facultative a été associée.
- `people.link()` est la colonne d'une table à vous qui désigne une personne : ses lignes partent avec la personne.
- `tableType("Groups", { unique: true, columns: { … } })`, seul dans `groups.type.ts`, apporte un type à vous. `unique: false` permet à plusieurs tables de l'avoir.
- Les réponses sont dans `packages/db/src/table-types.ts` du projet. Retirer l'extension les enlève et laisse les colonnes.

## Événements

Une extension envoie des événements, et les workflows du projet démarrent dessus ou les attendent.

```ts
// src/payment-received.event.ts
import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
```

```ts
// src/webhook.route.ts
import { route } from "@neithly-com/sdk";
import { z } from "zod";

import paymentReceived from "./payment-received.event";

export default route.post(
  "/webhook",
  { access: "public", body: { orderId: z.string(), amount: z.number() } },
  async ({ body, emit }) => {
    await emit(paymentReceived, body);
    return { received: true };
  },
);
```

> Elle demande `"engines": { "neithly-studio": ">=2026.12.27" }`, et liste ses événements dans `permissions.events` : `["payment-received"]`.

- L'événement porte le nom de son fichier : `acme--stripe.payment-received` dans le projet. Son texte peut changer à tout moment.
- Le fichier dit tout le contenu de l'événement, et n'importe aucun autre fichier de l'extension, ni un paquet du projet. Il fait 50 Ko au plus.
- `emit` rend la main une fois l'événement enregistré, et lève une erreur s'il n'a pas pu l'être : envoyez-le en dernier, pour que l'appelant réessaie. Chaque appel lance les workflows une fois de plus.
- Dans une étape d'un workflow, l'événement d'un nœud est enregistré avec cette étape.
- Son contenu est gardé dans la base du projet : envoyez un identifiant plutôt qu'une fiche entière.
- Un événement ne change jamais d'une façon qui casse les workflows qui s'en servent. On peut ajouter un champ facultatif. Un champ retiré, renommé, d'un autre type ou devenu obligatoire est un nouvel événement, dans un nouveau fichier : sinon la mise à jour est refusée.
- Un événement que la nouvelle version n'envoie plus reste dans le projet, dans le dossier `kept/` du paquet, tant qu'un fichier de l'application s'en sert.
- L'application a besoin du moteur de workflows : l'installation le dit quand elle ne l'a pas.

Le code du projet l'importe depuis la liste de ses extensions :

```ts
import { stripePaymentReceivedEvent } from "#src/extensions";
```

## Fournisseurs, services et la personne qui appelle

`signIn` dit comment les gens se connectent. Son nom est montré à qui installe l'extension, et le plan le garde en minuscules, `email-and-password` :

```ts
import { signIn } from "@neithly-com/sdk";

export default signIn("Email and password", async ({ request, settings, db }) => {
  // L'utilisateur sous la forme { id, roles? }, ou null si la requête n'est pas pour cette connexion.
  return request.headers.authorization === settings.token ? { id: "u1" } : null;
});
```

`roles(nom, handler)`, de la même forme, dit quel rôle a une personne (cœur Permissions seulement) ; `ref` et `set`, en options, répondent aux deux autres demandes de l'application.

`hook.beforeRequest` et `hook.personCreated` prennent une option avant le handler, `{ order: "first" | "last" }`, et `hook.nestModule(module, { order })` après le module. `check("Rules point to existing roles", async ({ read, list, problem }) => { … })` lit le projet et dit chaque défaut avec `problem`.

- `kind: "roles"` dit quel rôle a une personne (`roleOf`, et `setRole` pour en donner un). L'extension Permissions est celle qui le fait.
- `kind: "service"` prête un objet aux autres extensions, sous la clé de son dossier (`neithly-com--profiles`). Une extension le lit avec `context.use("neithly-com--profiles")`, et seulement si elle a déclaré cette extension dans `requires` ou `integrates`.
- `context.use` ne rend `undefined` que pour une extension qui n'est pas installée. Pour une extension installée mais non déclarée, ou dont le service a échoué, il lève une erreur, et l'application ne démarre pas tant qu'un service déclaré ne peut pas être construit : un droit ne s'ouvre jamais par une panne.
- `context.caller` est la personne qui a appelé la route qui a lancé l'exécution (`id` et `role`), en lecture seule. Il est vide pour un événement, une planification ou une exécution reprise.

## Contrôles d'une extension

Un fichier `*.check.ts` exporte `defineCheck({ name, run })`. `run` reçoit le projet, qu'il peut seulement lire (`read(path)` et `list(prefix)` depuis la racine), et rend les problèmes qu'il trouve : `{ file, path?, message }`. L'outil ne l'exécute jamais. Les contrôles d'une branche le font, avec le code du projet et un temps limité, et les problèmes apparaissent dans la liste des problèmes du projet avec les autres.

## Prises

| `at`                   | Ce que ça fait                                                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.request@1`        | Une fonction avant chaque requête : elle peut répondre à la place de la route                                                                                                                                                                 |
| `nestjs.imports@1`     | Importe un module NestJS dans l'application                                                                                                                                                                                                   |
| `api.roles@1`          | Le rôle d'une personne : le fournisseur `roles` que les gardes interrogent                                                                                                                                                                    |
| `api.services@1`       | Un service prêté aux autres extensions : le fournisseur `service`                                                                                                                                                                             |
| `api.person-created@1` | Appelée quand l'application fait une personne, y compris après une suppression : effacer ce que l'extension gardait sous cet id, pour qu'une personne refaite ne reprenne rien. Si elle échoue, la personne n'est pas faite et l'appel échoue |
| `api.simulation@1`     | Répond à la simulation de Dev : pour un rôle, des profils et éventuellement une personne, dit ce qu'ils pourraient faire, avec les règles de l'extension ; elle lit, n'écrit jamais                                                           |

## Tester

| Fonction, dans `@neithly-com/sdk/testing`  | Appelle                                     |
| ------------------------------------------ | ------------------------------------------- |
| `callRoute(route, request, context)`       | Une route, avec ses contrôles, sans serveur |
| `authenticate(provider, headers, context)` | Un fournisseur : qui appelle                |
| `callHook(hook, request, context)`         | Une prise sur `api.request@1`               |
| `testExtension(extension, options)`        | Les routes d'une extension entière          |

Le README du paquet, `packages/extension-sdk/README.md`, contient les exemples.
