# Installation

The tool is one Docker image and one volume. The image holds the console, the API, the execution server, PostgreSQL and Valkey.

## Before you start

The tool holds your code and its keys. Reach it through a VPN (Tailscale, WireGuard) with ports 80 and 443 closed to the outside, or put an access proxy in front of it.

> Create the first account as soon as the tool is up: until it exists, the tool answers nothing else, but anyone who reaches the address can create it.

## 1. Prepare the server

Install [Docker Engine](https://docs.docker.com/engine/install/). Nothing else on the server: the commands below already ask Docker to rotate the logs of the tool.

## 2. Start the tool

The image is `ghcr.io/neithly-com/neithly-studio`; `latest` is the last release. It runs on x86-64 and ARM (`arm64`) servers.

We recommend Docker Compose, with the tool and its updater (the container behind the **Update the tool** button). Put this in `compose.yaml`, put `UPDATER_SECRET=…` (16 characters or more) in `.env` next to it, then run `docker compose up -d`:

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
  # Replaces the tool by its newer image when an admin asks for it (see "Update").
  # It holds the Docker socket, so the tool does not: never publish its port.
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

Without Compose, or without the updater, the tool alone is one command:

```bash
docker run -d --name neithly-studio --restart unless-stopped --log-driver local -p 127.0.0.1:8080:80 -v neithly-studio-data:/data -e ALLOWED_HOSTS=tool.example.com ghcr.io/neithly-com/neithly-studio:latest
```

The command is on one line, so that it also runs in PowerShell and the Windows command prompt.

The tool answers over http on port 8080 of the server: send your reverse proxy (Caddy, Traefik…) to it, and the proxy takes care of HTTPS. `ALLOWED_HOSTS` is your domain; on your own machine, leave it out and open <http://localhost:8080>.

A proxy that runs in a container (Coolify, Dokploy, Caddy or Traefik in Docker) cannot reach that port: put it on the same Docker network, send it to `neithly-studio:80`, and remove `ports`.

Without a proxy, let the tool hold its domain and its HTTPS certificate: publish `80:80` and `443:443`, and set `SITE_ADDRESS=tool.example.com` instead of `ALLOWED_HOSTS`.

### Another version

| Tag              | What it is                                                 |
| ---------------- | ---------------------------------------------------------- |
| `latest`         | The last release, made from `main`                         |
| `v2026.12.20`, … | A given release, to stay on it                             |
| `staging`        | What is being tested before the next release               |
| `dev`            | A build made on request, often behind `staging`: may break |

The tool follows the branch its image was made from, and tells about the newer versions of that
branch. To build the image yourself from the repository instead, which takes a few minutes:

```bash
git clone https://github.com/neithly-com/neithly-studio.git
cd neithly-studio
docker build -t neithly-studio .
```

Then use `neithly-studio` instead of the name of the image. An image built this way does not know its
version: update it from its source.

### Settings

None is required. At its first start, the tool makes its secrets and its database.

| Variable                        | Effect                                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_ADDRESS`                  | The domain of the tool, which points to the server. Caddy gets its HTTPS certificate. Without it, the tool responds over http on port 80                                           |
| `ALLOWED_HOSTS`                 | Other names the tool responds to, separated by commas, such as the name of the server in your VPN. It refuses a page served under any other name, against DNS rebinding            |
| `ENVIRONMENT_ADDRESSES`         | `public`: the tool only connects to environments on the internet, never to the server or its network. `any` by default                                                             |
| `LOG_LEVEL`                     | The level of the logs: `info` by default                                                                                                                                           |
| `UPDATE_CHECK`                  | `off`: the tool never asks GitHub whether a newer version is out. Without internet, it shows nothing anyway                                                                        |
| `UPDATE_CHANNEL`                | The branch whose newer versions the tool tells, over that of its image: `staging`, `dev`…                                                                                          |
| `UPDATER_URL`, `UPDATER_SECRET` | The updater next to the tool and its secret, together: they turn on the update button of the console (see [From the console](updates.md#from-the-console))                         |
| `GITHUB_CLIENT_ID`              | With `GITHUB_CLIENT_SECRET`: the OAuth App that lets people sign in with GitHub (see [Sign in with GitHub](accounts.md#sign-in-with-github)). Without them the button is not shown |
| `GITHUB_CLIENT_SECRET`          | The secret of that OAuth App. Keep it out of the repository                                                                                                                        |

## 3. Check

```bash
docker ps
docker logs neithly-studio
```

The container is `healthy` once the API responds.

> Valkey may log `WARNING Memory overcommit must be enabled`. It is harmless here: the tool keeps its jobs in a file that Valkey writes as it goes, and takes no snapshot, so it needs no spare memory. The compaction of that file may fail on a server short of memory, and the next try makes up for it. To silence the warning, run `echo 'vm.overcommit_memory = 1' | sudo tee /etc/sysctl.d/valkey.conf && sudo sysctl --system` on the host.

## The desktop application

The same console in a window of its own. It holds no server: the tool must run first (steps 1 to 3, then [your account](accounts.md)).

1. Download the installer from **Preferences** › **Desktop application**, or from the [last release](https://github.com/neithly-com/neithly-studio/releases/latest).
2. Open it. The installers are not signed yet, so the system warns the first time.
3. It opens `http://localhost:8080`. If your tool is elsewhere, it asks for its address; **File → Change the server…** (`Ctrl Shift S`, `Cmd Shift S` on macOS) asks again.

| System  | File                               | First opening                         |
| ------- | ---------------------------------- | ------------------------------------- |
| Windows | `.exe`                             | **More info**, then **Run anyway**    |
| macOS   | `.dmg`                             | Right-click the application, **Open** |
| Linux   | `.AppImage` (`chmod +x`, then run) |                                       |

A tool that follows `staging` or `dev` offers the installers of that branch. The application does not update itself: download the new installer after a release.

Local, the project on your computer, runs in the application only (see [Environments](environments.md#local)). The address is kept on your machine, and a link to another website opens in your browser.

## When the disk fills up

| Free space of the server | The console shows                                                                |
| ------------------------ | -------------------------------------------------------------------------------- |
| Under 2 GB               | A mark in the top bar                                                            |
| Under 500 MB             | A banner on every page: the tool may no longer save. Free space before you go on |

`df -h` and `docker system df` show what takes the room. Safe to remove:

- unused images and build caches: `docker image prune -a` and `docker builder prune`;
- old copies in the `backups` folder of the updater, keeping the latest.

> Never remove the volume `neithly-studio-data`: it holds everything. Never run `docker system prune` during an update: it removes the previous version, kept until the new one is checked.

Then run `docker restart neithly-studio` if the tool does not answer.

If the log says `refusing to start`, nothing was changed on the volume:

- _Another container already uses this volume_: two containers on one volume would corrupt the
  database. Stop the other one. A container killed without warning leaves nothing that blocks the
  next start.
- _The data comes from a newer version_: you started an older image on a volume the newer one
  migrated. Start the newer image, or restore a backup made before the update. This check exists
  from this version on; an older image does not make it.

The log also warns when `/data` is not a named volume (no `-v neithly-studio-data:/data`): the data is then
lost with the container.

## What runs in the container

| Process          | User             | Role                                                          |
| ---------------- | ---------------- | ------------------------------------------------------------- |
| Caddy            | `caddy`          | The site, and `/api`; the only one reachable from outside     |
| API              | `neithly-studio` | Projects; the only one to read the secrets of the tool        |
| Execution server | root             | Repositories, checks and Dev, each as the user of its project |
| PostgreSQL       | `postgres`       | The database of the tool, and one per project for Dev         |
| Valkey           | `valkey`         | Wakes up the workflows of Dev                                 |
