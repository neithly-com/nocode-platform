# Installation

L'outil, c'est une image Docker et un volume. L'image contient la console, l'API, le serveur d'exécution, PostgreSQL et Valkey.

## Avant de commencer

L'outil détient votre code et ses clés. Joignez-le par un VPN (Tailscale, WireGuard), les ports 80 et 443 fermés à l'extérieur, ou placez un proxy d'accès devant lui.

> Créez le premier compte dès que l'outil tourne : tant qu'il n'existe pas, l'outil ne répond à rien d'autre, mais toute personne qui atteint l'adresse peut le créer.

## 1. Préparer le serveur

Installez [Docker Engine](https://docs.docker.com/engine/install/). Rien d'autre sur le serveur : les commandes ci-dessous demandent déjà à Docker de faire tourner les journaux de l'outil.

## 2. Lancer l'outil

L'image est `ghcr.io/neithly-com/neithly-studio` ; `latest` est la dernière version. Elle tourne sur des serveurs x86-64 et ARM (`arm64`).

Nous recommandons Docker Compose, avec l'outil et son updater (le conteneur derrière le bouton **Mettre à jour l'outil**). Mettez ceci dans `compose.yaml`, et `UPDATER_SECRET=…` (16 caractères ou plus) dans `.env` à côté, puis lancez `docker compose up -d` :

```yaml
services:
  neithly-studio:
    image: ghcr.io/neithly-com/neithly-studio:latest
    container_name: neithly-studio
    restart: unless-stopped
    logging: { driver: local }
    ports: ["127.0.0.1:8080:80"]
    volumes: ["neithly-studio-data:/data"]
    environment:
      ALLOWED_HOSTS: tool.example.com
      UPDATER_URL: http://updater:3300
      UPDATER_SECRET: ${UPDATER_SECRET}
  # Remplace l'outil par son image plus récente quand un administrateur le demande (voir « Mettre à jour »).
  # Il tient le socket Docker, pas l'outil : ne publiez jamais son port.
  updater:
    image: ghcr.io/neithly-com/neithly-studio:latest
    container_name: neithly-studio-updater
    restart: unless-stopped
    logging: { driver: local }
    entrypoint: ["node", "/app/updater/src/main.ts"]
    volumes: ["/var/run/docker.sock:/var/run/docker.sock", "./backups:/backups"]
    environment:
      UPDATER_SECRET: ${UPDATER_SECRET}
volumes:
  neithly-studio-data:
    name: neithly-studio-data
```

Sans Compose, ou sans l'updater, l'outil seul tient en une commande :

```bash
docker run -d --name neithly-studio --restart unless-stopped --log-driver local -p 127.0.0.1:8080:80 -v neithly-studio-data:/data -e ALLOWED_HOSTS=tool.example.com ghcr.io/neithly-com/neithly-studio:latest
```

La commande tient sur une ligne, pour qu'elle marche aussi dans PowerShell et dans l'invite de commandes de Windows.

L'outil répond en http sur le port 8080 du serveur : envoyez votre proxy inverse (Caddy, Traefik…) vers lui, le proxy s'occupe du HTTPS. `ALLOWED_HOSTS` est votre domaine ; sur votre propre machine, laissez-le de côté et ouvrez <http://localhost:8080>.

Un proxy qui tourne dans un conteneur (Coolify, Dokploy, Caddy ou Traefik dans Docker) ne peut pas atteindre ce port : mettez-le sur le même réseau Docker, envoyez-le vers `neithly-studio:80`, et retirez `ports`.

Sans proxy, laissez l'outil tenir son domaine et son certificat HTTPS : publiez `80:80` et `443:443`, et mettez `SITE_ADDRESS=tool.example.com` à la place de `ALLOWED_HOSTS`.

### Une autre version

| Tag              | Ce que c'est                                                                  |
| ---------------- | ----------------------------------------------------------------------------- |
| `latest`         | La dernière version, faite depuis `main`                                      |
| `v2026.12.20`, … | Une version donnée, pour y rester                                             |
| `staging`        | Ce qui est testé avant la prochaine version                                   |
| `dev`            | Une version faite à la demande, souvent en retard sur `staging` : peut casser |

L'outil suit la branche dont son image est faite, et signale les nouvelles versions de cette
branche. Pour construire l'image vous-même depuis le dépôt, ce qui prend quelques minutes :

```bash
git clone https://github.com/neithly-com/neithly-studio.git
cd neithly-studio
docker build -t neithly-studio .
```

Utilisez ensuite `neithly-studio` à la place du nom de l'image. Une image construite ainsi ne connaît pas
sa version : mettez-la à jour depuis ses sources.

### Réglages

Aucun n'est obligatoire. À son premier démarrage, l'outil crée ses secrets et sa base de données.

| Variable                        | Effet                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SITE_ADDRESS`                  | Le domaine de l'outil, qui pointe vers le serveur. Caddy obtient son certificat HTTPS. Sans lui, l'outil répond en http sur le port 80                                                           |
| `ALLOWED_HOSTS`                 | D'autres noms auxquels l'outil répond, séparés par des virgules, comme le nom du serveur dans votre VPN. Il refuse une page servie sous tout autre nom, contre le DNS rebinding                  |
| `ENVIRONMENT_ADDRESSES`         | `public` : l'outil ne se connecte qu'à des environnements sur internet, jamais au serveur ni à son réseau. `any` par défaut                                                                      |
| `LOG_LEVEL`                     | Le niveau des journaux : `info` par défaut                                                                                                                                                       |
| `UPDATE_CHECK`                  | `off` : l'outil ne demande jamais à GitHub si une version plus récente est sortie. Sans internet, il n'affiche rien de toute façon                                                               |
| `UPDATE_CHANNEL`                | La branche dont l'outil signale les nouvelles versions, à la place de celle de son image : `staging`, `dev`…                                                                                     |
| `UPDATER_URL`, `UPDATER_SECRET` | L'updater à côté de l'outil et son secret, ensemble : ils activent le bouton de mise à jour de la console (voir [Depuis la console](updates.md#depuis-la-console))                               |
| `GITHUB_CLIENT_ID`              | Avec `GITHUB_CLIENT_SECRET` : l'OAuth App qui permet de se connecter avec GitHub (voir [Se connecter avec GitHub](accounts.md#se-connecter-avec-github)). Sans elles, le bouton n'est pas montré |
| `GITHUB_CLIENT_SECRET`          | Le secret de cette OAuth App. Gardez-le hors du dépôt                                                                                                                                            |

## 3. Vérifier

```bash
docker ps
docker logs neithly-studio
```

Le conteneur est `healthy` dès que l'API répond.

> Valkey peut écrire `WARNING Memory overcommit must be enabled`. C'est sans danger ici : l'outil garde ses tâches dans un fichier que Valkey écrit au fil de l'eau, et ne prend aucun instantané, donc ne demande pas de mémoire en plus. La compaction de ce fichier peut échouer sur un serveur à court de mémoire, et l'essai suivant rattrape. Pour faire taire l'avertissement, lancez sur l'hôte `echo 'vm.overcommit_memory = 1' | sudo tee /etc/sysctl.d/valkey.conf && sudo sysctl --system`.

## L'application de bureau

La même console dans une fenêtre à part. Elle ne contient aucun serveur : l'outil doit tourner d'abord (étapes 1 à 3, puis [votre compte](accounts.md)).

1. Téléchargez l'installeur dans **Préférences** › **Application de bureau**, ou sur la [dernière version](https://github.com/neithly-com/neithly-studio/releases/latest).
2. Ouvrez-le. Les installeurs ne sont pas encore signés, le système prévient donc la première fois.
3. L'application ouvre `http://localhost:8080`. Si votre outil est ailleurs, elle demande son adresse ; **Fichier → Change the server…** (`Ctrl Maj S`, `Cmd Maj S` sous macOS) la redemande.

| Système | Fichier                               | Première ouverture                                             |
| ------- | ------------------------------------- | -------------------------------------------------------------- |
| Windows | `.exe`                                | **Informations complémentaires**, puis **Exécuter quand même** |
| macOS   | `.dmg`                                | Clic droit sur l'application, **Ouvrir**                       |
| Linux   | `.AppImage` (`chmod +x`, puis lancez) |                                                                |

Un outil qui suit `staging` ou `dev` propose les installeurs de cette branche. L'application ne se met pas à jour seule : téléchargez le nouvel installeur après une version.

Local, le projet sur votre ordinateur, ne tourne que dans l'application (voir [Environnements](environments.md#local)). L'adresse est gardée sur votre machine, et un lien vers un autre site s'ouvre dans votre navigateur.

## Quand le disque se remplit

| Espace libre du serveur | La console montre                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------- |
| Moins de 2 Go           | Un repère dans la barre du haut                                                         |
| Moins de 500 Mo         | Un bandeau sur chaque page : l'outil risque de ne plus enregistrer. Libérez de la place |

`df -h` et `docker system df` montrent ce qui prend la place. Ce qui se supprime sans risque :

- les images et les caches de construction inutilisés : `docker image prune -a` et `docker builder prune` ;
- les anciennes copies du dossier `backups` de l'updater, en gardant la plus récente.

> Ne supprimez jamais le volume `neithly-studio-data` : il contient tout. Ne lancez jamais `docker system prune` pendant une mise à jour : il supprime la version précédente, gardée tant que la nouvelle n'est pas vérifiée.

Puis `docker restart neithly-studio` si l'outil ne répond pas.

Si le journal indique `refusing to start`, rien n'a été modifié sur le volume :

- _Another container already uses this volume_ : deux conteneurs sur un même volume
  corrompraient la base. Arrêtez l'autre. Un conteneur tué sans préavis ne bloque pas le
  démarrage suivant.
- _The data comes from a newer version_ : vous avez lancé une image plus ancienne sur un volume
  que la plus récente a migré. Lancez l'image récente, ou restaurez une sauvegarde d'avant la mise
  à jour. Ce contrôle existe à partir de cette version ; une image plus ancienne ne le fait pas.

Le journal avertit aussi quand `/data` n'est pas un volume nommé (pas de
`-v neithly-studio-data:/data`) : les données sont alors perdues avec le conteneur.

## Ce qui tourne dans le conteneur

| Processus           | Utilisateur      | Rôle                                                              |
| ------------------- | ---------------- | ----------------------------------------------------------------- |
| Caddy               | `caddy`          | Le site, et `/api` ; le seul joignable de l'extérieur             |
| API                 | `neithly-studio` | Les projets ; la seule à lire les secrets de l'outil              |
| Serveur d'exécution | root             | Dépôts, vérifications et Dev, chacun sous l'utilisateur du projet |
| PostgreSQL          | `postgres`       | La base de l'outil, et une par projet pour Dev                    |
| Valkey              | `valkey`         | Réveille les workflows de Dev                                     |
