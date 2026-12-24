import { and, eq, isNull } from "drizzle-orm";
import { createIdentityId, createPrincipalId, createSessionId, isoTimestamp } from "../lib/ids";
import {
  createGuestToken,
  GUEST_SESSION_TTL_MS,
  hashToken,
} from "../lib/guestToken";
import {
  identities,
  principals,
  sessions,
  type Principal,
  type Session,
} from "./schema";
import type { EntryDatabase } from "./entries";

export const CLERK_IDENTITY_PROVIDER = "clerk";
export const PRINCIPAL_KIND_CLERK = "clerk";
export const PRINCIPAL_KIND_GUEST = "guest";

export type GuestSessionRecord = {
  sessionId: string;
  principalId: string;
  token: string;
  expiresAt: string;
};

export async function ensureClerkPrincipal(
  db: EntryDatabase,
  clerkUserId: string,
): Promise<string> {
  const [existing] = await db
    .select({ principalId: identities.principalId })
    .from(identities)
    .where(and(eq(identities.provider, CLERK_IDENTITY_PROVIDER), eq(identities.subject, clerkUserId)))
    .limit(1);
  if (existing) return existing.principalId;

  const now = isoTimestamp();
  await db
    .insert(principals)
    .values({
      id: clerkUserId,
      kind: PRINCIPAL_KIND_CLERK,
      createdAt: now,
    })
    .onConflictDoNothing();
  await db
    .insert(identities)
    .values({
      id: createIdentityId(),
      principalId: clerkUserId,
      provider: CLERK_IDENTITY_PROVIDER,
      subject: clerkUserId,
      createdAt: now,
    })
    .onConflictDoNothing();

  const [created] = await db
    .select({ principalId: identities.principalId })
    .from(identities)
    .where(and(eq(identities.provider, CLERK_IDENTITY_PROVIDER), eq(identities.subject, clerkUserId)))
    .limit(1);
  return created?.principalId ?? clerkUserId;
}

export async function createGuestSession(db: EntryDatabase): Promise<GuestSessionRecord> {
  const now = isoTimestamp();
  const principalId = createPrincipalId();
  const sessionId = createSessionId();
  const token = createGuestToken();
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(Date.now() + GUEST_SESSION_TTL_MS).toISOString();

  await db.transaction(async (tx) => {
    await tx.insert(principals).values({
      id: principalId,
      kind: PRINCIPAL_KIND_GUEST,
      createdAt: now,
    });
    await tx.insert(sessions).values({
      id: sessionId,
      principalId,
      tokenHash,
      expiresAt,
      revokedAt: null,
      createdAt: now,
    });
  });

  return { sessionId, principalId, token, expiresAt };
}

export async function getActiveSessionByTokenHash(
  db: EntryDatabase,
  tokenHash: string,
  now = isoTimestamp(),
): Promise<(Session & { principal: Principal }) | undefined> {
  const [row] = await db
    .select({
      session: sessions,
      principal: principals,
    })
    .from(sessions)
    .innerJoin(principals, eq(sessions.principalId, principals.id))
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .limit(1);
  if (!row) return undefined;
  if (row.session.expiresAt <= now) return undefined;
  return { ...row.session, principal: row.principal };
}

export async function revokeSessionByTokenHash(
  db: EntryDatabase,
  tokenHash: string,
  now = isoTimestamp(),
): Promise<boolean> {
  const [updated] = await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return Boolean(updated);
}
