import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function createLocalToken(): string {
  return `local_${randomBytes(24).toString("base64url")}`;
}

export function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) {
    return false;
  }
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function sanitizedChildEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...overrides };
  delete env.AGENT_WORKBENCH_TOKEN;
  return env;
}

export function extractToken(input: {
  authorization?: string;
  queryToken?: string;
}): string | undefined {
  const authorization = input.authorization;
  if (authorization) {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    const bearer = match?.[1]?.trim();
    if (bearer) {
      return bearer;
    }
  }

  if (input.queryToken) {
    return input.queryToken;
  }

  return undefined;
}
