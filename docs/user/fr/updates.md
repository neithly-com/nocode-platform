# Mises à jour et sauvegardes

Gardez l'outil à jour, et une copie de ce qu'il contient.

## Mettre à jour

**Préférences → Version de l'outil** montre la version en cours et la plus récente. La barre latérale affiche **Nouvelle version** tant que vous ne l'avez pas installée.

| Réglage          | Effet                                                                        |
| ---------------- | ---------------------------------------------------------------------------- |
| (par défaut)     | Suit la branche dont l'image est faite (`main`, les versions, pour `latest`) |
| `UPDATE_CHANNEL` | Suit une autre branche                                                       |
| `UPDATE_CHECK`   | `off` : n'interroge jamais GitHub (par défaut, une fois par jour)            |

> La nouvelle version migre la base à son démarrage, et ne peut pas revenir en arrière. Copiez d'abord la base.

```bash
tool=$(docker ps -a --format '{{.Names}}' | grep -xE 'neithly-studio|nocode' | head -n 1)
db=$(docker exec -u postgres "$tool" psql -d postgres -Atc "select datname from pg_database where datname in ('neithly_studio', 'nocode') and datallowconn")
docker exec -u postgres "$tool" pg_dump -Fc "$db" > before.dump &&
docker pull ghcr.io/neithly-com/neithly-studio:latest &&
docker rm -f "$tool"
```

Sous PowerShell, la même copie, écrite pour lui : la sauvegarde est faite dans le conteneur puis récupérée avec `docker cp`, car le `>` de Windows PowerShell 5.1 réécrit le fichier et peut abîmer la copie. Rien n'est supprimé si la copie ou le téléchargement a échoué.

```powershell
$tool = docker ps -a --format '{{.Names}}' | Where-Object { $_ -in 'neithly-studio', 'nocode' } | Select-Object -First 1
$db = docker exec -u postgres $tool psql -d postgres -Atc "select datname from pg_database where datname in ('neithly_studio', 'nocode') and datallowconn"
docker exec -u postgres $tool pg_dump -Fc -f /tmp/before.dump $db
if ($LASTEXITCODE -eq 0) {
  docker cp "${tool}:/tmp/before.dump" before.dump
  if ($LASTEXITCODE -eq 0) {
    docker pull ghcr.io/neithly-com/neithly-studio:latest
    if ($LASTEXITCODE -eq 0) { docker rm -f $tool }
  }
}
```

| Comment vous le lancez     | Remplacez les deux dernières lignes (`docker pull` et `docker rm -f`) par |
| -------------------------- | ------------------------------------------------------------------------- |
| Compose                    | `docker compose pull && docker compose up -d`                             |
| `docker run`               | Gardez-les, puis lancez le même `docker run` qu'au début                  |
| Image construite vous-même | `git pull`, puis `docker build -t neithly-studio .`                       |

Le volume `neithly-studio-data` garde tout. Tirez le tag dont vous êtes parti : `staging`, `dev` ou une version.

### Depuis la console

Un administrateur choisit **Mettre à jour l'outil** dans **Préférences → Version de l'outil** : le conteneur **updater** à côté de l'outil le remplace. Il est dans le fichier Compose de [l'installation](installation.md#2-lancer-loutil).

| Cas                            | Le bouton                                        |
| ------------------------------ | ------------------------------------------------ |
| Sans l'updater                 | Aucun : mettez à jour à la main, comme plus haut |
| Outil lancé depuis ses sources | Aucun : `git pull`, puis relancez-le             |

> L'outil ne tient jamais le socket Docker, seul l'updater le tient : gardez-le sur un réseau privé et ne publiez jamais son port.

Pour en ajouter un à un outil lancé avec `docker run` :

```bash
docker network create neithly-studio-net
docker network connect neithly-studio-net neithly-studio
docker run -d --name neithly-studio-updater --restart unless-stopped --log-driver local --network neithly-studio-net \
  -v /var/run/docker.sock:/var/run/docker.sock -v /srv/neithly-studio-backups:/backups \
  -e UPDATER_SECRET=<un secret de 16 caractères ou plus> \
  --entrypoint node ghcr.io/neithly-com/neithly-studio:latest /app/updater/src/main.ts
```

Donnez ensuite à l'outil le même secret et l'adresse de l'updater, et refaites son conteneur avec eux
(`docker rm -f neithly-studio`, puis le même `docker run` qu'au début, avec
`-e UPDATER_URL=http://neithly-studio-updater:3300 -e UPDATER_SECRET=<le même secret>` et
`--network neithly-studio-net`).

Une mise à jour arrête l'outil quelques minutes :

1. L'updater télécharge l'image et arrête l'outil.
2. Il copie le volume, compressé, dans le dossier `backups`. Les paquets des projets (leurs `node_modules` et leurs magasins) n'y sont pas : ils sont réinstallés depuis les fichiers de verrouillage à l'ouverture d'un projet.
3. Il refait le conteneur avec les mêmes réglages (un conteneur Compose le reste).
4. Il attend que l'outil soit en bonne santé, puis deux minutes de plus pour voir qu'il le reste.

| Cas                               | Ce qui se passe                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| La nouvelle version ne répond pas | La précédente est relancée ; la console le dit, avec le nom de la sauvegarde              |
| Pas assez de disque pour la copie | La mise à jour est refusée avant d'arrêter l'outil                                        |
| Le serveur redémarre au milieu    | L'updater termine ou annule la mise à jour quand il redémarre                             |
| Copies gardées                    | Les trois dernières, et celle faite avant une mise à jour ratée tant qu'aucune n'a réussi |

> **La base n'est pas restaurée toute seule** : la nouvelle version a pu la modifier, et la sauvegarde est à vous de l'utiliser.

Une version qui range les dépôts des projets à part de leurs dossiers les déplace à son premier démarrage : une version précédente remise par-dessus ne les trouve pas tant que la sauvegarde n'est pas restaurée. Le bouton ne met pas à jour l'updater : lancez `docker compose pull updater && docker compose up -d updater` de temps en temps.

### Restaurer une sauvegarde du bouton

Le bouton garde ses copies du volume dans le dossier `backups`, nommées par leur date, comme
`2026-12-23T04-10-00Z.tar.gz`. En restaurer une **remplace tout ce que l'outil contient maintenant** : ce
qui a été fait depuis la copie est perdu. Gardez d'abord une copie des données actuelles
([Sauvegarder](updates.md#sauvegarder)), puis, depuis le dossier qui contient `backups` :

```bash
docker stop neithly-studio
docker run --rm -v neithly-studio-data:/data -v "$PWD/backups":/backups:ro debian:trixie-slim \
  sh -c 'tar tf /backups/2026-12-23T04-10-00Z.tar.gz > /dev/null \
    && find /data -mindepth 1 -delete \
    && tar xpf /backups/2026-12-23T04-10-00Z.tar.gz --numeric-owner --strip-components=1 -C /data' \
  && docker start neithly-studio
```

Mettez le nom de votre copie, aux deux endroits. Elle est listée avant que rien ne soit effacé, ce qui arrête la plupart des copies abîmées. Si la deuxième commande échoue, l'outil reste arrêté : ne
le démarrez pas sur un volume à moitié restauré, relancez la commande, avec une autre copie au besoin.
Sans Compose, `backups` est le dossier que vous avez donné à l'updater, comme
`/srv/neithly-studio-backups`.

Une copie laisse de côté les paquets des projets. Au démarrage, l'outil réinstalle ceux d'où tourne Dev, ce qui prend un moment et demande le réseau : jusque-là, les applications de Dev sont arrêtées. S'il n'y arrive pas, Dev reste arrêté et les journaux de l'outil le disent : redéployez Dev une fois le réseau revenu.

Une copie va avec la version qui l'a faite. Après une mise à jour ratée, la version précédente tourne
déjà. Après une mise à jour réussie, revenez d'abord à la version précédente : avec Compose, mettez son
étiquette, comme `v2026.12.20`, dans `image:` de l'outil, puis lancez
`docker compose up --no-start neithly-studio` avant les commandes ci-dessus. Sans Compose, lancez
`docker rm -f neithly-studio`, puis votre commande `docker run` avec cette étiquette, écrite
`docker create` et sans `-d`. `dev` et `staging` n'ont pas d'étiquette pour une version antérieure :
construisez l'image depuis son commit.

## Vous veniez de No-code platform

L'outil s'appelait No-code platform avant de devenir Neithly Studio. Une installation faite alors se
met à jour comme d'habitude et garde tout : à son premier démarrage, la nouvelle version renomme sa
base de données et ses comptes internes. Les clés d'API, les sessions, les projets, `nocode.json`,
les variables `NOCODE_…` et la commande `nocode` continuent de fonctionner. Les secrets que l'outil
fabrique pour Dev changent une fois : recopiez-les là où vous vous en servez hors de l'outil.

Le conteneur et le volume gardent leurs anciens noms, `nocode` et `nocode-data` : mettez ces noms
dans les commandes de cette page. Pour les renommer aussi, copiez le volume, l'outil arrêté.
L'ancien volume reste tel quel, pour revenir en arrière :

```bash
docker stop nocode
docker volume create neithly-studio-data
docker run --rm --entrypoint sh -v nocode-data:/from:ro -v neithly-studio-data:/to \
  ghcr.io/neithly-com/neithly-studio:latest -c "cp -a /from/. /to/"
docker rm nocode
```

Démarrez ensuite l'outil comme à [l'installation](installation.md#2-lancer-loutil), avec vos
réglages. Copiez le volume **avant** le premier démarrage de la nouvelle version pour avoir le retour le plus
simple : l'ancien conteneur sur l'ancien volume. Supprimez `nocode-data` quand tout va bien.

Une fois que la nouvelle version a tourné sur un volume, la précédente n'y démarre plus : la base a
son nouveau nom, et la version précédente échoue plutôt que de démarrer vide. C'est aussi ce que
vous voyez si la nouvelle version ne répond pas et que le programme de mise à jour remet la
précédente. Rendez leurs noms, la version précédente
démarrée :

```bash
docker exec -u postgres nocode psql -d postgres -v ON_ERROR_STOP=1 \
  -c 'DROP DATABASE nocode' -c 'ALTER DATABASE neithly_studio RENAME TO nocode' \
  -c 'REVOKE CONNECT ON DATABASE postgres FROM nocode_executor' -c 'DROP ROLE nocode_executor' \
  -c 'ALTER ROLE neithly_studio_executor RENAME TO nocode_executor'
docker restart nocode
```

Les changements que la nouvelle version a faits à la base restent. Si vous avez fait `before.dump`
juste avant cette mise à jour, remettez les données d'alors avec les commandes ci-dessous. Après une
mise à jour depuis la console, restaurez plutôt la copie du volume : un `before.dump` plus ancien
ramènerait des données plus anciennes.

```bash
docker exec -u postgres nocode psql -d postgres -c 'DROP DATABASE nocode WITH (FORCE)'
docker exec -i -u postgres nocode pg_restore --create --exit-on-error -d postgres < before.dump
docker restart nocode
```

Sous PowerShell, `<` est refusé : copiez d'abord le fichier dans le conteneur.

```powershell
docker exec -u postgres nocode psql -d postgres -c 'DROP DATABASE nocode WITH (FORCE)'
docker cp before.dump nocode:/tmp/before.dump
docker exec -u postgres nocode pg_restore --create --exit-on-error -d postgres /tmp/before.dump
docker restart nocode
```

## Sauvegarder

`neithly-studio-data` est la seule chose à sauvegarder : la base, les dépôts (la seule copie du code d'un
projet sans remote), les certificats et les secrets. Outil arrêté, et sans ce qu'il peut refaire :

```bash
docker stop neithly-studio
docker run --rm -v neithly-studio-data:/data -v "$PWD":/backup debian:trixie-slim \
  tar czf /backup/neithly-studio-data.tar.gz \
  --exclude='./workspaces/*/work' --exclude='./workspaces/*/.pnpm-store' \
  --exclude='./workspaces/*/.cache' --exclude='./workspaces/*/.local' -C /data .
docker start neithly-studio
```

Pour la restaurer, sur un volume vide, outil arrêté :

```bash
docker run --rm -v neithly-studio-data:/data -v "$PWD":/backup debian:trixie-slim \
  tar xzpf /backup/neithly-studio-data.tar.gz --numeric-owner -C /data
```

La sauvegarde contient vos secrets : gardez-la là où vous garderiez des mots de passe. Si vous ne
copiez que la base, copiez aussi `/data/secrets.json`, sans lequel aucune clé enregistrée ne peut
plus être ouverte :

```bash
docker exec neithly-studio cat /data/secrets.json
```
