import { Inject, Injectable, Logger } from "@nestjs/common";
import { request } from "undici";
import { z } from "zod";

import { type ApiEnv, ENV } from "#src/env";
import { messageOf } from "#src/projects/background";

/** Who GitHub says signed in: its number, its login, and a verified address if it has one. */
export type GithubIdentity = {
  id: number;
  login: string;
  name: string;
  email: string | null;
};

const tokenSchema = z.object({ access_token: z.string().min(1) });
const userSchema = z.object({ id: z.number(), login: z.string(), name: z.string().nullish() });
const emailsSchema = z.array(
  z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() }),
);

/** GitHub refused, or did not answer. */
export class GithubFailed extends Error {}

/**
 * The OAuth App of the owner (ADR 0039): the address to send the browser to, and what the code it
 * comes back with is worth. The tests replace it: nothing of theirs reaches GitHub.
 */
@Injectable()
export class GithubClient {
  private readonly logger = new Logger(GithubClient.name);
  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  enabled() {
    return this.env.GITHUB_CLIENT_ID !== undefined && this.env.GITHUB_CLIENT_SECRET !== undefined;
  }

  authorizeUrl(redirectUri: string, state: string) {
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", this.env.GITHUB_CLIENT_ID ?? "");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("state", state);
    // The profile, and the addresses: an invitation takes the verified one for the new account.
    url.searchParams.set("scope", "read:user user:email");
    // Nobody signs up with GitHub here: an account exists, or an invitation makes it.
    url.searchParams.set("allow_signup", "false");
    return url.toString();
  }

  private async json<T>(
    schema: z.ZodType<T>,
    url: string,
    options: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string },
  ): Promise<T> {
    try {
      const response = await request(url, {
        ...options,
        headers: {
          accept: "application/json",
          "user-agent": "neithly-studio",
          ...options?.headers,
        },
        headersTimeout: 10_000,
        bodyTimeout: 10_000,
      });
      const body: unknown = await response.body.json();
      if (response.statusCode >= 400)
        throw new GithubFailed(`GitHub answered ${response.statusCode}`);
      return schema.parse(body);
    } catch (error) {
      throw error instanceof GithubFailed ? error : new GithubFailed("GitHub did not answer");
    }
  }

  async identityOf(code: string, redirectUri: string): Promise<GithubIdentity> {
    const { access_token: token } = await this.json(
      tokenSchema,
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: this.env.GITHUB_CLIENT_ID,
          client_secret: this.env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: redirectUri,
        }),
      },
    );
    const auth = { authorization: `Bearer ${token}` };
    const user = await this.json(userSchema, "https://api.github.com/user", { headers: auth });
    const emails = await this.json(emailsSchema, "https://api.github.com/user/emails", {
      headers: auth,
    }).catch((error: unknown) => {
      this.logger.warn(`The emails of a GitHub account are not read: ${messageOf(error)}`);
      return [];
    });
    const address = emails.find((one) => one.primary && one.verified);
    return {
      id: user.id,
      login: user.login,
      name: user.name?.trim() || user.login,
      email: address?.email.toLowerCase() ?? null,
    };
  }
}
