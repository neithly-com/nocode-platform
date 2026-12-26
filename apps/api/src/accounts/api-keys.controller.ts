import { Body, Controller, Inject, Param, Req } from "@nestjs/common";
import {
  type Account,
  apiKeyParams,
  type ApiKeyParams,
  apiKeysSchema,
  createdApiKeySchema,
  type NewApiKey,
  newApiKeySchema,
} from "@repo/schemas";

import { ApiKeysService } from "#src/accounts/api-keys.service";
import { type SignedInRequest, signedInAccount } from "#src/accounts/signed-in.guard";
import { refuse } from "#src/refusals";
import { Route } from "#src/routes/route";

/**
 * The account of the browser session: a key never makes or lists keys, which would let a leak
 * spread. Asked in the handler, not by a parameter decorator, so that an invalid body is still a
 * 400 before the 403 of a key.
 */
function ownerOf(request: SignedInRequest): Account {
  const account = signedInAccount(request);
  if (request.viaKey) {
    throw refuse.forbidden("api_key_cannot_manage_keys", "An API key cannot manage API keys");
  }
  return account;
}
const FROM_A_KEY = { 403: "The request came with an API key" };

/**
 * The API keys of the person signed in (ADR 0051), whatever their role: they are their own, and
 * a key has no more rights than its account.
 */
@Controller("account/api-keys")
export class ApiKeysController {
  constructor(@Inject(ApiKeysService) private readonly keys: ApiKeysService) {}

  @Route.get(undefined, {
    access: "reader",
    returns: { schema: apiKeysSchema, id: "ApiKeys" },
    errors: FROM_A_KEY,
  })
  async listApiKeys(@Req() request: SignedInRequest) {
    return { apiKeys: await this.keys.list(ownerOf(request)) };
  }

  /** Its text is in the answer, and nowhere else: it is shown once. */
  @Route.post(undefined, {
    access: "reader",
    returns: { schema: createdApiKeySchema, id: "CreatedApiKey" },
    errors: FROM_A_KEY,
  })
  async createApiKey(
    @Body({ schema: newApiKeySchema }) body: NewApiKey,
    @Req() request: SignedInRequest,
  ) {
    return this.keys.create(ownerOf(request), body);
  }

  @Route.delete(":apiKeyId", {
    access: "reader",
    returns: { none: "The key is revoked: it opens nothing any more" },
    errors: { 404: "The account has no such key", ...FROM_A_KEY },
  })
  async revokeApiKey(
    @Param({ schema: apiKeyParams }) { apiKeyId }: ApiKeyParams,
    @Req() request: SignedInRequest,
  ) {
    if (!(await this.keys.revoke(ownerOf(request), apiKeyId))) {
      throw refuse.notFound("no_such_api_key", "No such API key");
    }
  }
}
