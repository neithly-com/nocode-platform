import { z } from "zod";

import { say } from "./say";

// The accounts of the tool and their sessions (ADR 0039), as its API and its pages share them.

/** The shortest password; no rule of composition, which only makes people write it down. */
export const PASSWORD_MIN = 8;
/** scrypt reads all of it: a bound, so that a huge one costs nothing. */
export const PASSWORD_MAX = 200;

export const ROLES = ["admin", "developer", "reader"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

const emailSchema = z
  .email({ error: () => say("common.email") })
  .max(320)
  .transform((email) => email.toLowerCase());

/** The rule of a new password, which a form checks before it sends (a sign-in has none). */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, { error: () => say("account.password") })
  .max(PASSWORD_MAX, { error: () => say("common.maxCharacters", { max: String(PASSWORD_MAX) }) });

export const accountSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: roleSchema,
  /** The address of its image, or null for the initials (ADR 0061). */
  avatarUrl: z.string().nullable(),
  /** False for an account GitHub made: it asks no current password to set one. */
  hasPassword: z.boolean(),
});
export type Account = z.infer<typeof accountSchema>;

/**
 * Where the browser stands: `accounts` false while the tool has none (the first one is to make),
 * and the account it is signed in with, if any.
 */
export const sessionStateSchema = z.object({
  accounts: z.boolean(),
  account: accountSchema.nullable(),
});
export type SessionState = z.infer<typeof sessionStateSchema>;

export const firstAccountSchema = z.object({
  email: emailSchema,
  name: z
    .string()
    .trim()
    .min(1, { error: () => say("account.name") })
    .max(100, { error: () => say("account.name") }),
  password: passwordSchema,
});
export type FirstAccount = z.output<typeof firstAccountSchema>;

/** No rule on the password here: one made before a rule changed still signs in. */
export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export type SignIn = z.output<typeof signInSchema>;

/** A person of the tool, as the admins see them. */
/** No `hasPassword`: an admin has no use of it, and what they read holds nothing of the secret. */
export const personSchema = accountSchema.omit({ hasPassword: true }).extend({
  createdAt: z.iso.datetime(),
  /** An admin turned it off (ADR 0061): it signs in nowhere. */
  disabled: z.boolean(),
  /** The projects they are assigned to (ADR 0066); an admin reaches the others too. */
  projectIds: z.array(z.uuid()),
});
export const peopleSchema = z.object({ people: z.array(personSchema) });
export type Person = z.infer<typeof personSchema>;

export const personParams = z.object({ accountId: z.uuid() });
export type PersonParams = z.output<typeof personParams>;

/** The projects someone is assigned to, as a form sends them: a bound, not a limit of the tool. */
const projectIdsSchema = z.array(z.uuid()).max(1000);

/** A role, and the projects that replace theirs, both at once (ADR 0066); none sent: kept. */
export const newRoleSchema = z.object({
  role: roleSchema,
  projectIds: projectIdsSchema.optional(),
});
export type NewRole = z.output<typeof newRoleSchema>;

/** The longest an invitation stays valid, in days: a link left in a chat does not live for ever. */
export const INVITATION_DAYS = 7;

/** The account it makes is assigned to `projectIds`; an admin needs none, so they are left out. */
export const newInvitationSchema = z.object({
  role: roleSchema,
  projectIds: projectIdsSchema.default([]),
});
export type NewInvitation = z.output<typeof newInvitationSchema>;

/** A pending invitation, as the admins see it (ADR 0066). */
export const invitationSchema = z.object({
  id: z.uuid(),
  role: roleSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  projectIds: z.array(z.uuid()),
  /** The name of the admin who made it. */
  createdBy: z.string(),
  /**
   * The secret of the link, `/invitations/<token>` in the console; null for one the tool cannot
   * open any more (made before it kept them, or with another secret), which still works.
   */
  token: z.string().nullable(),
});
export const invitationsSchema = z.object({ invitations: z.array(invitationSchema) });
export const createdInvitationSchema = invitationSchema.extend({
  token: z.string(),
});
export const invitationParams = z.object({ invitationId: z.uuid() });
export type InvitationParams = z.output<typeof invitationParams>;
export type Invitation = z.infer<typeof invitationSchema>;

/** What the page of an invitation shows before the account is made. */
export const invitationStateSchema = z.object({
  role: roleSchema,
  /** The name of the admin who made the link. */
  invitedBy: z.string(),
  /** How many projects the link opens; an admin's, or one with none chosen, opens none. */
  projectCount: z.number().int().nonnegative(),
  /** The first three, by name: past them the page says how many more, never a long list. */
  projectNames: z.array(z.string()).max(3),
});
export const invitationToken = z.object({ token: z.string().min(20).max(200) });
export type InvitationToken = z.output<typeof invitationToken>;

export const acceptInvitationSchema = firstAccountSchema.extend({
  token: invitationToken.shape.token,
});
export type AcceptInvitation = z.output<typeof acceptInvitationSchema>;

// The basics of an account (ADR 0061).

/** The current password is asked when the account has one: the session alone is not enough. */
const currentPasswordSchema = z.string().min(1).max(PASSWORD_MAX).optional();

export const profileSchema = z.object({
  name: firstAccountSchema.shape.name,
});
export type Profile = z.output<typeof profileSchema>;

export const changePasswordSchema = z.object({
  currentPassword: currentPasswordSchema,
  password: passwordSchema,
});
export type ChangePassword = z.output<typeof changePasswordSchema>;

export const changeEmailSchema = z.object({
  email: emailSchema,
  currentPassword: currentPasswordSchema,
});
export type ChangeEmail = z.output<typeof changeEmailSchema>;

export const deleteAccountSchema = z.object({ password: currentPasswordSchema });
export type DeleteAccount = z.output<typeof deleteAccountSchema>;

/** How long a link to reset a password lasts, in minutes. */
export const PASSWORD_RESET_MINUTES = 60;

/** `force` signs the person out everywhere and stops their password at once, not only on use. */
export const newPasswordResetSchema = z.object({ force: z.boolean().default(false) });
export type NewPasswordReset = z.output<typeof newPasswordResetSchema>;

export const createdPasswordResetSchema = z.object({
  /** The secret of the link, `/password-resets/<token>` in the console; shown once. */
  token: z.string(),
  expiresAt: z.iso.datetime(),
});

export const passwordResetStateSchema = z.object({ email: z.string() });

export const resetPasswordSchema = z.object({
  token: invitationToken.shape.token,
  password: passwordSchema,
});
export type ResetPassword = z.output<typeof resetPasswordSchema>;

export const sessionInfoSchema = z.object({
  id: z.string(),
  current: z.boolean(),
  userAgent: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export const sessionsSchema = z.object({ sessions: z.array(sessionInfoSchema) });
export type SessionInfo = z.infer<typeof sessionInfoSchema>;
export const sessionInfoParams = z.object({ sessionId: z.string().min(1).max(100) });
export type SessionInfoParams = z.output<typeof sessionInfoParams>;

export const SECURITY_EVENTS = [
  "sign_in",
  "sign_in_refused",
  "password_changed",
  "password_reset_made",
  "password_reset_forced",
  "password_reset_used",
  "email_changed",
  "name_changed",
  "sessions_closed",
  "github_linked",
  "github_unlinked",
  "passkey_added",
  "passkey_removed",
  "role_changed",
  "projects_changed",
  "account_disabled",
  "account_enabled",
  "admin_handed_over",
  "account_deleted",
  // A way in that makes no sign-in: a link that opens an account, a key that works with no password
  // (D4, campaign 3).
  "invitation_created",
  "invitation_revoked",
  "account_created",
  "api_key_created",
  "api_key_deleted",
  // What an admin did to someone who signs in to an application of a project (ADR 0069): said on
  // the admin, as that person has no account here.
  "app_role_given",
  "app_role_removed",
  "app_person_blocked",
  "app_person_unblocked",
] as const;

export const securityEventSchema = z.object({
  id: z.uuid(),
  kind: z.enum(SECURITY_EVENTS),
  /** The address of the account it happened to, as it was then. */
  email: z.string(),
  /** Their name and image now; null once the account is gone. */
  accountName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** Their name, when an admin did it to someone else. */
  actorName: z.string().nullable(),
  /** The new role, the new address: what the sentence holds. */
  detail: z.string().nullable(),
  userAgent: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export const securityLogSchema = z.object({
  /** One page, in the order asked. */
  events: z.array(securityEventSchema),
  /** How many events match the query, over the whole log: the page holds only some of them. */
  total: z.number().int().min(0),
});

export const SECURITY_LOG_SORTS = ["when", "person", "event", "actor"] as const;
export const SECURITY_LOG_PERIODS = ["24h", "7d", "30d"] as const;
export const SECURITY_LOG_PAGE = 50;

/** A list of values in one parameter, with commas; each one is checked by the schema it feeds. */
const commaList = z
  .string()
  .max(1000)
  .transform((value) => value.split(",").filter(Boolean));

/**
 * What the admins ask of the log of everyone: a search, filters and an order, applied to the whole
 * log (not to the page read), and the page by its offset. The newest come first by default.
 */
export const securityLogQuerySchema = z.object({
  /** Words found in the name, the address, the event, its detail, the author or the browser. */
  q: z.string().trim().max(200).optional(),
  kind: commaList.pipe(z.array(z.enum(SECURITY_EVENTS)).max(SECURITY_EVENTS.length)).optional(),
  /** The accounts the events are about. */
  account: commaList.pipe(z.array(z.uuid()).max(50)).optional(),
  /** The accounts that did them. */
  actor: commaList.pipe(z.array(z.uuid()).max(50)).optional(),
  /** A span back from now. */
  period: z.enum(SECURITY_LOG_PERIODS).optional(),
  sort: z.enum(SECURITY_LOG_SORTS).default("when"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type SecurityLogQuery = z.output<typeof securityLogQuerySchema>;
export type SecurityEvent = z.infer<typeof securityEventSchema>;

/** The image is shrunk by the console first: this bounds what the API accepts, not what it asks. */
export const AVATAR_MAX_BYTES = 256 * 1024;
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const avatarSchema = z.object({
  contentType: z.enum(AVATAR_TYPES),
  /** The bytes, in base64. */
  data: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .max(Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 4),
});
export type Avatar = z.output<typeof avatarSchema>;
export const avatarParams = z.object({ accountId: z.uuid() });
export type AvatarParams = z.output<typeof avatarParams>;

// The passkeys (ADR 0039): the browser asks the API for options, its authenticator answers them,
// and the answer, which the API verifies, is sent back. The shape of that answer is the
// authenticator's (WebAuthn): the API hands it to the library that checks it, which refuses
// what is not one.

const webauthnResponseSchema = z.looseObject({ id: z.string().min(1).max(1024) });

/** A passkey of the account, as its owner sees it; the key itself is never sent. */
export const passkeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export const passkeysSchema = z.object({ passkeys: z.array(passkeySchema) });
export type Passkey = z.infer<typeof passkeySchema>;
export const passkeyParams = z.object({ passkeyId: z.uuid() });
export type PasskeyParams = z.output<typeof passkeyParams>;

/** An API key of the account, as its list shows it: never the key itself (ADR 0051). */
export const apiKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The first characters of the key, to tell it from the others. */
  prefix: z.string(),
  readOnly: z.boolean(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export const apiKeysSchema = z.object({ apiKeys: z.array(apiKeySchema) });
export type ApiKey = z.infer<typeof apiKeySchema>;
export const apiKeyParams = z.object({ apiKeyId: z.uuid() });
export type ApiKeyParams = z.output<typeof apiKeyParams>;

export const newApiKeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => say("account.name") })
    .max(100, { error: () => say("account.name") }),
  /** The key only reads, whatever the role of the account. */
  readOnly: z.boolean().default(false),
});
export type NewApiKey = z.output<typeof newApiKeySchema>;

/** A key just made: the only time its text is given. */
export const createdApiKeySchema = apiKeySchema.extend({ key: z.string() });

/**
 * What the browser needs to ask its authenticator, and the id of the challenge the API keeps for
 * the answer (it lasts a few minutes, and serves once).
 */
export const passkeyOptionsSchema = z.object({
  challengeId: z.string(),
  options: z.looseObject({ challenge: z.string() }),
});

export const newPasskeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => say("account.name") })
    .max(100, { error: () => say("account.name") }),
});

export const registerPasskeySchema = newPasskeySchema.extend({
  challengeId: z.string().min(1).max(100),
  response: webauthnResponseSchema,
});
export type RegisterPasskey = z.output<typeof registerPasskeySchema>;

export const passkeySignInSchema = z.object({
  challengeId: z.string().min(1).max(100),
  response: webauthnResponseSchema,
});
export type PasskeySignIn = z.output<typeof passkeySignInSchema>;

// GitHub (ADR 0039): whether the tool offers it, and the account linked to the one signed in.
export const githubStatusSchema = z.object({ enabled: z.boolean() });
export const githubAccountSchema = z.object({ login: z.string().nullable() });
export const GITHUB_INTENTS = ["signin", "link", "invite"] as const;
export const githubStartQuery = z.object({
  intent: z.enum(GITHUB_INTENTS),
  token: z.string().min(20).max(200).optional(),
});
export type GithubStartQuery = z.output<typeof githubStartQuery>;
export const githubCallbackQuery = z.object({
  code: z.string().min(1).max(500).optional(),
  state: z.string().min(1).max(200).optional(),
  error: z.string().max(200).optional(),
});
export type GithubCallbackQuery = z.output<typeof githubCallbackQuery>;
