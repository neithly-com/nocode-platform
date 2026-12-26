import type { IncomingMessage, ServerResponse } from "node:http";

import { Body, Controller, Inject, Param, Query, Req, Res } from "@nestjs/common";
import {
  type AcceptInvitation,
  acceptInvitationSchema,
  type Account,
  accountSchema,
  createdInvitationSchema,
  createdPasswordResetSchema,
  invitationParams,
  type InvitationParams,
  invitationsSchema,
  invitationStateSchema,
  invitationToken,
  type InvitationToken,
  type NewInvitation,
  newInvitationSchema,
  type NewPasswordReset,
  newPasswordResetSchema,
  type NewRole,
  newRoleSchema,
  passwordResetStateSchema,
  peopleSchema,
  personParams,
  type PersonParams,
  personSchema,
  type ResetPassword,
  resetPasswordSchema,
  type SecurityLogQuery,
  securityLogQuerySchema,
  securityLogSchema,
} from "@repo/schemas";

import { PasswordResetsService } from "#src/accounts/password-resets.service";
import { PeopleService } from "#src/accounts/people.service";
import { SecurityLog } from "#src/accounts/security-log";
import { agentOf, sessionCookie } from "#src/accounts/session-cookie";
import { Owner, Route } from "#src/routes/route";

/** The people of the tool and their invitations (ADR 0039): the admins alone. */
@Controller()
export class PeopleController {
  constructor(
    @Inject(PeopleService) private readonly people: PeopleService,
    @Inject(PasswordResetsService) private readonly resets: PasswordResetsService,
    @Inject(SecurityLog) private readonly log: SecurityLog,
  ) {}

  @Route.get("people", {
    access: "admin",
    returns: { schema: peopleSchema, id: "People" },
    errors: { 403: "Only an admin" },
  })
  async listPeople() {
    return { people: await this.people.list() };
  }

  /** Their role and their projects, at once: the next request of that person is read with them. */
  @Route.patch("people/:accountId", {
    access: "admin",
    returns: { schema: personSchema, id: "Person" },
    errors: {
      409: "It would leave the tool with no admin",
      404: "No such person, or a project that is gone",
    },
  })
  setPersonRole(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Body({ schema: newRoleSchema }) body: NewRole,
    @Owner() admin: Account,
  ) {
    return this.people.setRole(accountId, body, admin);
  }

  @Route.post("people/:accountId/disable", {
    access: "admin",
    returns: { schema: personSchema, status: 200 },
    errors: { 409: "Themselves, or the last admin" },
  })
  disablePerson(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Owner() admin: Account,
  ) {
    return this.people.setDisabled(accountId, true, admin);
  }

  @Route.post("people/:accountId/enable", {
    access: "admin",
    returns: { schema: personSchema, status: 200 },
  })
  enablePerson(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Owner() admin: Account,
  ) {
    return this.people.setDisabled(accountId, false, admin);
  }

  /** The admin role goes to them, and the caller steps down to developer, in one move. */
  @Route.post("people/:accountId/hand-over", {
    access: "admin",
    returns: { schema: personSchema, status: 200 },
    errors: { 409: "Themselves, or an account that is disabled" },
  })
  handOverAdmin(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Owner() admin: Account,
  ) {
    return this.people.handOver(accountId, admin);
  }

  /** The link is in the answer, once: only its hash is kept. */
  @Route.post("people/:accountId/password-reset", {
    access: "admin",
    returns: { schema: createdPasswordResetSchema },
    errors: { 404: "No such person" },
  })
  createPasswordReset(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Body({ schema: newPasswordResetSchema }) { force }: NewPasswordReset,
    @Owner() admin: Account,
  ) {
    return this.resets.create(accountId, admin.id, force);
  }

  @Route.get("people-security-log", {
    access: "admin",
    returns: { schema: securityLogSchema },
  })
  async readSecurityLog(@Query({ schema: securityLogQuerySchema }) query: SecurityLogQuery) {
    return this.log.read(undefined, query);
  }

  /** What the page of a reset link shows: open, as its owner cannot sign in. */
  @Route.get("session/password-resets/:token", {
    access: "open",
    returns: { schema: passwordResetStateSchema, id: "PasswordResetState" },
    errors: { 404: "Unknown, used or ended" },
  })
  readPasswordReset(@Param({ schema: invitationToken }) { token }: InvitationToken) {
    return this.resets.read(token);
  }

  /** The new password, and the person signed in with it. */
  @Route.post("session/password-resets", {
    access: "open",
    returns: { schema: accountSchema },
    errors: { 404: "Unknown, used or ended" },
  })
  async resetPassword(
    @Body({ schema: resetPasswordSchema }) body: ResetPassword,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const { account, token } = await this.resets.use(body, agentOf(request));
    response.setHeader("Set-Cookie", sessionCookie(request, token));
    return account;
  }

  @Route.delete("people/:accountId", {
    access: "admin",
    returns: { none: "Removed, and signed out everywhere" },
    errors: { 409: "It would leave the tool with no admin" },
  })
  async removePerson(
    @Param({ schema: personParams }) { accountId }: PersonParams,
    @Owner() admin: Account,
  ) {
    await this.people.remove(accountId, admin.id);
  }

  @Route.get("invitations", {
    access: "admin",
    returns: { schema: invitationsSchema, id: "Invitations" },
  })
  async listInvitations() {
    return { invitations: await this.people.pending() };
  }

  @Route.post("invitations", {
    access: "admin",
    returns: { schema: createdInvitationSchema, id: "CreatedInvitation" },
    errors: { 404: "A project that is gone" },
  })
  createInvitation(
    @Body({ schema: newInvitationSchema }) body: NewInvitation,
    @Owner() admin: Account,
  ) {
    return this.people.invite(admin, body);
  }

  @Route.delete("invitations/:invitationId", {
    access: "admin",
    returns: { none: "Revoked" },
    errors: { 404: "No such invitation" },
  })
  async revokeInvitation(
    @Param({ schema: invitationParams }) { invitationId }: InvitationParams,
    @Owner() admin: Account,
  ) {
    await this.people.revoke(invitationId, admin);
  }

  /** What the page of an invitation shows: open, as its owner has no account yet. */
  @Route.get("session/invitations/:token", {
    access: "open",
    returns: { schema: invitationStateSchema, id: "InvitationState" },
    errors: { 404: "Unknown, used or ended" },
  })
  readInvitation(@Param({ schema: invitationToken }) { token }: InvitationToken) {
    return this.people.previewOf(token);
  }

  /** The account of an invitation, signed in at once. */
  @Route.post("session/invitations", {
    access: "open",
    returns: { schema: accountSchema },
    errors: { 404: "Unknown, used or ended", 409: "An account has this email address already" },
  })
  async acceptInvitation(
    @Body({ schema: acceptInvitationSchema }) body: AcceptInvitation,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const { account, token } = await this.people.accept(body, agentOf(request));
    response.setHeader("Set-Cookie", sessionCookie(request, token));
    return account;
  }
}
