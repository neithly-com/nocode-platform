# Vue Code

Écrivez directement en TypeScript, avec les outils de votre projet.

## Complétion et erreurs

La complétion, les erreurs et la navigation marchent une fois les paquets de la branche installés, ce que l'outil fait de lui-même. Le panneau **Problèmes** rassemble ce qui ne va pas. Le linter du projet (oxlint) marque ses remarques environ une seconde après la dernière frappe ; survolez-en une pour appliquer son correctif. **Formater en enregistrant** : Ctrl S.

![La complétion dans la vue Code](../images/fr/code-view-completion.webp)

## Les réglages de l'éditeur

**Préférences** › **Éditeur** vaut dans ce navigateur, pour tous les projets (formater en enregistrant, erreurs du linter, coupure des lignes, taille et couleurs).

## Les fichiers Python

Les fichiers Python d'une application FastAPI sont colorés, et vérifiés par Pyright, que l'extension apporte. Il attend que la branche soit installée, et lit les autres fichiers Python tels que commités.

## Lien vers une ligne

Cliquez sur un numéro de ligne pour copier son lien ; Maj et un clic sur un autre numéro prend les lignes entre les deux. **Copier le lien de cette ligne** est aussi dans le menu du clic droit.

## Les routes d'un contrôleur

Un contrôleur dessine une route à la fois : choisissez-la dans la colonne de gauche. Voir [Routes](routes.md).

## Faire d'un dossier un module

Dans le menu d'un dossier, **En faire un module** écrit son module NestJS et l'ajoute au module au-dessus. Ses workflows, fonctions, événements et contrôleurs y passent. Une route qui utilise autre chose que les workflows reste où elle est. Il en va de même quand vous déplacez un fichier vers le dossier d'un autre module : le module de son nouveau dossier le liste, et celui qui le listait ne le liste plus.
