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
- Les enums, les index et les `unique` nommés d'un fichier de table prennent le même préfixe : `pgEnum("status", …)` s'appelle `basic_auth_status`. Avec `defineTable`, écrivez-le vous-même : `check` le demande.
- Le projet exporte chaque table sous un nom à elle, `export default` compris : `users` de Basic Auth est `basicAuthUsers` dans `@repo/db`. Votre code continue d'importer `users` depuis son fichier. Écrivez un `pgEnum` dans un fichier `*.table.ts` et exportez-le, sinon la migration ne le crée pas.
- Quand le projet a déjà une table de ce nom, la fenêtre le dit avant d'écrire quoi que ce soit : donnez-y un autre nom à la table de l'extension.
- Un nœud sans `category` est rangé sous le nom de l'extension.
- `settings` tient ses types de `neithly.d.ts`, un fichier à côté de `extension.ts` qui reste chez l'auteur : il n'est pas copié dans les projets.
- Une route écrite pour `user` demande toujours un utilisateur : ouverte à une clé à l'installation, elle répond 401.
- `settings` contient aussi ce qui est gardé dans une variable. Une variable absente, ou un secret plus court que demandé, fait échouer l'appel qui la lit.
- `access` vaut `public`, `key` ou `user`, jamais un rôle : vous ne pouvez pas connaître les rôles d'un projet. La personne qui installe l'extension peut en exiger un, route par route.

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

## Services du projet

Une extension demande au projet d'envoyer un e-mail ou de garder un fichier, sans savoir qui s'en charge. La personne qui l'installe choisit une fois pour toutes les extensions : une autre extension, ou son propre code.

> Une extension qui demande un service, ou qui y répond, a besoin de `"engines": { "neithly-studio": ">=2026.12.28" }`, et le nomme dans `permissions.asks` ou `permissions.answers`.

| Service  | Ce qu'il fait                                                                                            |
| -------- | -------------------------------------------------------------------------------------------------------- |
| `email`  | `send({ to, subject, text, html? })`                                                                     |
| `files`  | `save(chemin, contenu)`, `read(chemin)`, `link(chemin, { expires })` pour `7d` au plus, `remove(chemin)` |
| `notify` | `send({ to, text })`, par SMS ou notification : `to` est l'id d'une personne                             |
| `ai`     | `ask(question, { context, output })` : un texte, ou les champs de `output`                               |

```ts
// src/receipt.route.ts
import { email, files, route } from "@neithly-com/sdk";
import { z } from "zod";

import { pdfOf } from "./pdf";

export default route.post(
  "/orders/:id/receipt",
  { access: "key", body: { to: z.email() } },
  async ({ params, body }) => {
    await files.save(`receipts/${params.id}.pdf`, await pdfOf(params.id));
    const link = await files.link(`receipts/${params.id}.pdf`, { expires: "7d" });
    await email.send({ to: body.to, subject: "Your receipt", text: link });
    return { sent: true };
  },
);
```

- Quand personne ne répond, l'extension s'installe avec un avertissement, et chaque appel lève une erreur 503 de code `service_missing`. `email.available` le dit à l'avance, pour une extension qui peut s'en passer.
- Quand celui qui répond échoue, son erreur arrive dans votre code. Un appel qui se termine a réussi.
- Le projet autorise chaque service que votre extension demande, à l'ajout et quand une mise à jour en demande un de plus. Avant cet accord, un appel lève une erreur 503 de code `service_not_allowed`, et `available` vaut faux.
- Une extension ne voit que ses propres fichiers : deux d'entre elles peuvent garder `logo.png`. Dans le projet, `files` devient `projectFiles.of("acme--stripe")` : l'outil l'écrit, jamais vous.
- `files.read` lève une erreur 404, `file_missing`, pour un fichier absent. Un chemin ne contient pas de `..`.
- L'expéditeur d'un e-mail et le modèle qu'interroge `ai` sont le choix du projet.

Un fichier `*.answer.ts` répond à un service, avec toutes ses fonctions :

```ts
// src/smtp.answer.ts
import { email } from "@neithly-com/sdk";

import { transport } from "./transport";

export default email.answer({
  async send({ to, subject, text, html }, { settings }) {
    await transport(settings).sendMail({ from: settings.from, to, subject, text, html });
  },
});
```

| `answer` de | Fonctions, et ce que chacune reçoit                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `email`     | `send({ to, subject, text, html })`                                                                                                   |
| `files`     | `save({ path, content })`, `read({ path })` rend des octets ou `null`, `link({ path, seconds })` rend une adresse, `remove({ path })` |
| `notify`    | `send({ to, text })`                                                                                                                  |
| `ai`        | `ask({ question, context, output })` : `output` est un JSON Schema que la réponse doit suivre, ou rien pour un texte                  |

- Chaque fonction reçoit `settings`, `db` et `emit` après son entrée.
- Levez une erreur quand ce n'a pas pu être fait : ne rendez jamais la main comme si c'était le cas.
- Dans un projet, la même écriture va dans `src/email.answer.ts` de l'application, qui importe de `@repo/extension-sdk`.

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

`callRoute` et les autres prennent `answers` dans leur contexte, comme `[email.answer({ send })]` : sans lui, personne ne répond dans un test.

Le README du paquet, `packages/extension-sdk/README.md`, contient les exemples.
