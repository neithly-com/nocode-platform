import type { IncomingMessage, ServerResponse } from "node:http";

import { Controller, Inject, Query, Req, Res } from "@nestjs/common";
import {
  type GithubCallbackQuery,
  githubAccountSchema,
  githubCallbackQuery,
  type GithubStartQuery,
  githubStartQuery,
  githubStatusSchema,
} from "@repo/schemas";

import { GithubService } from "#src/accounts/github.service";
import { agentOf, sessionCookie } from "#src/accounts/session-cookie";
import { type SignedInRequest, signedInAccount } from "#src/accounts/signed-in.guard";
import { Route } from "#src/routes/route";

/** The cookie that holds the state of the trip to GitHub, in the browser that started it. */
const STATE_COOKIE = "neithly_studio_github";

function stateOf(request: Pick<IncomingMessage, "headers">) {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === STATE_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

const stateCookie = (request: Pick<IncomingMessage, "headers">, value: string, seconds: number) =>
  [
    `${STATE_COOKIE}=${value}`,
    // Lax, so that it comes back with the redirect of GitHub, a navigation from another site.
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${seconds}`,
    ...(request.headers["x-forwarded-proto"] === "https" ? ["Secure"] : []),
  ].join("; ");

/**
 * Sign in with GitHub (ADR 0039). The two routes of the trip are navigations of the browser, so
 * they answer with redirects to the console, which says the result (`?github=`).
 */
@Controller()
export class GithubController {
  constructor(@Inject(GithubService) private readonly github: GithubService) {}

  @Route.get("session/github", {
    access: "open",
    returns: { schema: githubStatusSchema, id: "GithubStatus" },
  })
  readGithubSignIn() {
    return { enabled: this.github.enabled() };
  }

  /** Sends the browser to GitHub, to sign in, to link its account, or to accept an invitation. */
  @Route.get("session/github/start", {
    access: "open",
    returns: { redirect: "To GitHub, or back to the console if it is not offered" },
  })
  async startGithub(
    @Query({ schema: githubStartQuery }) query: GithubStartQuery,
    @Req() request: IncomingMessage,
    @Res() response: ServerResponse,
  ) {
    const trip = this.github.enabled()
      ? await this.github.start(request, query.intent, query.token)
      : undefined;
    if (!trip) {
      response.writeHead(302, { location: "/?github=refused" }).end();
      return;
    }
    response
      .writeHead(302, { location: trip.url, "set-cookie": stateCookie(request, trip.state, 600) })
      .end();
  }

  /** Where GitHub sends the browser back, with its code: the end of the trip. */
  @Route.get("session/github/callback", {
    access: "open",
    returns: { redirect: "Back to the console, with the result in `?github=`" },
  })
  async finishGithub(
    @Query({ schema: githubCallbackQuery }) query: GithubCallbackQuery,
    @Req() request: IncomingMessage,
    @Res() response: ServerResponse,
  ) {
    const end = await this.github.finish(request, query, stateOf(request));
    response
      .writeHead(302, {
        location: end.to,
        "set-cookie": [
          stateCookie(request, "", 0),
          ...(end.session ? [sessionCookie(request, end.session)] : []),
        ],
      })
      .end();
  }

  @Route.get("account/github", {
    access: "reader",
    returns: { schema: githubAccountSchema, id: "GithubAccount" },
  })
  async readGithubAccount(@Req() request: SignedInRequest) {
    return this.github.linked(signedInAccount(request).id);
  }

  @Route.delete("account/github", {
    access: "reader",
    noKeys: true,
    returns: { none: "GitHub is unlinked" },
    errors: { 409: "The account has no password and no passkey" },
  })
  async unlinkGithub(@Req() request: SignedInRequest) {
    await this.github.unlink(signedInAccount(request).id, agentOf(request));
  }
}
