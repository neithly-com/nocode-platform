import type { IncomingMessage, ServerResponse } from "node:http";

import { Body, Controller, Inject, Param, Req, Res } from "@nestjs/common";
import {
  accountSchema,
  type Avatar,
  avatarParams,
  type AvatarParams,
  avatarSchema,
  type ChangeEmail,
  changeEmailSchema,
  type ChangePassword,
  changePasswordSchema,
  type DeleteAccount,
  deleteAccountSchema,
  type Profile,
  profileSchema,
  securityLogSchema,
  sessionInfoParams,
  type SessionInfoParams,
  sessionsSchema,
} from "@repo/schemas";

import { AccountSettingsService } from "#src/accounts/account-settings.service";
import { AvatarsService } from "#src/accounts/avatars.service";
import { SecurityLog } from "#src/accounts/security-log";
import { agentOf, clearedSessionCookie, sessionTokenOf } from "#src/accounts/session-cookie";
import { type SignedInRequest, signedInAccount } from "#src/accounts/signed-in.guard";
import { refuse } from "#src/refusals";
import { Route } from "#src/routes/route";

/** A person reads their own log whole, as before: the newest hundred. */
const OWN_LOG_PAGE = 100;

/**
 * What a person does to their own account (ADR 0061), whatever their role: it is theirs. None of
 * it is for an API key, which a leak must not turn into the account itself.
 */
@Controller()
export class AccountSettingsController {
  constructor(
    @Inject(AccountSettingsService) private readonly settings: AccountSettingsService,
    @Inject(AvatarsService) private readonly avatars: AvatarsService,
    @Inject(SecurityLog) private readonly log: SecurityLog,
  ) {}

  @Route.patch("account", {
    access: "reader",
    noKeys: true,
    returns: { schema: accountSchema },
  })
  updateProfile(
    @Body({ schema: profileSchema }) { name }: Profile,
    @Req() request: SignedInRequest,
  ) {
    return this.settings.rename(signedInAccount(request), name, agentOf(request));
  }

  /** The other sessions are closed: someone else who had the account is out. */
  @Route.put("account/password", {
    access: "reader",
    noKeys: true,
    returns: { none: "The password is changed, the other sessions closed" },
    errors: { 403: "The current password is wrong", 429: "Too many wrong current passwords" },
  })
  async changePassword(
    @Body({ schema: changePasswordSchema }) body: ChangePassword,
    @Req() request: SignedInRequest,
  ) {
    await this.settings.changePassword(
      signedInAccount(request),
      sessionTokenOf(request),
      body,
      agentOf(request),
    );
  }

  @Route.put("account/email", {
    access: "reader",
    noKeys: true,
    returns: { schema: accountSchema },
    errors: { 409: "An account has this email address already" },
  })
  changeEmail(
    @Body({ schema: changeEmailSchema }) body: ChangeEmail,
    @Req() request: SignedInRequest,
  ) {
    return this.settings.changeEmail(signedInAccount(request), body, agentOf(request));
  }

  @Route.get("account/sessions", {
    access: "reader",
    noKeys: true,
    returns: { schema: sessionsSchema, id: "OpenSessions" },
  })
  async listOpenSessions(@Req() request: SignedInRequest) {
    return {
      sessions: await this.settings.sessions(signedInAccount(request), sessionTokenOf(request)),
    };
  }

  /** Signs out every device, this one too. */
  @Route.delete("account/sessions", {
    access: "reader",
    noKeys: true,
    returns: { none: "Every session is closed" },
  })
  async closeAllSessions(
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.settings.closeAllSessions(signedInAccount(request), agentOf(request));
    response.setHeader("Set-Cookie", clearedSessionCookie(request));
  }

  @Route.delete("account/sessions/:sessionId", {
    access: "reader",
    noKeys: true,
    returns: { none: "The session is closed" },
    errors: { 404: "The account has no such session" },
  })
  async closeOpenSession(
    @Param({ schema: sessionInfoParams }) { sessionId }: SessionInfoParams,
    @Req() request: SignedInRequest,
  ) {
    if (
      !(await this.settings.closeSession(signedInAccount(request), sessionId, agentOf(request)))
    ) {
      throw refuse.notFound("no_such_session", "No such session");
    }
  }

  @Route.get("account/security-log", {
    access: "reader",
    returns: { schema: securityLogSchema, id: "SecurityLog" },
  })
  async readOwnSecurityLog(@Req() request: SignedInRequest) {
    return this.log.read(signedInAccount(request).id, {}, OWN_LOG_PAGE);
  }

  @Route.delete("account", {
    access: "reader",
    noKeys: true,
    returns: { none: "The account is deleted, with its sessions and keys" },
    errors: { 409: "It is the last admin" },
  })
  async deleteOwnAccount(
    @Body({ schema: deleteAccountSchema }) body: DeleteAccount,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.settings.remove(signedInAccount(request), body);
    response.setHeader("Set-Cookie", clearedSessionCookie(request));
  }

  @Route.put("account/avatar", {
    access: "reader",
    noKeys: true,
    returns: { schema: accountSchema },
  })
  setAvatar(@Body({ schema: avatarSchema }) body: Avatar, @Req() request: SignedInRequest) {
    return this.avatars.set(signedInAccount(request).id, body);
  }

  @Route.delete("account/avatar", {
    access: "reader",
    noKeys: true,
    returns: { schema: accountSchema },
  })
  removeAvatar(@Req() request: SignedInRequest) {
    return this.avatars.remove(signedInAccount(request).id);
  }

  /** An image, to an `<img>`: whoever is signed in sees everyone's, as the people list does. */
  @Route.get("avatars/:accountId", {
    returns: { raw: "The image (or a redirect to GitHub's)" },
    errors: { 404: "No image: the console draws the initials" },
  })
  async readAvatar(
    @Param({ schema: avatarParams }) { accountId }: AvatarParams,
    @Req() _request: IncomingMessage,
    @Res() response: ServerResponse,
  ) {
    const avatar = await this.avatars.read(accountId);
    if (!avatar) throw refuse.notFound("no_such_avatar", "No image");
    if (avatar.kind === "redirect") {
      response.writeHead(302, { location: avatar.url, "cache-control": "private, max-age=3600" });
    } else {
      response.writeHead(200, {
        "content-type": avatar.contentType,
        "content-length": avatar.data.length,
        // The address holds the version: a new image is a new address.
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      });
      response.write(avatar.data);
    }
    response.end();
  }
}
