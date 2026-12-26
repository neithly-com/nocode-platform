import type { IncomingMessage, ServerResponse } from "node:http";

import { Body, Controller, Inject, Req, Res } from "@nestjs/common";
import {
  accountSchema,
  type FirstAccount,
  firstAccountSchema,
  type SignIn,
  signInSchema,
  sessionStateSchema,
} from "@repo/schemas";

import { AccountsService } from "#src/accounts/accounts.service";
import { ApiKeysService } from "#src/accounts/api-keys.service";
import { deviceCookie, isKnownDevice } from "#src/accounts/known-device";
import {
  agentOf,
  clearedSessionCookie,
  sessionCookie,
  sessionTokenOf,
} from "#src/accounts/session-cookie";
import { clientOf } from "#src/accounts/sign-in-limit";
import { keyOf, Open } from "#src/accounts/signed-in.guard";
import { Route } from "#src/routes/route";

/** The session of the browser (ADR 0039): open to all, as one comes here to sign in. */
@Controller("session")
@Open()
export class AccountsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ApiKeysService) private readonly keys: ApiKeysService,
  ) {}

  /**
   * Whether the tool has accounts, and the one the browser is signed in with, or the one an API
   * key (`Authorization: Bearer`) stands for (ADR 0051).
   */
  @Route.get(undefined, { returns: { schema: sessionStateSchema, id: "SessionState" } })
  async readSession(@Req() request: IncomingMessage) {
    const key = keyOf(request);
    const account =
      key === undefined
        ? await this.accounts.accountOf(sessionTokenOf(request))
        : await this.keys.accountOf(key);
    return {
      accounts: account !== undefined || (await this.accounts.hasAccounts()),
      account: account ?? null,
    };
  }

  /** The first account of the tool, an admin, signed in at once. */
  @Route.post("first-account", {
    returns: { schema: accountSchema, id: "Account" },
    errors: { 409: "The tool has an account already" },
  })
  async createFirstAccount(
    @Body({ schema: firstAccountSchema }) body: FirstAccount,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const { account, token } = await this.accounts.createFirst(body, agentOf(request));
    response.setHeader("Set-Cookie", sessionCookie(request, token));
    return account;
  }

  @Route.post(undefined, {
    returns: { schema: accountSchema },
    errors: { 401: "Wrong email or password", 429: "Too many failed sign-ins of this address" },
  })
  async signIn(
    @Body({ schema: signInSchema }) body: SignIn,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const { account, token, device } = await this.accounts.signIn(
      body,
      agentOf(request),
      clientOf(request),
      (candidate) => isKnownDevice(request, candidate),
    );
    response.setHeader("Set-Cookie", [
      sessionCookie(request, token),
      deviceCookie(request, device),
    ]);
    return account;
  }

  @Route.delete(undefined, { returns: { none: "Signed out, if it was signed in" } })
  async signOut(
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.accounts.signOut(sessionTokenOf(request));
    response.setHeader("Set-Cookie", clearedSessionCookie(request));
  }
}
