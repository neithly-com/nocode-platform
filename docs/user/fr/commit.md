# Commiter et fusionner

Vos changements restent des brouillons tant que vous ne les commitez pas. Les commits et les fusions sont signés avec votre compte.

## Commiter vos changements

1. Ouvrez **Changements** et cochez ce qui entre dans le commit.
2. Dites ce que vous avez changé en quelques mots (un type comme `feat:` ou `fix:` seulement là où le projet en demande un), lisez les avertissements, puis validez.

![La fenêtre de commit](../images/fr/first-project-commit.webp)

> Après le commit, les vérifications tournent en arrière-plan et Dev est redéployé.

Si la branche a changé sous un brouillon, fusionnez-le d'abord dans l'éditeur.

## Les avertissements avant commit

La fenêtre signale un fichier nécessaire non coché, des erreurs TypeScript (dans chaque fichier coché, ouvert ou non), une [nouvelle version](workflows.md#versions) d'un workflow, et des données de Dev qui seraient perdues, changées ou refusées : cette dernière demande de cocher une case pour confirmer. Tant que les paquets ne sont pas installés (un brouillon change un `package.json`, ou la branche est en cours d'installation, ou l'a ratée), aucune erreur TypeScript n'est listée : les vérifications du commit les installent d'abord, puis vérifient le code. Si le serveur TypeScript s'est fermé après une longue pause, la fenêtre s'y reconnecte seule ; quand elle n'y arrive pas (le projet tient déjà trois sessions TypeScript, dans les onglets de n'importe qui, ou les paquets ne sont pas installés), le cadre sous le message dit pourquoi et propose **Réessayer**.

Elle signale aussi un secret possible : un fichier d'environnement qui donne une valeur à une clé ou à un mot de passe, une clé privée, un mot de passe dans une adresse, un mot de passe ou un jeton écrit en clair, un jeton signé (JWT), ou une clé d'un service connu (AWS, GitHub, Stripe, Slack, Google, Anthropic, OpenAI). Les tests, les exemples, les fichiers compose et les adresses de votre propre machine sont laissés de côté. L'avertissement donne le fichier et la ligne, jamais la valeur ; décochez le fichier, ou cochez la case pour valider quand même. Un fichier que le `.gitignore` du projet exclut, et qui n'est pas encore dans le dépôt, n'est jamais commité : abandonnez son brouillon.

## Lancer les tests

En haut de l'éditeur, **Activité** rassemble ce qui tourne ou a réussi sur la branche : vérifications, tests, paquets, migration de la base, déploiement de Dev. Ce qui échoue ou vous attend garde un badge.

La ligne des tests lance les tests de la branche. Ils portent sur ce qui est commité, pas sur les brouillons, sur une base vide créée pour l’exécution et supprimée ensuite.

Quand quelque chose échoue, « Voir le détail » s'ouvre sur l'étape en échec, où l'outil dit pourquoi il s'est arrêté.

Là où l'outil n'a pas de base à leur donner, des tests qui en ont besoin disent « Tests sans base » : cela ne met pas votre code en cause.

## Gérer les branches

Le menu des branches au-dessus des fichiers crée, télécharge (en zip, tant que le projet n'a pas de dépôt distant) et supprime des branches. La branche par défaut et celles des environnements ne se suppriment pas.

## Fusionner des branches

1. Dans le menu des branches, choisissez **Fusionner dans une autre branche…** puis la cible. La fenêtre propose la branche de Dev ; depuis celle-ci, celle de Staging ; sinon la branche par défaut.
2. Si les deux branches ont changé les mêmes fichiers, **Régler les conflits** : gardez un côté ou écrivez le texte. C'est enregistré en un commit.
3. Si les dernières vérifications de la branche ont échoué, ou si une migration ne s'applique pas, un bloc ambre le dit et le bouton devient **Fusionner quand même** : c'est un avertissement, la fusion reste à vous.
   Si les deux branches sont justes seules mais se contredisent une fois fusionnées (une extension qui en a besoin d'une que l'autre branche a retirée), un autre bloc ambre le dit, avec deux boutons : **Remettre** l'extension retirée, ou **Retirer aussi …**, qui amène d'abord la branche cible dans la vôtre, puis écrit le retrait. Les deux écrivent des brouillons sur votre branche : relisez-les dans l'éditeur et commitez-les. Si les deux branches ont changé les mêmes lignes, rien n'est écrit et vous réglez d'abord les conflits.
   Si la branche contient encore des marqueurs de conflit (une mise à jour d'extension qui a rencontré un de vos changements les laisse dans les fichiers, sous la forme `<<<<<<< Today` … `>>>>>>> Update of` suivi de l'extension et de sa version), un bloc rouge liste ces fichiers et la fusion est refusée : **Régler les conflits** ouvre le premier fichier sur cette branche. Les marqueurs casseraient le code de la cible.
4. Fusionnez. Pour la branche protégée d'un environnement, tapez le nom de l'environnement.

![La fenêtre de fusion, qui prévient pour une migration](../images/fr/commit-merge.webp)

Avec un dépôt distant, l'outil récupère d'abord les branches et pousse le résultat. Si une branche a bougé entre-temps, la fusion est refusée et vous vérifiez de nouveau.
