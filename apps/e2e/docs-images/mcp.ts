/**
 * The MCP server of the tool, as the captures drive it: what they need written in the example
 * project is written as the tool writes it. Needs `pnpm --filter @repo/mcp build` done.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { ACCOUNT, API } from "#docs-images/config";

async function post(path: string, body: object, cookie = ""): Promise<Response> {
  const response = await fetch(API + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: API, cookie },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${path}: ${response.status} ${await response.text()}`);
  }
  return response;
}

type Answer = { id: number; result?: { content?: { text: string }[]; isError?: boolean } };

/** A client of the server, with a key made for the account that `path` signs in. */
export async function mcp(path: "/session" | "/session/first-account") {
  const session = await post(path, ACCOUNT);
  const cookie = session.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const created = await post("/account/api-keys", { name: "docs" }, cookie);
  const { key } = (await created.json()) as { key: string };

  const server = spawn("node", ["../../packages/mcp/dist/neithly-studio-mcp.js"], {
    env: {
      PATH: process.env.PATH,
      NEITHLY_STUDIO_URL: API,
      NEITHLY_STUDIO_API_KEY: key,
      NEITHLY_STUDIO_ALLOW_WRITES: "true",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });

  const waiting = new Map<number, (answer: Answer) => void>();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const answer = JSON.parse(line) as Answer;
    waiting.get(answer.id)?.(answer);
  });

  let last = 0;
  const send = (message: object) =>
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  function request(method: string, params: object): Promise<Answer> {
    const id = ++last;
    send({ id, method, params });
    return new Promise((resolve) => waiting.set(id, resolve));
  }

  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "docs-images", version: "1" },
  });
  send({ method: "notifications/initialized" });

  return {
    call: async (name: string, args: object): Promise<string> => {
      const { result } = await request("tools/call", { name, arguments: args });
      const text = result?.content?.map((part) => part.text).join("\n") ?? "";
      if (!result || result.isError) {
        throw new Error(`${name}: ${text}`);
      }
      return text;
    },
    close: () => server.kill(),
  };
}
