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
  if (authorization) {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    const bearer = match?.[1]?.trim();
    if (bearer) {
      return bearer;
    }
  }

  if (typeof input.queryToken === "string" && input.queryToken) {
    return input.queryToken;
  }

  return undefined;
}
