import type { Request } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";

const baseUrl = process.env.NEON_AUTH_BASE_URL?.replace(/\/$/, "");
const keys = baseUrl ? createRemoteJWKSet(new URL(`${baseUrl}/.well-known/jwks.json`)) : null;
// Neon signs tokens with the origin of the auth URL, without its path.
const origin = baseUrl ? new URL(baseUrl).origin : "";

/** The signed-in player's id, or null for a guest or a token that cannot be verified. */
export async function userIdOf(req: Request): Promise<string | null> {
  const token = req.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return null;
  if (!keys) {
    console.warn("NEON_AUTH_BASE_URL is not set, so signed-in players are treated as guests");
    return null;
  }
  try {
    const { payload } = await jwtVerify(token, keys, { algorithms: ["EdDSA"], issuer: origin, audience: origin });
    return payload.sub ?? null;
  } catch (error) {
    console.warn("Rejected a sign-in token:", error instanceof Error ? error.message : error);
    return null;
  }
}
