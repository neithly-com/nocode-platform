# L'éditeur

L'éditeur travaille sur une branche du projet. Vos changements sont des brouillons, gardés sur le serveur, jusqu'à ce que vous [commitiez](commit.md).

## S'y retrouver

L'explorateur montre le projet par ses **éléments** ou par ses fichiers. La fin du nom d'un fichier en fait un élément :

![L'éditeur : l'explorateur et un workflow ouvert](../images/fr/editor-overview.webp)

| Fichier        | Élément                                   | Vues                                     |
| -------------- | ----------------------------------------- | ---------------------------------------- |
| `.workflow.ts` | Workflow                                  | Organigramme, Pile, Code                 |
| `.function.ts` | Fonction partagée par plusieurs workflows | Organigramme, Pile (lecture seule), Code |
| `.event.ts`    | Événement                                 | Formulaire, Code                         |
| `.table.ts`    | Table de la base de données               | Formulaire, Code                         |

Clic droit sur un dossier ou un fichier pour créer, renommer, déplacer ou supprimer. Le nom d'une fonction devient `comme-ceci`. **Éléments**, sous les fichiers, les liste avec les brouillons ; un workflow à plusieurs versions est une ligne, la dernière. Cliquez sur le titre d'un groupe (Workflows, Fonctions…) pour le replier ou le déplier ; le choix est gardé pour le projet dans ce navigateur, et le groupe du fichier ouvert reste déplié.

TypeScript a besoin des paquets de la branche. L'éditeur les installe de lui-même quand vous ouvrez une branche qui n'en a pas : la barre d'état dit « Installation de la branche en cours… », et TypeScript démarre dès qu'elle est finie. Si l'installation échoue, la barre propose **Voir le journal** et **Réessayer** ; elle n'est pas relancée toute seule. Quelqu'un qui ne peut que lire ne lance jamais d'installation. Les paquets d'une branche que personne n'a ouverte depuis deux semaines sont retirés, et réinstallés quand on l'ouvre. Tant que la branche n'est pas installée, ou qu'un fichier non commité ajoute un paquet, l'import d'un paquet que TypeScript ne trouve pas n'est pas compté comme une erreur : les vérifications tranchent une fois les paquets là. Il en va de même pour un projet ou une application neufs avant leur premier commit : TypeScript lit le `tsconfig.json` commité, donc tant qu'il n'est qu'un brouillon, aucune erreur de ses fichiers n'est comptée ni soulignée. Le premier commit apporte les deux, et dès lors toutes les erreurs s'affichent.

## Dossiers

Supprimer un dossier supprime ses fichiers (200 au plus) dans vos changements : rien ne quitte la branche avant le commit. La fenêtre dit ce qu'il retire d'autres fichiers, ce qui s'en sert encore, et quelle application part avec lui. Un dossier qui contient des migrations ne peut pas être supprimé.

L'outil reconnaît une application au `package.json` de son dossier : supprimez ce fichier, et l'application n'est plus construite ni déployée depuis cette branche.

Git ne garde pas de dossier vide : l'outil ajoute un `.gitkeep` vide quand un commit supprime le dernier fichier d'un dossier, et le retire quand un fichier revient.

## Plusieurs personnes sur un fichier

Les brouillons d'une branche sont partagés par toutes les personnes qui modifient le projet.

- Votre prochain enregistrement n'écrase pas le sien : l'outil fusionne les deux textes, comme git.
- Seules les lignes changées par les deux sont des conflits, marqués dans le fichier. Réglez-les avant le commit.
- Si quelqu'un enregistre après votre dernier enregistrement, l'éditeur dit qui et quand. **Fusionner les deux** réunit les textes, et **Reprendre son brouillon** affiche le sien. **Garder mon texte…** montre d'abord les lignes qui disparaîtraient du sien, puis le remplace.

## Documentation

La documentation de votre projet, c'est son `README.md` et les fichiers Markdown de `docs/`.

**Nouvelle page**, à l'accueil de l'éditeur, en crée une dans `docs/`. Dans l'aperçu, un lien vers une autre page (`[Installer](setup.md)`) l'ouvre dans l'éditeur.

## Paquets

L'onglet **Paquets** de l'explorateur cherche sur npm en haut, et liste en bas, dans le bloc **Installés**, ce qu'installent chaque application, chaque paquet partagé et la racine du projet : la version affichée est celle que le verrou a résolue, et son infobulle dit ce qui était demandé et où. Tant que rien n'est tapé dans la recherche, le haut liste ce que npm classe comme le plus populaire pour les frameworks de vos applications (NestJS, React), sans ce que vous installez déjà, avec leurs téléchargements de la dernière semaine : c'est l'ordre de npm, pas une sélection de notre part. Chaque paquet montre un logo : npm n'en fournit pas, c'est donc l'image du compte GitHub qui possède le dépôt déclaré par le paquet (l'organisation de NestJS ou de React, la photo de l'auteur pour un paquet tenu par une seule personne), chargée par l'outil pour que votre navigateur n'interroge aucun autre site. Un paquet sans dépôt sur GitHub, ou quand GitHub ne répond pas, garde son carton. Le bloc **Installés** se replie et se redimensionne comme **Éléments**, et chacun de ses groupes (la racine du projet, chaque application) se replie avec le chevron à droite de son nom. Un paquet installé sous un autre nom (un alias comme `"native": "npm:typescript@^7"`, écrit dans le manifeste ou dans un catalogue) ouvre la page du vrai paquet et garde son alias visible, et le mettre à jour ou le retirer garde l'alias (le manifeste dit alors `"native": "npm:typescript@7.0.3"`) ; son nom est lu dans le verrou et le manifeste, jamais dans une liste. Un paquet qui ne vient pas de npm (un dossier, un lien, une adresse git) le dit au lieu d'afficher une page. La colonne d'informations d'un paquet donne sa version, sa licence, la date de sa création et celle de sa dernière publication, puis dessine ses téléchargements de l'année comme le fait npm : une courbe avec un point par semaine, les dates de la semaine au-dessus et son total à côté (la dernière semaine au repos, la semaine sous le pointeur quand on survole la courbe), puis liste ses collaborateurs avec leur image, les dix premiers et « et n autres » au-delà. L'image d'un collaborateur est celle que Gravatar a pour son adresse : l'outil la demande, donc votre navigateur n'appelle aucun autre site et aucune adresse n'est affichée ; sans image, ce sont ses initiales. Les chiffres viennent du service public de npm, par l'outil ; avec un registre privé ou quand npm ne répond pas, elle dit « Pas encore de données. ». Cliquez sur un paquet pour le lire là où se trouve le code : son lisez-moi, ses versions, ses dépendances et ce qu'il faut surveiller (une licence qui demande de partager le code qui l'utilise, une version très récente ou dépréciée, un nom proche d'un paquet populaire). Quand le registre ne garde aucun Lisez-moi pour un paquet (comme pour `next`, `vite` ou `prisma`), l'outil le lit dans l'archive de cette version, et un paquet qui n'en a pas le dit. Le Lisez-moi s'affiche comme sur npm, avec ses badges et ses logos ; les images viennent de leur propre site et se chargent sans lui dire quelle page les demande.

![L'onglet Paquets, avec un paquet ouvert à côté des paquets installés](../images/fr/packages-page.webp)

Son onglet **Versions** est une liste groupée par version majeure, avec une recherche et une case pour voir les préversions. Chaque ligne dit sa date et l'ampleur du saut, et marque la version installée. La ligne d'une version propose **Passer à** elle, ou **Revenir à** elle si elle est plus ancienne (après une question) ; comme les boutons du bas, elle n'ajoute qu'un brouillon à vos **Changements**. Appuyez sur une ligne pour l'ouvrir : elle dit ce que cette version change dans les dépendances par rapport à celle installée, le script qu'elle lance à l'installation, si elle est dépréciée, et renvoie aux releases de son dépôt, car npm ne donne pas de notes de version. Comme les boutons du bas, changer de version n'ajoute qu'un brouillon à vos **Changements**.

Son onglet **Dépendances** liste, sous forme de tableaux, ce que npm installe avec le paquet, ce que le projet doit fournir lui-même (dépendances attendues, les facultatives à part) avec la version que le projet a, et un état. Appuyez sur un nom pour ouvrir ce paquet (un bouton ramène en arrière) ; une dépendance attendue qui manque au projet a un bouton **Ajouter**, qui ajoute un brouillon comme les autres.

En bas, **Installer dans** choisit l'application, puis **Ajouter** (ou **Mettre à jour**, **Retirer**) ajoute la modification à vos **Changements** sous forme de brouillons (package.json, le verrou et la décision sur le script d'installation) : rien n'est commité tant que vous ne les commitez pas, tous ensemble, et **Annuler ce changement** les abandonne tous. Pendant que le changement tourne, le bouton devient un rond et dit ce qu'il fait (**Ajout dans apps/bot…**), la page du paquet porte une étiquette « installation en cours », sa ligne du bloc **Installés** a un rond aussi (un paquet qu'on ajoute y a sa ligne tout de suite), et une barre qui défile court sous les boutons : elle montre que le travail continue, jamais où il en est, car npm ne le dit pas. Au bout de 20 secondes, la phrase dit que ça continue et que vous pouvez quitter la page. En cas d'échec, **Réessayer** renvoie le même changement. Le paquet est proposé dans le code tout de suite. Un paquet qui lance un script à son installation reste bloqué : rien ne s'exécute à l'installation, et seul un admin peut l'autoriser dans l'outil (une branche poussée depuis un Git extérieur n'est pas contrôlée). Avant d'ajouter une version qui a une faille critique connue (elle propose alors la version suivante sans faille), ou de retirer un paquet que des fichiers importent encore, la page demande confirmation. Un admin peut cocher **Autoriser son script d'installation** en ajoutant un paquet qui en a un. Il peut aussi le faire plus tard sur un paquet déjà à cette version (le bouton **Mettre à jour** l'applique). Si vous annulez le second de deux changements, le premier reste. Un paquet ajouté puis retiré avant tout commit ne laisse rien à valider : les brouillons sont abandonnés et la page dit que les fichiers sont revenus comme à la dernière validation. Un lecteur ne peut pas modifier les paquets, ni personne sur une branche protégée. L'onglet **Sécurité** d'un paquet résume les failles connues de la version affichée (un compte par gravité, ou « Non vérifié » quand le registre n'a pas répondu, jamais « sûr » par défaut), liste chaque faille avec son avis et un bouton **Passer à** vers la plus proche version plus récente sans faille connue, puis le script d'installation, la dépréciation et la licence.

## Abandonner un brouillon

**Abandonner le brouillon** (dans le panneau, ou **Abandonner ce changement** dans Changements) remet un fichier comme la branche l'a. Pour un fichier que seuls vos brouillons ajoutent, comme un workflow que vous venez de créer, cela retire aussi des autres fichiers ce que sa création y a écrit : son import, sa route, sa place dans un module. Ce que vous y avez écrit vous-même reste.
