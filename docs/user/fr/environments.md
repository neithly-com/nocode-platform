# Environnements

| Environnement  | Où il tourne               | Branche   | Qui le déploie           |
| -------------- | -------------------------- | --------- | ------------------------ |
| **Local**      | Votre machine              | `dev`     | Vous, avec `pnpm dev`    |
| **Dev**        | Le serveur de l'outil      | `dev`     | L'outil, à chaque commit |
| **Staging**    | L'hébergeur de votre choix | `staging` | Vous                     |
| **Production** | L'hébergeur de votre choix | `main`    | Vous                     |

## Local

Local est le projet sur votre ordinateur. Il tourne dans l'[application de bureau](installation.md#lapplication-de-bureau) uniquement ; dans un navigateur, son environnement est grisé. Dans l'application, une pastille de la barre du haut dit quand Local n'est pas relié.

1. Ouvrez l'éditeur du projet dans l'application. La première fois, choisissez le dossier de votre clone (clonez le remote, ou téléchargez le code).
2. Sur le tableau de bord de Local, **Démarrer Local**.

L'application lance alors `pnpm install` et `pnpm bootstrap` dans un clone neuf, démarre la base si le projet en a une (Docker doit tourner), lance `pnpm dev` et relie la console avec la clé de `apps/api/.env`. Rien n'est collé.

| À savoir            | Règle                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| Arrêt               | **Arrêter Local**, ou quittez l'application. Les conteneurs de la base restent actifs                    |
| Vie privée          | La console lit Local directement : ni la clé ni les données ne passent par le serveur de l'outil         |
| Plusieurs personnes | Chacune lance son propre Local, avec sa propre clé                                                       |
| Modifier le code    | Dans l'outil, VS Code ou tout IDE : les mêmes fichiers. Commitez avec git et poussez ; l'outil le montre |

## Dev

L'outil construit la branche `dev` et fait tourner chaque API avec une base de données à elle. La page de Dev donne le commit déployé, l'état de chaque application et ses journaux. Un dépôt importé sans branche `dev` n'a encore rien à déployer : l'accueil de l'éditeur le dit, et **Créer la branche dev** la fait depuis la branche par défaut.

| À savoir              | Règle                                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build en échec        | Le code précédent continue de tourner. La carte montre la ligne d'erreur ; **Voir le détail** ouvre le journal, aussi quand le commit qui tourne a échoué à ses vérifications |
| Mémoire               | 1 Go par API au plus. Au-delà, l'API est relancée. Une étape qui remplit la mémoire trois fois de suite échoue                                                                |
| Adresse               | Aucune : appelez-la avec le mode test de l'éditeur. **Documentation**, sur la page de l'API, montre ses routes                                                                |
| Appels de l'extérieur | Déployez-la en [Staging](environments.md#staging-et-production)                                                                                                               |
| Données               | Des données de test, que vous pouvez remettre à zéro                                                                                                                          |
| Plusieurs personnes   | Un seul Dev par projet, partagé : ce que l'une déploie, les autres le voient. Pour essayer seul·e, utilisez votre Local                                                       |

Dev continue de répondre avec le code d'avant un déploiement en échec. La vue d'ensemble du projet le dit en orange, **Déploiement en échec**, avec le commit qu'il fait tourner et celui qui a échoué, au lieu de « Répond ». Il en va de même pour une application dont la base ou la file d'attente est coupée : elle répond à son API d'administration avec ce qu'elle garde en mémoire, donc l'outil lit aussi son `/health`, et dit que l'application est en échec en nommant la dépendance coupée.

### Variables de Dev

Le code qui lit une variable à lui, comme `CARRIER_URL`, la reçoit de **Variables**, dans les réglages
de Dev. La carte dit ce que le code attend et ce qui manque. **Enregistrer** redéploie Dev avec les nouvelles valeurs.

Une valeur n'est plus jamais affichée : remplacez-la ou retirez-la. L'outil génère lui-même certaines
variables (`API_KEY`, `DATABASE_URL`, les secrets des modules) et refuse celles qu'il pose. Staging et
Production reçoivent les leurs de votre hébergeur.

### Repartir d'une base vide

Dans les réglages de Dev, **Remettre à zéro** vide sa base : les lignes des tables, les runs et les
événements. Les tables et le code ne changent pas, et les données de test du projet sont réécrites. Un
environnement protégé ne se remet pas à zéro.

### Quand une migration bloque Dev

| L'outil dit                                                     | Que faire                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Migration refusée**                                           | L'outil ne sait pas si une colonne a été renommée, ou supprimée puis créée. Répondez, puis **Écrire la migration**                                                                                                                                                                                                                                                                 |
| **Migrations en conflit**                                       | Deux branches fusionnées ont changé la même chose dans les tables. **Réparer les migrations** les met l'une après l'autre, dans un commit : leur SQL ne change pas                                                                                                                                                                                                                 |
| **La migration supprimerait les tables du moteur de workflows** | Un changement (push, fusion, fichier retiré) a retiré `@repo/workflow/tables` de `packages/db/src/schema.ts`. L'outil n'écrit jamais cette migration : Dev garde la version qui tourne, avec ses runs et ses workflows. Remettez l'export. Pour retirer le moteur volontairement, écrivez la migration avec `drizzle-kit generate` sur votre machine et commitez-la avec le schéma |
| Le déploiement a échoué à **Migrations de la base**             | Les lignes de Dev refusent une migration. Réparez-les et redéployez, ou choisissez **Retirer cette migration…** : l'outil la supprime de la branche, avec celles d'après. Dev n'en a appliqué aucune, donc ses données ne changent pas. Remettez d'abord la table comme elle était, sinon la migration suivante échoue aussi                                                       |

Une migration qu'un autre environnement a pu appliquer n'est jamais retirée.

On y arrive de deux endroits. Dans la fenêtre qui fusionne une branche dans celle de Dev, un avertissement dit que Dev refuserait la migration, avec **Corriger la migration** à côté de **Fusionner quand même**. Et quand le dernier déploiement de Dev s'est arrêté sur une migration que les lignes refusent, un bandeau en haut des pages du projet le dit, avec le même bouton.

**Corriger la migration** est la page qui répond à un refus des lignes. Elle essaie les migrations que Dev n'a pas appliquées sur ses propres lignes, dans une transaction toujours annulée : rien ne change dans Dev. Elle liste d'un coup toutes les colonnes que Dev refuserait : une colonne obligatoire ajoutée à des lignes sans valeur, une clé étrangère que des lignes ne respectent pas, un type que les valeurs ne peuvent pas devenir, une colonne unique que des lignes enfreignent déjà. Elle verrouille les tables de Dev quelques secondes au plus, et dit que Dev est occupé si elle n'y arrive pas. Pour chaque colonne, vous choisissez :

- **Donner une valeur** : non proposé pour une colonne obligatoire qui est aussi une relation : aucune valeur ne désigne une ligne, il reste les deux choix ci-dessous. Les lignes qui existent la prennent, saisie selon le type de la colonne (une date, un nombre, un oui ou non, une valeur d'une liste). Elle s'écrit dans le SQL de la migration, et la colonne ne garde aucune valeur par défaut. Staging et Production jouent le même SQL sur leurs propres lignes.
- **Rendre facultative** : la colonne accepte une valeur vide. Sur une clé étrangère, les lignes qui ne désignent rien sont mises à vide : la page dit combien perdent leur valeur, et ce n'est jamais le choix pris pour vous.
- **Annuler ce changement** : la colonne redevient comme la dernière version que Dev a fait tourner l'avait, ou disparaît si Dev ne l'a jamais eue. Les autres changements de sa table restent.

Une colonne qui doit être unique, ou un groupe de colonnes, alors que des lignes portent déjà la même valeur, est une ligne de plus du tableau, et seulement s'il y a de telles lignes. Elle dit combien de lignes partagent leur valeur avec une autre ligne, comparées comme le fait l'index (sans tenir compte des majuscules quand l'unicité les ignore ; une valeur vide n'est partagée avec aucune), et n'affiche jamais une valeur : ce peut être l'e-mail d'un client. **Voir les lignes** ouvre la table dans la base de données de Dev, réduite à ces lignes, qu'il y en ait 2 ou 430. La seule correction est **Annuler ce changement** : l'outil ne choisit jamais quelle ligne reste. Corrigez les lignes, puis ajoutez de nouveau l'unicité. Le lien demande un projet dont l'API est de révision 29 ou plus ; un projet plus ancien garde le nombre, sans lien, jusqu'à la mise à jour de son code. Ajouter une extension ne contrôle aucune ligne : les doublons se rencontrent ici, quand la migration est essayée.

![La page qui corrige une migration : la colonne que Dev refuserait et quoi en faire](../images/fr/environments-fix-the-migration.webp)

**Annuler la migration** remet chaque table comme cette version l'avait et retire les migrations que Dev n'a pas appliquées. Ouverte depuis la fenêtre de fusion, rien n'est appliqué avant la fusion : les choix s'écrivent sur la branche que vous fusionnez, dans un commit, et l'outil réécrit la migration. Ouverte depuis le bandeau d'un Dev bloqué, la branche est celle que Dev exécute : l'enregistrement y écrit les corrections et Dev se redéploie seul. Une migration écrite à la main, ou qui contient une instruction qu'une transaction ne peut pas contenir, n'est pas essayée : la page le dit et n'exécute rien.

Tant qu'une migration manque, Dev garde le code précédent : le nouveau code chercherait des tables ou
des colonnes que sa base n'a pas. Le tableau de bord de Dev le dit, et **Déployer quand même** fait
tourner le nouveau code malgré tout.

## Staging et Production

L'outil ne les héberge pas : il les lit. Pour en ajouter un :

1. Déployez la branche chez l'hébergeur de votre choix. Chaque API a besoin de son propre PostgreSQL et de son Valkey (ou partage ceux du projet) et des variables de son `.env.example`. Sans le Dockerfile du projet, réglez aussi `NODE_ENV=production`, qui ferme ce qui sert au développement.
2. Donnez à toutes les API de l'environnement la même `ADMIN_API_KEY` : une valeur aléatoire de 32 caractères ou plus (`openssl rand -hex 32`).
3. Dans l'outil, créez l'environnement, avec l'adresse de chaque application et cette clé. Les connexions sont testées avant l'enregistrement.

> Gardez la clé d'admin comme le mot de passe de la base de données : qui l'a lit les données, et peut donner n'importe quel [rôle](access.md#les-rôles).

En production, la documentation d'une API (`/swagger`, `/swagger-json`, `/swagger-yaml`) ne répond qu'à la clé admin ; tout autre appel apprend que la page n'existe pas. L'outil lit les routes de l'environnement avec cette clé. Pour l'ouvrir à tous, pour une API publique, posez `API_DOCS=on`. Une API générée avant cela répond encore à tout le monde, et l'outil la lit toujours. Les anciennes API la servent sur `/docs`, que les nouvelles redirigent pendant une version.

| À savoir                    | Règle                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Déploiement                 | Rien ne le fait à votre place. Quand la branche avance, la page de surveillance dit que le commit qui tourne n'est pas sa tête. Seul Dev la suit seul |
| **Protégé**                 | Sa branche est en lecture seule dans l'éditeur. Agir sur ses runs, ou en retirer une application, demande de taper son nom                            |
| Réservé aux administrateurs | Retirer la protection, changer la branche d'un environnement protégé, et tout ce que lit la Production (adresses, clé, applications)                  |
| Deux fois la même adresse   | Les réglages le disent : les deux environnements liraient les mêmes données                                                                           |
| Changer une adresse         | L'outil redemande la clé : une clé ne part que vers l'adresse pour laquelle elle a été donnée                                                         |

### Une application que l'outil n'atteint pas

Une application peut tourner là où l'outil ne l'atteint pas : une API interne, comme les
notifications de l'équipe, sur un autre serveur, sans adresse publique. Dans les réglages de
l'environnement, désactivez **Connectée à l'outil** pour elle, et donnez son adresse.

L'outil ne lui envoie alors rien : ni test de connexion, ni clé, ni erreur. Elle n'a pas de console. Réactivez l'interrupteur pour lui rendre sa console : son adresse demande alors la clé de l'environnement.

Dev est déployé par l'outil, sur son propre serveur : ses applications sont toujours connectées.

## Quand un environnement ne répond pas

Quand aucune application d'un environnement ne répond, chacune de ses pages montre une seule carte sous son titre.

| État             | Ce qu'il veut dire                               | Sur la carte                             |
| ---------------- | ------------------------------------------------ | ---------------------------------------- |
| En déploiement   | Le code de Dev est en cours de déploiement       | Les pages se remplissent quand il répond |
| Hors ligne       | L'outil n'arrive pas à joindre l'application     | **Réessayer**, et le déploiement de Dev  |
| Illisible        | L'application répond, mais l'outil ne la lit pas | Les réglages, ou le déploiement de Dev   |
| Sans application | Aucune application n'est reliée, ou déployée     | Les réglages, ou l'éditeur               |

Avec des sites web seuls, qui n'ont pas d'API, une page qui lit les API le dit à la place. En Local,
une clé refusée ne se corrige pas dans les réglages : l'application de bureau la donne, sur le tableau
de bord. En Staging et en Production, que vous hébergez vous-même, la carte sans application demande de
relier l'adresse et la clé d'admin de la vôtre, avec un bouton **Guide**.

Sous un état hors ligne ou illisible, la carte donne la cause :

| Cause             | Regardez                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Pas de réponse    | L'adresse, le pare-feu, si l'application tourne                                                |
| Clé refusée       | `ADMIN_API_KEY` diffère entre l'application et l'outil                                         |
| Admin fermée      | L'application n'a pas d'`ADMIN_API_KEY`                                                        |
| Adresse bloquée   | `ENVIRONMENT_ADDRESSES` de l'outil l'interdit                                                  |
| Autre application | Deux adresses sont inversées                                                                   |
| Version ancienne  | [Mettez à jour le code de l'outil](branches.md#mettre-à-jour-le-code-de-loutil) dans le projet |
