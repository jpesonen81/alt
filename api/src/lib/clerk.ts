import { verifyToken } from "@clerk/backend";
import { AppError } from "./errors";
import type { AppEnv } from "./env";

export type VerifiedClerkAuth = {
  clerkUserId: string;
  sessionId?: string;
};

export function getBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) return null;
  const [scheme, ...rest] = authorizationHeader.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer") return null;
  const token = rest.join(" ").trim();
  return token ? token : null;
}

export async function verifyClerkRequestToken(
  authorizationHeader: string | undefined,
  env: AppEnv,
): Promise<VerifiedClerkAuth> {
  const token = getBearerToken(authorizationHeader);
  if (!token) {
    throw new AppError(401, "unauthorized", "Missing or invalid Authorization bearer token.");
  }

  if (!env.CLERK_SECRET_KEY) {
    throw new AppError(
      500,
      "internal_error",
      "Clerk is not configured for the API (missing CLERK_SECRET_KEY).",
    );
  }

  try {
    const verified = await verifyToken(token, {
      secretKey: env.CLERK_SECRET_KEY,
    });

    const clerkUserId = verified.sub;
    if (!clerkUserId) {
      throw new AppError(401, "unauthorized", "Authenticated token is missing a user identity.");
    }

    return {
      clerkUserId,
      sessionId: typeof verified.sid === "string" ? verified.sid : undefined,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Do not leak Clerk/internal details to clients.
    throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
  }
}
