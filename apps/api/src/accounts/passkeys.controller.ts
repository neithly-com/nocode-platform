import type { IncomingMessage, ServerResponse } from "node:http";

import { Body, Controller, Inject, Param, Req, Res } from "@nestjs/common";
import {
  accountSchema,
  passkeyOptionsSchema,
  passkeyParams,
  type PasskeyParams,
  passkeySchema,
  passkeySignInSchema,
  type PasskeySignIn,
  passkeysSchema,
  registerPasskeySchema,
  type RegisterPasskey,
} from "@repo/schemas";

import { PasskeysService } from "#src/accounts/passkeys.service";
import { agentOf, sessionCookie } from "#src/accounts/session-cookie";
import { type SignedInRequest, signedInAccount } from "#src/accounts/signed-in.guard";
import { refuse } from "#src/refusals";
import { Route } from "#src/routes/route";

/**
 * The passkeys (ADR 0039). Signing in with one is open, as one comes here to sign in; making,
 * listing and removing one is for the person signed in, whatever their role: it is their own.
 */
@Controller()
export class PasskeysController {
  constructor(@Inject(PasskeysService) private readonly passkeys: PasskeysService) {}

  @Route.post("session/passkeys/options", {
    access: "open",
    returns: { schema: passkeyOptionsSchema, id: "PasskeyOptions", status: 200 },
  })
  async startPasskeySignIn(@Req() request: IncomingMessage) {
    return this.passkeys.signInOptions(request);
  }

  @Route.post("session/passkeys", {
    access: "open",
    returns: { schema: accountSchema },
    errors: { 401: "The passkey is not known, or did not verify" },
  })
  async signInWithPasskey(
    @Body({ schema: passkeySignInSchema }) body: PasskeySignIn,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const { account, token } = await this.passkeys.signIn(request, body);
    response.setHeader("Set-Cookie", sessionCookie(request, token));
    return account;
  }

  @Route.get("account/passkeys", {
    access: "reader",
    returns: { schema: passkeysSchema, id: "Passkeys" },
  })
  async listPasskeys(@Req() request: SignedInRequest) {
    return { passkeys: await this.passkeys.list(signedInAccount(request)) };
  }

  @Route.post("account/passkeys/options", {
    access: "reader",
    noKeys: true,
    returns: { schema: passkeyOptionsSchema, status: 200 },
  })
  async startPasskey(@Req() request: SignedInRequest) {
    return this.passkeys.registrationOptions(signedInAccount(request), request);
  }

  @Route.post("account/passkeys", {
    access: "reader",
    noKeys: true,
    returns: { schema: passkeySchema, id: "Passkey" },
    errors: { 400: "The passkey did not verify, or its request ended" },
  })
  async addPasskey(
    @Body({ schema: registerPasskeySchema }) body: RegisterPasskey,
    @Req() request: SignedInRequest,
  ) {
    return this.passkeys.register(signedInAccount(request), request, body);
  }

  @Route.delete("account/passkeys/:passkeyId", {
    access: "reader",
    noKeys: true,
    returns: { none: "The passkey is removed" },
    errors: { 404: "The account has no such passkey" },
  })
  async removePasskey(
    @Param({ schema: passkeyParams }) { passkeyId }: PasskeyParams,
    @Req() request: SignedInRequest,
  ) {
    if (!(await this.passkeys.remove(signedInAccount(request), passkeyId, agentOf(request)))) {
      throw refuse.notFound("no_such_passkey", "No such passkey");
    }
  }
}
