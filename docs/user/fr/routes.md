# Routes

Les routes d'un contrôleur se dessinent et se modifient dans l'éditeur. Choisissez une route dans la colonne à gauche du contrôleur.

## Nouvelle route

**Nouvelle route…** est dans le menu **+** de l'explorateur, dans le menu du clic droit d'un dossier, et sous la liste des routes d'un contrôleur. Depuis un dossier, la fenêtre demande d'abord le **Contrôleur** où va la route : celui que le module du dossier liste, ou à choisir quand il en liste plusieurs. **Nouveau contrôleur…** en crée un (un nom de fichier, un préfixe de chemin facultatif et un dossier) et le liste dans le module avec la route dedans ; il est déjà choisi quand le module n'en liste aucun. **Route avec workflow** reste dans la même fenêtre : on choisit un workflow qui existe (elle dit quelle route il a déjà, le cas échéant), puis la méthode, le chemin, la réponse et qui peut l'appeler ; la nouvelle route le lance aussi, et la première reste. **Nouveau workflow** crée le workflow dans la même fenêtre, avec sa route dans le contrôleur choisi plus haut. Elle demande ensuite ce qui répond :

| Choisir                 | Quand                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| **Route simple**        | Son propre code répond : elle liste, lit, ajoute, modifie ou supprime une ligne                          |
| **Route avec workflow** | Plusieurs étapes, une attente, des nouvelles tentatives, une reprise après un arrêt, des [runs](runs.md) |

Une route simple peut aussi être créée sous la forme des cinq routes d'une table d'un coup.

## Qui peut l'appeler

**Accès** vaut public, la clé de l'API, ou un utilisateur connecté (avec rôles) quand l'application a une connexion. Sans choix, la clé protège la route. Voir [Accès](access.md).

Les colonnes secrètes d'une table ne sont jamais lues ni écrites par ses routes, et une telle table ne peut pas être rendue publique.

## Réglages

L'onglet **Réglages** d'une route tient ce qui n'est pas son code : la méthode et le chemin, qui peut l'appeler, le statut de sa réponse, et la corbeille rouge qui la supprime. Chacun s'écrit dans le contrôleur.

Un chemin qui sort du contrôleur, change les `:paramètres` ou est déjà pris est refusé. Quand la classe du contrôleur protège ses routes, leur accès ne s'y change pas.

## Modifier une route

L'organigramme s'utilise comme [celui d'un workflow](visual-editor.md). Dans une route simple, **+** propose ce qui ne demande pas de run : des requêtes, l'appel d'une adresse, un workflow à lancer, du code, une condition, un choix selon une valeur, une boucle, la gestion d'une erreur et une transaction.

Ce que l'éditeur ne sait pas lire reste dans la [vue Code](code-view.md).

## Transactions

Un bloc **Transaction** garde toutes ses écritures, ou aucune. Ajoutez-le avec **+**, ou par un clic droit sur les blocs choisis puis **Mettre dans un bloc**.

![Une route avec une transaction, dessinée comme un bloc qui contient des blocs](../images/fr/routes-transaction.webp)

| Dans une transaction             | Règle                                             |
| -------------------------------- | ------------------------------------------------- |
| Requêtes                         | Écrites avec `tx`, la connexion de la transaction |
| Un bloc de code                  | C'est le vôtre : utilisez-y `tx`                  |
| Autre transaction, workflow      | Non proposés                                      |
| Glisser un bloc dedans ou dehors | Refusé : le bloc garderait la mauvaise connexion  |

Un bloc qui est la valeur d'un `return` est d'abord mis dans une variable, que la route renvoie ensuite, quand un geste le demande à part. Mettre le lancement d'un workflow dans une transaction est refusé, car il n'est pas annulé avec elle : placez-le après la transaction.
L'appel d'une méthode de service qui fait elle-même un appel HTTP est signalé aussi ; un appel que l'éditeur ne sait pas suivre, comme une méthode qui en appelle une autre, ne l'est pas.

## Documentation

L'onglet **Documentation** d'une route porte son résumé, sa description, ses entrées et ses réponses, avec un aperçu de ce que Swagger affiche. Tout cela est écrit dans le code (`@ApiOperation`, `@ApiQuery`, `@ApiParam`, `@ApiResponse`).

![L'onglet Documentation d'une route](../images/fr/routes-documentation.webp)

L'application les sert sur `/swagger` ; en [production](environments.md), seule la clé admin l'ouvre.
