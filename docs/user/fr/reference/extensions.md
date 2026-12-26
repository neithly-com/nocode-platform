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
| `field(nom, schéma)`                              | `@neithly-com/sdk`       | Un champ d'un nœud, et son nom                                                          |
| `table(nom, colonnes)`                            | `@neithly-com/sdk/table` | `defineTable`                                                                           |
| `secret(colonne)`                                 | `@neithly-com/sdk/table` | `privateColumn`                                                                         |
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

- Le handler reçoit `body`, `query`, `params`, `headers`, `request`, `user`, `settings`, `db` et `error`. Celui d'un nœud reçoit `input`, `caller`, `settings` et `db`.
- `throw error(statut, message, { code })` répond `{ message, code }`. Sans `code`, c'est celui du statut : `not_found`.
- Ce que rend la route est vérifié et réduit à `output`. `status` change son statut, 200 sinon.
- `return reply(statut, corps, en-têtes)` répond avec un autre statut, de 200 à 399, ou avec des en-têtes. Son corps est lui aussi réduit à `output`.
- `errors` liste les statuts qu'elle lève, pour le document OpenAPI.
- `table("users", …)` s'appelle `basic_auth_users` dans le projet : le nom de l'extension est ajouté devant à l'installation. `permissions.tables` donne le nom entier.
- Un nœud sans `category` est rangé sous le nom de l'extension.
- `settings` tient ses types de `neithly.d.ts`, un fichier à côté de `extension.ts` qui reste chez l'auteur : il n'est pas copié dans les projets.
- Une route écrite pour `user` demande toujours un utilisateur : ouverte à une clé à l'installation, elle répond 401.
- `settings` contient aussi ce qui est gardé dans une variable. Une variable absente, ou un secret plus court que demandé, fait échouer l'appel qui la lit.
- `access` vaut `public`, `key` ou `user`, jamais un rôle : vous ne pouvez pas connaître les rôles d'un projet. La personne qui installe l'extension peut en exiger un, route par route.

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

`callRoute` et les autres prennent `answers` dans leur contexte, comme `[email.answer({ send })]` : sans lui, personne ne répond dans un test.

Le README du paquet, `packages/extension-sdk/README.md`, contient les exemples.
