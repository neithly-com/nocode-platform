# Extensions

Une extension apprend quelque chose à l'outil : un autre genre d'application (FastAPI), ou du code à ajouter à vos applications. Elle s'installe une fois pour toute l'instance, et chaque projet peut s'en servir.

## Les extensions de votre instance

**Extensions**, en bas de la barre latérale, montre chacune en carte ; une carte ouvre la page de l'extension (documentation, versions, applications qui l'utilisent, retrait).

![Les extensions installées](../images/fr/extensions-installed.webp)

L'outil n'en contient aucune : NestJS et Vite sont les siens. Les extensions officielles sont dans `neithly-com/neithly-studio-extensions`.

## Installer depuis le catalogue

**Découvrir** liste le registre public `neithly-com/neithly-studio-registry`. Cherchez par un mot, ou par qui se porte garant (officielle, vérifiée, communautaire).

1. Ouvrez une extension pour lire ce qu'elle demande (tables, routes, variables, adresses).
2. Choisissez **Installer**. L'outil prend la version la plus récente qu'il accepte ; quand la dernière demande un outil plus récent, la page le dit. Le bouton montre alors un rond et **Installation de 1.1.0…**, la page et la carte de l'extension disent « Installation… » où que vous les ouvriez, et le travail continue si vous quittez la page. En cas d'échec, le bouton dit **Réessayer**.

La page met ce qu'elle dit à gauche et, à droite, ce que l'outil sait : version et date, type, auteur, licence, l'outil requis, des liens (site, dépôt, signalements, notes de version) et le nombre de versions sorties chaque mois. Dans une fenêtre étroite, cette colonne passe sous le texte. Elle ne liste jamais les projets qui utilisent l'extension : l'onglet **Applications** le fait, seulement pour ceux que vous atteignez.

L'onglet **Versions** liste chaque version d'une extension du catalogue, groupée par version majeure, avec une recherche et une case pour voir les préversions. Chaque ligne dit sa date, si c'est la version installée ou la dernière, si elle porte une faille connue, et l'ampleur du saut (majeure, mineure ou correctif). Appuyez sur une ligne pour lire ses notes de version, ce qu'elle demande aux autres extensions et à l'outil. La dernière version a un bouton principal ; une plus ancienne propose **Revenir à** elle, après une question, car revenir en arrière peut retirer ce qu'une version plus récente a ajouté. Une version révoquée par le registre ne propose aucun bouton.

L'onglet **Dépendances** dit ce que l'extension donne, puis ce qu'elle demande sous forme de tableau : le nom (appuyez dessus pour ouvrir cette extension), la plage demandée, la version que le projet a et un état (présente ou manque) quand un projet est ouvert, puis ce avec quoi elle ne va pas et ce à quoi elle s'adapte.

Une version révoquée par le registre est marquée sur sa carte, et sa page demande de la mettre à jour.

## Une extension non maintenue

Son auteur, ou le registre quand l'auteur ne répond plus, peut déclarer qu'une extension est **non maintenue**, avec une phrase et l'extension à utiliser à la place. Alors :

- sa carte dans **Découvrir** est un peu plus pâle, passe après les autres et porte une puce ambre **Non maintenue** avec l'extension à utiliser à la place ; **Masquer les extensions non maintenues** les retire de la liste, et la recherche les trouve toujours ;
- la même puce est sur sa carte parmi les installées, et sa page s'ouvre sur un avis qui dit qui l'a déclaré et quand, ce qu'on a écrit, et combien d'applications du projet l'utilisent, avec un bouton vers l'extension à utiliser à la place ;
- l'ajouter à un projet montre d'abord l'avis. **Voir** l'autre extension est le bouton principal ; **Ajouter quand même** reste possible.

Si une autre extension du projet en a besoin, sa page dit laquelle, et que la retirer bloquerait celle-ci : retirez d'abord celle-ci, ou remplacez-la. Une extension que vous ajoutez et qui a besoin d'une extension non maintenue montre la marque ambre à côté d'elle dans la liste de ce qui est ajouté, et dans son onglet **Dépendances**.

Rien n'est bloqué ni retiré : une extension non maintenue continue de fonctionner, et les projets qui l'utilisent ne changent pas. Elle ne reçoit simplement plus de correctif.

Une petite puce en pointillé, **Aucune version depuis 14 mois** ou **Aucune version ne convient à cet outil**, est seulement un indice que l'outil voit par lui-même. Elle ne déclare rien et ne change ni l'ordre ni l'avis. L'état est lu dans le registre à chaque ouverture de la page : si le registre ne répond pas, rien n'est affiché plutôt que deviné. Auteurs : voir [Écrire la vôtre](extensions.md#écrire-la-vôtre).

## Importer depuis GitHub

Seul un administrateur installe, met à jour et désinstalle des extensions. Toute personne qui écrit ajoute
un module installé à ses projets.

1. Choisissez **Importer une extension** et donnez un dépôt GitHub public, à sa dernière version ou à une version choisie.
2. Choisissez une extension dans la liste (chacune est nommée par son dossier, comme `app-kinds/fastapi`), puis installez-la.

> Une extension importée est marquée **Non listée** : personne ne l'a vérifiée.

Une extension est connue par son propriétaire et son nom (`neithly-com/basic-auth`). Celle qui demande un outil plus récent, ou apporte un type d'application dont le nom est déjà pris, ne peut pas être installée : la liste dit pourquoi, et propose une version antérieure quand elle convient.

## Ajouter un module à un projet

Un module ajoute du code aux applications d'un genre (NestJS) : des routes, des tables ou une façon de se connecter.

![La fenêtre qui ajoute un module à un projet](../images/fr/extensions-add-module.webp)

1. Le projet ouvert, ouvrez le module et choisissez **Ajouter aux applications de** ce projet.
2. La fenêtre avance par étapes, chacune seulement quand elle a quelque chose à demander. **Où l'ajouter** : un avertissement vient d'abord pour une extension qui n'est pas officielle (son code tourne dans votre application, avec vos données et vos secrets : ajoutez-la seulement si vous faites confiance à son auteur, et lisez son code par le lien). Ensuite, choisissez la branche (une branche protégée est grisée : elle ne reçoit ni module, ni mise à jour, ni réglage) et les applications. **Noms qui disparaissent**, quand une mise à jour en perd (voir [plus bas](extensions.md#les-noms-quune-mise-à-jour-na-plus)). **Réglages**, quand le module en a. **Tables**, quand le module en apporte : nommez la table et donnez à chaque colonne le nom qu'elle aura dans la base, avec son genre à côté (avec plusieurs tables, chacune est une section repliée par un chevron, la première ouverte) ; seuls les noms dans la base changent, donc l'extension continue de fonctionner, et une mise à jour garde les vôtres. **Services**, quand le module en demande (voir [plus bas](extensions.md#les-services-quune-extension-demande)). **Ce qu'elle apporte** : ce que le module écrirait, par sorte (ce qu'il touche, tables, routes, variables, paquets), chaque sorte repliée par un chevron quand la liste est longue.
3. L'outil ajoute les fichiers en brouillons de la branche choisie. Il ne commite rien : relisez les changements dans l'éditeur, puis commitez-les comme n'importe quel changement. Si un fichier qu'il écrit a été enregistré entre-temps, depuis un autre onglet par exemple, rien n'est écrit : recommencez.

Avant d'écrire, la dernière étape montre les fichiers, tables, routes et variables. **Se branche sur** dit ce que le module touche d'autre dans l'application, et quels modules y passent avant ou après lui :

| Il se branche sur           | Ce qu'il peut faire                                            |
| --------------------------- | -------------------------------------------------------------- |
| **Chaque requête de l'API** | Répondre à la place de vos routes                              |
| Un **module NestJS**        | Tout modifier dans l'API : n'ajoutez qu'un auteur de confiance |

| Le module est refusé quand…                               | Que faire                                                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Il se branche sur quelque chose que l'application n'a pas | Rien n'est écrit                                                                                           |
| Un autre module répond déjà à l'une de ses routes         | Donnez un autre chemin à cette route depuis **Routes** du module déjà là, fusionnez, puis ajoutez le vôtre |

Le code va dans `packages/`. Une fois fusionné, ses tables et ses routes portent une étiquette à son nom.

Les nœuds qu'apporte un module s'appellent depuis le code d'un workflow comme des fonctions typées, par le nom du module : `BasicAuth.hashPassword({ password })`, avec `import { BasicAuth } from "#src/extensions"`. L'outil réécrit ce fichier et `packages/extension-sdk` à chaque changement d'une extension : ne les modifiez pas. Les étapes qui appellent encore `runExtensionNode(…)`, l'ancienne forme, sont converties en ces fonctions dans la même branche quand l'outil est sûr qu'elles disent la même chose ; les autres marchent toujours telles quelles.

## Les noms qu'une mise à jour n'a plus

Une nouvelle version peut retirer ou renommer une table, une colonne, une variable ou un réglage. La mise à jour a alors l'étape **Noms qui disparaissent** :

- **Ce que l'outil constate** : chaque nom de votre projet que la nouvelle version n'a plus, et ce qui est perdu si vous ne faites rien. Un nom que vous avez donné vous-même reste, donc il n'est pas listé.
- **Notes de l'auteur** : son journal pour chaque version entre la vôtre et la nouvelle. La plus récente est ouverte ; une version fermée qui parle d'un nom listé dit lequel. Quand il n'a rien écrit, un lien mène à son dépôt.

L'outil ne renomme rien à votre place. Pour une table ou une colonne renommée, choisissez **Renommage de…** quand l'outil écrit la migration : les lignes sont gardées. Pour une variable, copiez sa valeur sous le nouveau nom dans chaque environnement.

## Les services qu'une extension demande

Une extension peut demander au projet d'envoyer un e-mail, de garder un fichier, de prévenir une personne ou d'interroger un modèle d'IA. Elle ne sait jamais qui le fait : le projet choisit une fois, pour toutes ses extensions, et donne son accord à chacune.

| Où                                                  | Ce que vous y faites                                                                                                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L'étape **Services**, à l'ajout ou à la mise à jour | Chaque service a un interrupteur, allumé au départ : valider la fenêtre vaut accord. Celui que la nouvelle version demande pour la première fois vient en tête, marqué **Nouveau**. Celui que vous avez refusé reste éteint |
| **Réglages** de la page de l'extension              | Les mêmes interrupteurs pour une seule extension, avec ses applications et ses réglages, écrits en brouillons de la branche une fois montré ce qu'ils changent                                                              |
| **Réglages du projet**, puis **Services**           | Chaque service demandé sur une branche : qui répond, et quelles extensions peuvent s'en servir. Chaque choix est écrit aussitôt en brouillon                                                                                |

- **Qui répond** est une extension de la branche qui sait le faire (celle qui envoie les e-mails, par exemple), le **Code du projet**, ou **Personne**. Avec le code du projet, l'outil ajoute une seule fois un fichier à compléter, comme `apps/api/src/email.answer.ts`.
- Un service refusé, ou auquel personne ne répond, n'empêche pas l'ajout : chaque appel échoue avec un message qui renvoie au réglage. Une extension ne répond que dans les applications où elle a été ajoutée.
- Une extension ajoutée autrement que par la fenêtre, par un assistant par exemple, attend votre accord.
- Retirer l'extension qui répond à un service nomme celles qui s'en servent.
- Quand la branche a une version plus ancienne que l'outil, seuls les services changent dans **Réglages** : mettez l'extension à jour sur la branche pour changer le reste. Pour la retirer d'une seule application, retirez-la, puis ajoutez-la aux autres.

## Extensions qui se demandent ou s'excluent

Une extension peut dire ce dont elle a besoin, ce avec quoi elle ne va pas, et ce à quoi elle s'adapte. La fenêtre montre le résultat avant que rien ne soit écrit :

| L'extension dit…                 | Ce qui se passe                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Elle **a besoin** d'une autre    | L'autre est ajoutée avec elle, dans une version qui convient aux deux. La fenêtre les liste toutes (la dépendance d'une dépendance est ajoutée aussi, sur deux niveaux)      |
| Elle a besoin d'**une capacité** | Une capacité est un service comme `auth.user@1`. Si une extension la donne déjà sur la branche, elle est utilisée ; si plusieurs le peuvent, vous choisissez dans la fenêtre |
| Elle **ne va pas avec** X        | Rien n'est ajouté tant que X est sur la branche. L'incompatibilité qu'un auteur déclare avec une extension officielle est refusée. Sinon, lisez la raison et cochez la case  |
| Elle **s'adapte à** X            | Rien n'est exigé : elle fonctionne mieux quand X est là, et la fenêtre le dit                                                                                                |

- Une extension n'est jamais remplacée par une version plus ancienne pour en satisfaire une autre : la fenêtre dit laquelle bloque.
- Tout est écrit d'un bloc, tout ou rien : si une extension ne peut pas être ajoutée, aucune ne l'est.
- Une extension que l'instance n'a pas encore s'importe d'abord depuis la fenêtre, puis on ajoute à nouveau.
- Retirer une extension dont une autre a besoin est refusé. La fenêtre nomme celles-ci et peut les retirer ensemble.
- Les outils d'un assistant (MCP) ne passent jamais une incompatibilité déclarée par un auteur.

## Modifier ou retirer un module

| Vous voulez…                          | Comment                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mettre à jour ou changer les réglages | Les réglages seuls : l'onglet **Réglages** de sa page. Une mise à jour : rouvrez le module, sur la branche qui l'a. Vos changements sont gardés ; là où les deux ont changé les mêmes lignes, des marques de conflit restent à régler. La mise à jour relit la version installée sur GitHub : si GitHub ne la donne pas, la mise à jour est refusée et rien n'est écrit. Commitez ensemble tous les fichiers d'une nouvelle version : le fichier de verrou seul est refusé. |
| Changer ses **Routes**                | Chemin, qui peut appeler (tout le monde, la clé de l'API, un utilisateur connecté) et limite de débit, en brouillons de la branche. Un champ vide garde ce que dit le module                                                                                                                                                                                                                                                                                                |
| **Retirer du** projet                 | Des brouillons de la branche enlèvent son paquet, avec les extensions qui en ont besoin si vous le demandez. Les tables restent avec leurs lignes, sauf si vous cochez la case et tapez le nom                                                                                                                                                                                                                                                                              |

- Les réglages d'un module sont les mêmes dans tout le projet. Quand vous l'ajoutez à une deuxième application avec un autre choix, la fenêtre dit ce qui change dans la première.
- Une mise à jour monte la version d'un paquet npm que seul le module utilise. Un paquet que votre code utilise aussi garde votre version. Si le module a besoin d'une autre version majeure, l'ajout ou la mise à jour est refusé : changez d'abord la version dans votre projet.
- Un chemin qu'un autre module a déjà est refusé.
- Une limite de débit compte chaque appelant à part : derrière un proxy du même réseau privé, l'appelant est celui que le proxy nomme dans `X-Forwarded-For`.
- Un événement du module que la nouvelle version n'envoie plus reste tant qu'un fichier de l'application s'en sert : l'aperçu nomme ces fichiers. Une version qui casserait les workflows lancés par un événement est refusée.
- Les changements de routes sont dans `neithly-studio.extensions.json`. Une mise à jour les garde, sauf pour une route que la nouvelle version n'a plus.
- Avant de retirer, la fenêtre liste les étapes qui appellent encore le module, avec leurs fichiers. Changez-les, sinon la branche ne passe plus ses vérifications.
- Retirer un module retire aussi de chaque application les paquets npm que seul ce module avait apportés. Un paquet dont un autre module de l'application a besoin, ou que le code de l'application importe encore, reste, et la fenêtre le dit.

## Mettre à jour ou désinstaller une extension

- **Mettre à jour** installe une version plus récente depuis son dépôt. Les applications déjà créées gardent leur code. Quand la nouvelle version quitte ce qu'attend une autre extension du projet, la fenêtre dit quelles extensions sont mises à jour avec elle avant que rien ne soit écrit, et vous laisse rester sur la version actuelle. Quand aucune version de cette autre extension n'accepte encore la nouvelle, la mise à jour est refusée, avec la raison, et rien n'est écrit.
- **Désinstaller** est refusé tant qu'une application s'en sert, ou qu'une branche d'un projet a encore le module (le message nomme le projet et ses branches : le retirer d'abord de là). Les outils qu'elle a téléchargés (Python, uv…) partent avec elle, sauf si une autre les utilise.
- Une application dont l'extension n'est pas installée n'est nommée que par sa famille, et Dev ne la démarre pas. Importez l'extension à nouveau.

## Écrire la vôtre

```bash
pnpm neithly-studio extension init <folder> --id <owner>/<name> [--model screens|nodes|sign-in]
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

Pour voir les écrans de ton extension pendant que tu les écris, lance `pnpm neithly-studio extension preview <dossier>` et ouvre l'adresse affichée (sur ta machine seulement). La page se redessine quand tu enregistres un fichier, liste les textes manquants de chaque langue, et n'écrit rien dans ton dossier. Les comptes et les simulations viennent de données inventées ; l'écran d'une extension tierce n'est jamais montré dans l'outil lui-même.

Un fichier `LICENSE` à la racine de ton module est copié dans chaque projet qui l'ajoute, pour que sa
mention suive ton code.

`build` écrit ses plans depuis `extension.ts`, et avec eux les `settings` de `extension.json` (les libellés que vous y avez écrits restent) ; il retire un plan que `extension.ts` ne construit plus. Une extension qui demande une permission que son manifeste ne nomme pas, ou qui utilise `dependencies` (dites `requires`), est refusée à l'import. Une extension dit ses liens dans `extension.json` : `provides` (capacités qu'elle donne), `requires` (une extension, avec une plage de versions comme `^1.2.0`, ou une capacité), `conflicts` (avec une raison en anglais et en français) et `integrates` (ce à quoi elle s'adapte, jamais exigé) ; chacun accepte dix entrées au plus. Elle peut aussi dire ce que la personne lit avant de la retirer, `removal: { title, text }` : chacun est un texte écrit sur place, une clé de ses fichiers `locales/<langue>.json` (la bonne façon) ou `{ "en": …, "fr": … }`. L'outil recopie les phrases dans le verrou à l'installation et les montre dans un bloc ambre de la fenêtre de retrait, dans la langue de la console, sinon en anglais. `removal.list` ajoute le tableau de ce qui se ferme, lu dans un fichier `.json` du dossier `data/` de l'extension : `document` (son nom), `path` (le chemin dans le fichier, chaque `*` prenant toutes les clés de l'objet à ce niveau, cinq niveaux au plus), `when` (conditions qui doivent toutes tenir : `$` est la valeur trouvée, tout autre chemin part de la racine du fichier), et une à quatre `columns`, chacune avec un `title` et soit `capture` (la clé trouvée au n-ième `*`, à partir de 1, ou `value` ; `lookup` lit un identifiant comme un nom dans une liste du fichier), soit le même `text` sur chaque ligne. Il montre 200 lignes au plus. Une extension tierce peut se déclarer incompatible avec une officielle : le catalogue la relit. `check` dit ce qui manque avant de publier : une description, une licence, un README, une icône PNG de 256 × 256 (`init` en écrit une grise à remplacer, et un écran d'exemple avec ses textes en anglais et en français), des plans périmés, une permission non déclarée, un branchement que ses applications n'ont pas, ou que la version de l'outil qu'il demande n'a pas encore.

Pour dire que votre extension n'est plus maintenue, ajoutez ceci à son `extension.json` dans une nouvelle version (retirez-le dans une version suivante pour dire qu'elle l'est de nouveau) :

```json
"maintenance": { "status": "unmaintained", "message": "Utilisez Magic Link.", "replacedBy": "bob/magic-link", "since": "2026-12-24" }
```

Seul `status` est obligatoire. `replacedBy` est le `<propriétaire>/<nom>` d'une autre extension. Si vous ne répondez pas, les mainteneurs du registre peuvent écrire le même bloc dans votre entrée de `neithly-studio-registry`, par une pull request publique ; le leur l'emporte, et il se lève en le retirant.

### Déplacer une extension vers un autre compte

L'identifiant d'une extension (`propriétaire/nom`) ne change plus une fois publié, même quand son dépôt passe à un autre compte, d'une personne ou d'une organisation, ou quand le compte est renommé. Le registre garde le lien entre l'identifiant et le dépôt, et l'outil suit ce lien, pas le nom du compte. Prévenez les mainteneurs avant de renommer votre compte ou de transférer le dépôt, pour que le lien change d'abord : tant qu'il ne change pas, il désigne encore l'ancien dépôt. Pour déplacer la vôtre :

1. Déplacez ou transférez le dépôt sur GitHub, et laissez `id` dans `extension.json` tel quel.
2. Ouvrez une issue dans `neithly-studio-registry` avec l'identifiant et le nouveau dépôt. Les mainteneurs la relisent et changent `repository` dans `registry/<propriétaire>/<nom>.json` : eux seuls le peuvent.
3. Publiez une version dans le nouveau dépôt. Les instances se mettent à jour depuis celui-ci ; une extension installée depuis l'ancien dépôt passe au nouveau à sa prochaine mise à jour.

Une extension qui n'est pas dans le registre s'importe depuis un dépôt de son propriétaire, comme avant.

## Écrans des extensions officielles

Une extension officielle peut apporter ses propres pages et réglages.

- Ses pages apparaissent dans le menu du projet, dans le groupe **Extensions** ; ses réglages apparaissent dans la page de l'extension qui a ouvert une place pour eux, avec la mention « Fourni par » et son nom.
- Ce que vous changez est gardé comme un changement de votre branche, dans le dossier `data/` du paquet de l'extension, comme tout autre changement : vous le commitez, ou non. Une mise à jour de l'extension n'écrase jamais ce dossier, et retirer l'extension le garde.
- Ses pages portent la petite pastille **Extension** dans le menu. Dans l'arbre des rôles, chaque carte dit combien de personnes de Dev ont ce rôle.
- L'outil dessine l'écran lui-même à partir d'une description. Aucun code de l'extension ne s'exécute dans la console.
- Une extension qui n'est pas officielle, ou dont les fichiers ont été modifiés après sa signature, n'affiche aucun écran. Elle reste dans le menu avec un avertissement, et sa page dit pourquoi. Si les fichiers ont été modifiés, **Rétablir la version officielle** remet les fichiers signés dans les changements de votre branche (jamais un commit) ; ses écrans réapparaissent dès qu'ils correspondent à ce qui a été signé.
