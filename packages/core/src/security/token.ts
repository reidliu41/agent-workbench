import { randomBytes } from "node:crypto";

export function createLocalToken(): string {
  return `local_${randomBytes(24).toString("base64url")}`;
}

export function extractToken(input: {
  authorization?: string;
  queryToken?: string;
}): string | undefined {
  const authorization = input.authorization;
  // Legacy clients still send a query parameter. Never let it override
  // explicit credentials or rescue an invalid Authorization header.
  if (authorization === undefined) {
    return typeof input.queryToken === "string" ? input.queryToken : undefined;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1];
}
