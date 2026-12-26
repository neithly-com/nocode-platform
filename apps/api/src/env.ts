import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { defaultExtensionsDir } from "@repo/env/tool-home";
import { OFFICIAL_REGISTRY_KEY, OFFICIAL_REGISTRY_URL } from "@repo/extensions/official-key";
import { loggerEnv } from "@repo/logger";
import { queueEnv } from "@repo/queue";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * A name as the Host header carries it, from an entry of ALLOWED_HOSTS: lowercase, without a
 * scheme, a path, a port or a final dot. A leading dot stays: it takes the subdomains too.
 */
function hostOf(entry: string) {
  return entry
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d*$/, "")
    .replace(/\.$/, "");
}

export function apiEnv(runtimeEnv: RuntimeEnv = process.env) {
  const keysSecret = z
    .string({ error: "Required in production: openssl rand -hex 32, kept apart from the database" })
    .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap");
  const executorSecret = z
    .string({
      error: "Required in production: the secret shared with the executor (pnpm bootstrap)",
    })
    .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap");
  return createEnv({
    extends: [nodeEnv(runtimeEnv), loggerEnv(runtimeEnv), dbEnv(runtimeEnv), queueEnv(runtimeEnv)],
    server: {
      PORT: z.coerce.number().int().default(3000),
      // The interface it listens on: this machine only, as the API has no accounts. The image of
      // the production stack listens on all of its own, which only Caddy reaches.
      HOST: z.string().default("127.0.0.1"),
      // The names it answers under besides localhost and IP addresses, comma separated: the
      // domain of the site in production. A page under any other name is refused (DNS rebinding).
      ALLOWED_HOSTS: z
        .string()
        .default("")
        .transform((list) =>
          list
            .split(/[\s,]+/)
            .map(hostOf)
            .filter(Boolean),
        ),
      // The addresses of environments the platform connects to. `any`: all but those no admin API
      // is at (link-local and cloud metadata, multicast, reserved). `public`: the internet only,
      // for a platform on a server whose environments are all on the internet; loopback and
      // private networks are refused too.
      ENVIRONMENT_ADDRESSES: z.enum(["any", "public"]).default("any"),
      // Seals the admin keys of the environments of the projects: 32 bytes, in hex. Without it no
      // environment can be added or read, so production refuses to start.
      ENVIRONMENT_KEYS_SECRET:
        runtimeEnv.NODE_ENV === "production" ? keysSecret : keysSecret.optional(),
      // The executor, which holds the repositories of the projects (ADR 0020), and the secret it
      // asks for. Without the secret, the repository routes answer 503.
      EXECUTOR_URL: z.url().default("http://127.0.0.1:3200"),
      // The extensions imported into the instance (ADR 0032), one folder each, which the executor
      // reads too: /data/extensions in the image.
      EXTENSIONS_DIR: z.string().default(defaultExtensionsDir()),
      EXECUTOR_SECRET:
        runtimeEnv.NODE_ENV === "production" ? executorSecret : executorSecret.optional(),
      // The screens of extensions (ADR 0090): `official` (the default) draws only those of extensions
      // the signed registry vouches for; `all` opens the door to others and is not offered yet.
      EXTENSION_SCREENS: z.enum(["official", "all"]).default("official"),
      // The signed registry of official extensions (ADR 0090): the raw Ed25519 public key that checks
      // it, in the code of the tool by default, and where the tool reads it every hour. The last good
      // copy is kept beside EXTENSIONS_DIR. `off` reads nothing from the network.
      EXTENSION_REGISTRY_KEY: z.string().min(1).default(OFFICIAL_REGISTRY_KEY),
      EXTENSION_REGISTRY_URL: z.union([z.literal("off"), z.url()]).default(OFFICIAL_REGISTRY_URL),
      // A copy that comes with the image: used until a fresher one was read. Optional.
      EXTENSION_REGISTRY_BUNDLED: z.string().min(1).optional(),
      // Reads this file and nothing else (an air-gapped installation, tests): no fetch, no kept copy.
      EXTENSION_REGISTRY_FILE: z.string().min(1).optional(),
      // The index of the marketplace (ADR 0051), published by the registration repository.
      MARKETPLACE_URL: z
        .url()
        .default("https://neithly-com.github.io/neithly-studio-registry/index.json"),
      // What the image is (ADR 0040), given by the workflow that publishes it: an image built by
      // hand, or the tool run from a clone, has none and does not know its version.
      TOOL_VERSION: z.string().optional(),
      TOOL_COMMIT: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      TOOL_CHANNEL: z.string().optional(),
      // The OAuth App of the owner, to sign in with GitHub (ADR 0039). Both, or none: without them
      // the button is not offered. Its callback is `<the address of the tool>/api/session/github/callback`.
      GITHUB_CLIENT_ID: z.string().min(1).optional(),
      GITHUB_CLIENT_SECRET: z.string().min(1).optional(),
      // The updater beside the tool and its secret (ADR 0046). Both, or none: without them the
      // console offers no update button.
      UPDATER_URL: z.url().optional(),
      UPDATER_SECRET: z.string().min(16).optional(),
      // `off`: never ask GitHub whether a newer version is out, for an instance kept offline.
      UPDATE_CHECK: z.enum(["on", "off"]).default("on"),
      // The branch whose newer versions are told, over the image's own: `main` follows releases.
      UPDATE_CHANNEL: z
        .string()
        .regex(/^[A-Za-z0-9._/-]{1,200}$/)
        .optional(),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type ApiEnv = ReturnType<typeof apiEnv>;

export const ENV = Symbol("ENV");

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => apiEnv() }],
  exports: [ENV],
})
export class EnvModule {}
