# Travailler avec un assistant IA

L'outil a un serveur MCP, `neithly-studio-mcp`, qui laisse un assistant IA (Claude, l'agent de votre éditeur)
lire vos projets : leurs applications, workflows, routes, runs et journaux. Par défaut, il lit seulement,
avec les droits du compte que vous lui donnez.

## Ce que l'assistant peut lire

| Outil               | Ce qu'il donne                                                            |
| ------------------- | ------------------------------------------------------------------------- |
| `list_projects`     | Les projets, avec leurs applications et leurs environnements              |
| `list_applications` | Les applications d'un projet                                              |
| `list_workflows`    | Les workflows d'un environnement, et combien de runs sont actifs          |
| `list_routes`       | Les routes de l'application (celles du système sur demande)               |
| `list_runs`         | Les runs d'un environnement, par workflow ou statut, une page à la fois   |
| `get_run`           | Un run, avec ses étapes, ce que chacune a rendu, et son erreur            |
| `read_logs`         | Les dernières lignes d'une API, par niveau, mots ou run                   |
| `search_packages`   | Les paquets npm qui correspondent à un texte                              |
| `get_package`       | La page d'un paquet : licence, scripts d'installation, alertes, lisez-moi |

## Le mettre en place

1. Dans le dépôt de l'outil, construisez le serveur : `pnpm --filter @repo/mcp build`.
2. Dans **Compte > Clés d'API**, faites une clé (**Lecture et écriture** par défaut ; **Lecture seule** si l'assistant ne doit que lire)
   et copiez son texte : il n'est montré qu'une fois, l'outil n'en garde aucune copie. Une clé ouvre
   toute l'API de l'outil avec vos droits, pas seulement le serveur MCP : gardez-la aussi secrète
   qu'un mot de passe.
3. Dites à votre assistant de le lancer. Pour Claude Code :

```bash
claude mcp add neithly-studio \
  --env NEITHLY_STUDIO_URL=http://localhost:8080/api \
  --env NEITHLY_STUDIO_API_KEY=nsk_… \
  -- node /chemin/du/depot/packages/mcp/dist/neithly-studio-mcp.js
```

`NEITHLY_STUDIO_URL` est l'adresse de la console suivie de `/api`. La clé a les droits de votre compte, ou ceux d'un
Lecteur si elle est en lecture seule ; elle ne gère jamais les personnes ni les autres clés.
Révoquez-la dans le même menu quand vous ne l'utilisez plus : elle cesse de marcher aussitôt.

![La création d'une clé d'API](../images/fr/connect-an-ai-assistant-key.webp)

Gardez la clé hors des fichiers que vous commitez.

## Le laisser agir

Par défaut, l'assistant lit seulement. Mettez `NEITHLY_STUDIO_ALLOW_WRITES=true` dans le même environnement
pour lui donner les outils qui agissent. Ceux sur les runs et les workflows sont les mêmes actions
que les boutons d'un run (les autres sont plus bas) :

| Outil                  | Ce qu'il fait                                                  |
| ---------------------- | -------------------------------------------------------------- |
| `cancel_run`           | Annule un run (un run en cours finit d'abord son étape)        |
| `pause_run`            | Met un run en pause                                            |
| `resume_run`           | Reprend un run en pause                                        |
| `retry_run`            | Réessaie un run en échec depuis l'étape qui a échoué           |
| `relaunch_run`         | Lance un nouveau run avec la même entrée                       |
| `set_workflow_enabled` | Coupe un workflow (plus de nouveau run) ou le laisse reprendre |

La clé doit être celle d'un compte Développeur ou Administrateur, et pas en lecture seule : un Lecteur est refusé par l'outil, quoi que demande
l'assistant. Ces actions changent un environnement qui tourne : ne les donnez qu'à un assistant à qui
vous faites confiance pour cela.

## Écrire du code

Avec les écritures permises, l'assistant travaille sur le code comme vous dans l'éditeur : il change
des fichiers d'une branche en brouillons, puis les commite. Il peut travailler sur n'importe quelle
branche sauf celles d'un environnement protégé, que l'outil refuse.

| Outil                                                        | Ce qu'il fait                                                                                                                                               |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_branches`, `list_files`, `list_directory`, `read_file` | Lisent le dépôt (`read_file` donne le brouillon d'abord)                                                                                                    |
| `list_drafts`, `read_index`                                  | Ce qui n'est pas encore commité ; les éléments et les problèmes                                                                                             |
| `write_file`                                                 | Crée ou remplace un fichier ; le TypeScript est formaté, puis vérifié                                                                                       |
| `move_file`, `delete_file`                                   | Déplacent ou suppriment un fichier ; la suppression nettoie les imports                                                                                     |
| `commit_changes`                                             | Lance les contrôles (40 s au plus ; `skipChecks` les saute), puis commite                                                                                   |
| `list_extensions`, `preview_extension`, `add_extension`      | Les extensions d'une branche ; ce que l'ajout entraîne ; l'ajout en brouillons, jamais commité, jamais malgré un conflit déclaré par une extension          |
| `create_branch`, `compare_branches`, `merge_branches`        | Les branches ; la fusion lance les contrôles et demande avant une migration risquée ; écrire une table dit déjà ce que son changement peut faire aux lignes |

Chaque `write_file` répond avec les problèmes que trouvent les vérifications de l'éditeur, pour que
l'assistant les corrige. Un code qui ne se lit même pas est refusé, et rien n'est enregistré. `read_index` signale aussi un module que rien n'importe. Ni
`write_file` ni `read_index` ne vérifient les types ou les imports : lancez pour cela les
vérifications de la branche.

Un commit et une fusion s'arrêtent aussi sur les erreurs de l'éditeur (un effet hors d'une étape,
par exemple) dans les fichiers qu'ils apportent, et ceux-là seulement : les erreurs d'un fichier que
personne n'a touché ne bloquent jamais. Les avertissements reviennent dans la réponse sans rien
bloquer, et `skipChecks` passe quand même.

`read_index` donne l'accès de chaque route HTTP (key, user ou public), et un commit avertit quand un
contrôleur qu'il apporte laisse publique une route qui était protégée, par exemple si `@ForKey()` est
retiré à la main : public reste un choix, mais l'assistant est prévenu.

## Créer des éléments

Les mêmes générateurs que les fenêtres **nouveau workflow / événement / fonction / table** de
l'éditeur : tous les fichiers sont écrits ensemble, en brouillons.

| Outil             | Ce qu'il crée                                                          |
| ----------------- | ---------------------------------------------------------------------- |
| `create_table`    | Une table, ses colonnes et ses relations (par le nom de l'autre table) |
| `create_event`    | Un événement et sa charge                                              |
| `create_function` | Une fonction, pour des étapes que plusieurs workflows partagent        |
| `create_workflow` | Un workflow lancé par une requête (route), un événement ou l'horaire   |

Un workflow lancé par une requête doit dire qui peut appeler sa route : `key` (la clé de
l'application), `user` (un utilisateur connecté) ou `public`. Il n'y a pas de valeur par défaut :
une route n'est jamais ouverte par oubli.

Ensuite l'assistant remplit les étapes d'un workflow avec `write_file`, puis commite.

## Construire, vérifier et essayer un projet

Avec les écritures permises, un projet peut être construit sans la console. Ces outils agissent avec
les droits de la clé, et le mode test ne tourne que sur Dev, jamais sur Staging, Production ou un
environnement protégé. `call_route` et `send_event` agissent pour de bon sur les données de Dev.

| Outil                      | Ce qu'il fait                                                               |
| -------------------------- | --------------------------------------------------------------------------- |
| `create_project`           | Un projet, ses applications, ses environnements et son dépôt                |
| `create_application`       | Une API de plus, en brouillons sur une branche                              |
| `create_module`            | Un module pour un dossier, importé par celui du dessus                      |
| `run_checks`, `run_tests`  | Lancent les vérifications ou les tests d'une branche                        |
| `list_jobs`, `get_job`     | Les tâches, et une avec ce qu'a écrit chaque étape (aussi en lecture seule) |
| `get_dev`                  | Ce que Dev exécute et l'état de ses applications (aussi en lecture seule)   |
| `deploy_dev`               | Redéploie Dev                                                               |
| `call_route`, `send_event` | Appellent une route ou émettent un événement sur Dev, par son mode test     |
| `read_rows`                | Les lignes d'une table (aussi en lecture seule)                             |

`create_table` accepte aussi `unique` sur une colonne et des `indexes` sur plusieurs ; `edit_table`
ajoute une colonne, une unicité ou un index à une table qui existe, et `create_workflows` crée
plusieurs workflows en un appel. `edit_route` modifie un contrôleur comme l'organigramme d'une route :
il ajoute une route (qui liste, lit, ajoute, modifie ou supprime une ligne d'une table, les cinq d'une
table, ou une route vide), la documente pour Swagger, lui ajoute un bloc ou la retire. Une route simple
répond avec son propre code ; utilisez un workflow pour plusieurs étapes, une pause, des nouvelles
tentatives ou un historique des runs.

`write_file` ne vérifie les types que sur demande : avec `check: true`, il lance les vérifications de
la branche avec ses brouillons et rend leur sortie. Il signale aussi un workflow qui lit l'heure ou
tire un nombre au hasard par une fonction d'aide.

## Derrière un proxy

Quand un proxy protège l'outil (Cloudflare Access, par exemple), donnez les en-têtes qu'il demande
dans `NEITHLY_STUDIO_HEADERS`, un objet JSON : `{"CF-Access-Client-Id": "…", "CF-Access-Client-Secret": "…"}`.
Le serveur les envoie à chaque appel et ne les affiche jamais. Gardez-les aussi secrets que la clé.

## Le guide

Demandez à votre assistant de lire le guide d'abord : la ressource MCP `neithly-studio://guide/build-an-app`,
ou l'outil `get_guide` pour les assistants qui ne montrent que des outils. Il contient l'organisation
d'un projet, les étapes à suivre, les conventions des workflows et des tables avec des exemples, et
ce que les vérifications de l'éditeur refusent.
