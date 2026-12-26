# Éditeur visuel

Dessinez un workflow en organigramme ou en pile. Les deux se lisent dans le code et s'y écrivent : l'outil ne change que les lignes concernées, et garde vos commentaires et votre mise en forme.

## Les vues

Un workflow s'ouvre dans son organigramme, jusqu'à ce que vous choisissiez une autre vue. Un code sans forme visuelle s'affiche comme un nœud **Code**, gardé tel quel. Son tiroir est un éditeur TypeScript qui signale les erreurs avant que rien ne soit écrit.

![L'organigramme d'un workflow avec une condition et une attente](../images/fr/visual-editor-flowchart.webp)

Les fonctions ont les mêmes vues, en lecture seule : choisissez une étape par son nom dans la colonne de gauche. Une partie ouvre sa ligne dans la [vue Code](code-view.md). Les contrôleurs s'y modifient aussi : voir [Routes](routes.md).

## Modifier un nœud

- **Cliquez** sur un nœud pour ouvrir son tiroir, **clic droit** pour **Ouvrir**, **Renommer**, **Voir dans le code** ou **Supprimer**.
- Une marque rouge ou orange signale une erreur ou un avertissement ; la barre du haut compte ceux de toute la branche, et certains ont un bouton qui les corrige.
- Renommer une étape la renomme partout où elle est lue (les valeurs, les conditions, la liste d'un **Pour chaque**, le retour). Changer la **Table** d'une étape nommée d'après sa table la renomme aussi ; un nom que vous avez écrit vous-même ne bouge pas.
- Une étape dans un **Pour chaque** peut lire l'élément courant de la boucle, avec l'entrée et les étapes précédentes.
- Une étape a un champ **Documentation**, gardé en commentaires `//` au-dessus d'elle dans le code.

![Un nœud et son tiroir](../images/fr/visual-editor-drawer.webp)

Quand une modification est refusée, l'outil dit pourquoi : le plus souvent un nom déjà pris, une valeur utilisée plus bas, ou du code qui n'existe que dans la vue Code.

## Déplacer des nœuds

- **Clic droit** sur un nœud, puis **Mettre dans un bloc**, pour l'entourer d'une nouvelle Transaction, d'un Essayer ou d'un Groupe.
- Pour plusieurs nœuds : cliquez sur le premier, puis sur le dernier avec la touche Maj, et faites un clic droit sur l'un d'eux. Ils doivent se suivre.
- **Sortir de save** place un nœud juste après son bloc. **Retirer le bloc, garder les étapes** enlève une Transaction, un Essayer ou un Groupe sans ce qu'il contient.
- **Glissez** un nœud après un court appui, dans l'organigramme ou la pile : un trait montre où il ira. Un trait rouge dit qu'il ne peut pas aller là, avec la raison à côté : souvent, un autre nœud utilise son résultat, et les deux se déplacent ensemble. Échap abandonne.
- **Ctrl Z** annule la dernière modification, **Ctrl Maj Z** la refait.

## Les valeurs

Une valeur d'un pas est de trois sortes :

| Sorte           | Ce que vous donnez                 |
| --------------- | ---------------------------------- |
| **Référence**   | Un nom que le code a à cet endroit |
| **Valeur fixe** | Un texte, un nombre…               |
| **Expression**  | Du code qui calcule la valeur      |

Dans la liste des références, les noms d'un autre type que celui attendu viennent en dernier, grisés. Un champ de l'entrée qui ne peut pas aller dans le champ demandé (un texte simple pour une colonne date, l'entrée entière pour un texte) est refusé par une phrase, qu'il soit choisi ou tapé ; un jour ou une date et heure va dans une colonne date tel quel.

Dans une **Expression**, la liste propose aussi les noms d'un paquet installé dans le projet (avec son nom à côté) et de ses propres fichiers. En choisir un écrit le nom dans l'expression et sa ligne `import` en tête du fichier, avec la valeur.

## Les conditions

La condition d'un **Si** a deux côtés, **Formulaire** et **En code**.

- Le formulaire liste des comparaisons reliées par _et_ ou _ou_.
- _Est égal à_ avec **Rien (null)** à droite se lit _est vide_ dans le titre du nœud, et une ligne sous la comparaison le dit tant que le côté droit n'est pas donné.
- Un Si neuf n'a pas de condition : il est toujours vrai.
- Les groupes s'imbriquent sur trois niveaux au plus. Glissez la poignée d'une condition ou d'un groupe pour le déplacer.
- Le reste (un appel, une somme) reste **En code**.

## Les pas de base de données

Le tiroir commence par la **Table**.

- **Où** : _et_ ou _ou_ se choisit une fois par niveau, dans **Reliées par**. Les groupes s'imbriquent sur trois niveaux.
- **Insérer une ligne** : un bloc rouge liste les colonnes obligatoires que la ligne ne donne pas encore, car la base refuse la ligne sans elles. L'étape porte une marque rouge qui les nomme toutes. **Ajouter ces valeurs** met chacune dans le formulaire, en lisant le champ d'entrée du même nom s'il y en a un ; une colonne sans tel champ est écrite `undefined`, et le code ne compile pas tant que vous n'avez pas choisi sa valeur.
- **Agréger une colonne** donne la **Somme**, la **Moyenne**, le **Minimum** ou le **Maximum** d'une colonne de nombres.
- **Ajouter une colonne calculée** : **Avancé** prend une expression (`prenom || ' ' || nom`, `total_cents * 2`) avec `+ - * / %`, `||`, `lower`, `upper`, `concat`, `coalesce`, `length`, `abs`, `round`, `year`, `month`, `day`, `days_between` et `add_days`.

## Les pas d'extension

Un pas qui lance un nœud d'une extension a le nom et l'icône de ce nœud. Son tiroir est un **Formulaire** de ce que le nœud demande, avec **Obligatoire** à côté des champs à donner ; **Code** montre l'appel à la place.

## Ce qui lance un workflow

L'onglet **Réglages** le montre, sous **Lancé par** : **Requête HTTP**, **Événement** ou
**Planifié**. Changer de
sorte de départ réécrit l'entrée du workflow et ajoute sa route (`POST /<nom>`) ou la retire : on vous
le demande d'abord quand une route ou une entrée se perd. Un départ écrit autrement se change dans la
vue **Code**.
