import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function createLocalToken(): string {
  return `local_${randomBytes(24).toString("base64url")}`;
}

export function tokenMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || !provided || !expected) {
    return false;
  }
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function stripWorkbenchToken(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "agent_workbench_token") {
      delete env[key];
    }
  }
  return env;
}

export function sanitizedChildEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return stripWorkbenchToken({ ...process.env, ...overrides });
}

export function extractToken(input: {
  authorization?: string;
  queryToken?: unknown;
}): string | undefined {
  const authorization = input.authorization;
  // Legacy clients still send a query parameter. Never let it override
  // explicit credentials or rescue an invalid Authorization header.
  if (authorization === undefined) {
    return typeof input.queryToken === "string" && input.queryToken
      ? input.queryToken
      : undefined;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}
