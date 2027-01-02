import { and, eq, gt, isNotNull, isNull, notInArray, or } from "drizzle-orm";
import { createIdentityId, createPrincipalId, createSessionId, isoTimestamp } from "../lib/ids";
import { createGuestToken, hashToken } from "../lib/guestToken";
import {
  dummyPasswordRecord,
  generateStreetPassword,
  hashPassword,
  secretForEmptyPassword,
  verifyPassword,
  type PasswordRecord,
} from "../lib/password";
import {
  generateStreetUsername,
  isValidUsername,
  nextUsernameCandidate,
  normalizeUsername,
} from "../lib/username";
import { isUniqueConstraintError } from "../lib/schemaErrors";
import {
  attachments,
  entries,
  identities,
  passwordCredentials,
  principals,
  relationships,
  sessions,
  type Principal,
  type Session,
} from "./schema";
import type { EntryDatabase } from "./entries";

type PrincipalWriter = Pick<EntryDatabase, "select" | "insert" | "update" | "delete">;

export const CLERK_IDENTITY_PROVIDER = "clerk";
export const PASSWORD_IDENTITY_PROVIDER = "password";
export const PRINCIPAL_KIND_LINKED = "linked";
export const PRINCIPAL_KIND_DISPOSABLE = "disposable";
/** Stored as `street` on rows minted before disposable. */
export const PRINCIPAL_KIND_STREET = "street";

export const STREET_ACCOUNT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const STREET_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const INVALID_STREET_LOGIN = "invalid username or password";
const USERNAME_RETRY_LIMIT = 8;
const LINKED_KINDS = [PRINCIPAL_KIND_LINKED, "clerk"] as const;

export type WorkerSessionRecord = {
  sessionId: string;
  principalId: string;
  token: string;
  expiresAt: string;
};

export type DisposableRandomSessionRecord = WorkerSessionRecord & {
  username: string;
  password: string;
  accountExpiresAt: string;
  burned: BurnedPrincipal[];
};

export type DisposableLoginResult =
  | { ok: true; session: WorkerSessionRecord; accountExpiresAt: string }
  | { ok: false; burned?: BurnedPrincipal };

export type DisposableRegistrationResult =
  | {
      ok: true;
      session: WorkerSessionRecord;
      accountExpiresAt: string;
      burned: BurnedPrincipal[];
    }
  | { ok: false; reason: "invalid" | "taken"; burned?: BurnedPrincipal };

export type AccountProfile = {
  username: string | null;
  kind: "disposable" | "linked";
  accountExpiresAt: string | null;
  needsUsername: boolean;
};

export type BurnedPrincipal = {
  principalId: string;
  blobKeys: string[];
  publicEntryIds: string[];
};

export type ClaimUsernameResult = {
  result: "ok" | "invalid" | "taken" | "already";
  burned?: BurnedPrincipal;
};

export type LinkDisposableAccountResult =
  | { result: "linked" | "already_linked"; principal: Principal }
  | { result: "expired"; burned?: BurnedPrincipal }
  | { result: "invalid_session" | "identity_in_use" | "not_disposable" };

function isLinkedKind(kind: string): boolean {
  return kind === PRINCIPAL_KIND_LINKED || kind === "clerk";
}

function isDisposableKind(kind: string): boolean {
  return !isLinkedKind(kind);
}

function accountKind(kind: string): "disposable" | "linked" {
  return isLinkedKind(kind) ? "linked" : "disposable";
}

export function isExpiredDisposable(
  principal: Pick<Principal, "kind" | "expiresAt">,
  now = isoTimestamp(),
): boolean {
  if (isLinkedKind(principal.kind)) return false;
  if (!principal.expiresAt) return false;
  return principal.expiresAt <= now;
}

export function toAccountProfile(principal: Principal): AccountProfile {
  return {
    username: principal.username,
    kind: accountKind(principal.kind),
    accountExpiresAt: principal.expiresAt,
    needsUsername: accountKind(principal.kind) === "linked" && !principal.username,
  };
}

function nextAccountExpiry(from = Date.now()): string {
  return new Date(from + STREET_ACCOUNT_TTL_MS).toISOString();
}

async function insertSession(
  db: PrincipalWriter,
  principalId: string,
  ttlMs: number,
): Promise<WorkerSessionRecord> {
  const now = isoTimestamp();
  const sessionId = createSessionId();
  const token = createGuestToken();
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await db.insert(sessions).values({
    id: sessionId,
    principalId,
    tokenHash,
    expiresAt,
    revokedAt: null,
    createdAt: now,
  });
  return { sessionId, principalId, token, expiresAt };
}

export async function ensureClerkPrincipal(
  db: EntryDatabase,
  clerkUserId: string,
): Promise<Principal> {
  const [existing] = await db
    .select({ principal: principals })
    .from(identities)
    .innerJoin(principals, eq(identities.principalId, principals.id))
    .where(and(eq(identities.provider, CLERK_IDENTITY_PROVIDER), eq(identities.subject, clerkUserId)))
    .limit(1);
  if (existing) return existing.principal;

  const now = isoTimestamp();
  const principalId = createPrincipalId();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(principals).values({
        id: principalId,
        kind: PRINCIPAL_KIND_LINKED,
        username: null,
        createdAt: now,
        expiresAt: null,
      });
      await tx.insert(identities).values({
        id: createIdentityId(),
        principalId,
        provider: CLERK_IDENTITY_PROVIDER,
        subject: clerkUserId,
        createdAt: now,
      });
    });
  } catch {
    // Concurrent first login: the unique identity row already exists.
  }

  const [created] = await db
    .select({ principal: principals })
    .from(identities)
    .innerJoin(principals, eq(identities.principalId, principals.id))
    .where(and(eq(identities.provider, CLERK_IDENTITY_PROVIDER), eq(identities.subject, clerkUserId)))
    .limit(1);
  if (!created) {
    throw new Error("Failed to create a linked principal.");
  }
  return created.principal;
}

export async function linkDisposableAccountToClerk(
  db: EntryDatabase,
  tokenHash: string,
  clerkUserId: string,
): Promise<LinkDisposableAccountResult> {
  const now = isoTimestamp();
  try {
    return await db.transaction(async (tx) => {
      const [sessionRecord] = await tx
        .select({ session: sessions, principal: principals })
        .from(sessions)
        .innerJoin(principals, eq(sessions.principalId, principals.id))
        .where(eq(sessions.tokenHash, tokenHash))
        .limit(1);
      if (!sessionRecord) return { result: "invalid_session" as const };

      const { session, principal } = sessionRecord;
      const [existingIdentity] = await tx
        .select({ principalId: identities.principalId })
        .from(identities)
        .where(
          and(
            eq(identities.provider, CLERK_IDENTITY_PROVIDER),
            eq(identities.subject, clerkUserId),
          ),
        )
        .limit(1);
      if (
        existingIdentity?.principalId === principal.id &&
        isLinkedKind(principal.kind) &&
        principal.expiresAt === null
      ) {
        return { result: "already_linked" as const, principal };
      }

      if (isExpiredDisposable(principal, now)) {
        return {
          result: "expired" as const,
          burned: await burnPrincipalRows(tx, principal.id, now),
        };
      }
      if (session.revokedAt || session.expiresAt <= now) {
        return { result: "invalid_session" as const };
      }
      if (isLinkedKind(principal.kind)) {
        return { result: "not_disposable" as const };
      }
      if (existingIdentity) return { result: "identity_in_use" as const };

      const [linkedPrincipal] = await tx
        .update(principals)
        .set({ kind: PRINCIPAL_KIND_LINKED, expiresAt: null })
        .where(
          and(
            eq(principals.id, principal.id),
            notInArray(principals.kind, [...LINKED_KINDS]),
            or(isNull(principals.expiresAt), gt(principals.expiresAt, now)),
          ),
        )
        .returning();
      if (!linkedPrincipal) return { result: "expired" as const };

      await tx.insert(identities).values({
        id: createIdentityId(),
        principalId: principal.id,
        provider: CLERK_IDENTITY_PROVIDER,
        subject: clerkUserId,
        createdAt: now,
      });
      await tx
        .delete(identities)
        .where(
          and(
            eq(identities.principalId, principal.id),
            eq(identities.provider, PASSWORD_IDENTITY_PROVIDER),
          ),
        );
      await tx.delete(passwordCredentials).where(eq(passwordCredentials.principalId, principal.id));
      await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(and(eq(sessions.principalId, principal.id), isNull(sessions.revokedAt)));

      return { result: "linked" as const, principal: linkedPrincipal };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { result: "identity_in_use" };
    throw error;
  }
}

async function findPrincipalByUsername(
  db: PrincipalWriter,
  username: string,
): Promise<Principal | undefined> {
  const [row] = await db
    .select()
    .from(principals)
    .where(eq(principals.username, username))
    .limit(1);
  return row;
}

async function allocateGeneratedUsername(
  db: PrincipalWriter,
): Promise<{ username: string; burned: BurnedPrincipal[] }> {
  const burned: BurnedPrincipal[] = [];

  for (let attempt = 0; attempt < USERNAME_RETRY_LIMIT; attempt += 1) {
    const candidate = generateStreetUsername();
    const taken = await takeGeneratedUsername(db, candidate);
    if (taken.username) {
      if (taken.burned) burned.push(taken.burned);
      return { username: taken.username, burned };
    }
  }
  for (let attempt = 1; attempt < USERNAME_RETRY_LIMIT; attempt += 1) {
    const candidate = nextUsernameCandidate(generateStreetUsername(), attempt);
    const taken = await takeGeneratedUsername(db, candidate);
    if (taken.username) {
      if (taken.burned) burned.push(taken.burned);
      return { username: taken.username, burned };
    }
  }
  throw new Error("Could not allocate a unique disposable nickname.");
}

async function takeGeneratedUsername(
  db: PrincipalWriter,
  candidate: string,
): Promise<{ username?: string; burned?: BurnedPrincipal }> {
  const existing = await findPrincipalByUsername(db, candidate);
  if (!existing) return { username: candidate };
  if (!isExpiredDisposable(existing)) return {};
  const burned = await burnPrincipalRows(db, existing.id);
  return { username: candidate, burned: burned ?? undefined };
}

export async function createDisposableRandomSession(db: EntryDatabase): Promise<DisposableRandomSessionRecord> {
  const now = isoTimestamp();
  const principalId = createPrincipalId();
  const password = generateStreetPassword();
  const hashed = await hashPassword(password);
  const accountExpiresAt = nextAccountExpiry();

  const allocated = await db.transaction(async (tx) => {
    const { username, burned } = await allocateGeneratedUsername(tx);
    await tx.insert(principals).values({
      id: principalId,
      kind: PRINCIPAL_KIND_DISPOSABLE,
      username,
      createdAt: now,
      expiresAt: accountExpiresAt,
    });
    await tx.insert(identities).values({
      id: createIdentityId(),
      principalId,
      provider: PASSWORD_IDENTITY_PROVIDER,
      subject: username,
      createdAt: now,
    });
    await tx.insert(passwordCredentials).values({
      principalId,
      salt: hashed.salt,
      hash: hashed.hash,
      iterations: hashed.iterations,
      createdAt: now,
    });
    return { username, burned };
  });

  const session = await insertSession(db, principalId, STREET_SESSION_TTL_MS);
  return {
    ...session,
    username: allocated.username,
    password,
    accountExpiresAt,
    burned: allocated.burned,
  };
}

export async function registerDisposableSession(
  db: EntryDatabase,
  rawUsername: string,
  password: string,
): Promise<DisposableRegistrationResult> {
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) {
    return { ok: false, reason: "invalid" };
  }

  const now = isoTimestamp();
  const principalId = createPrincipalId();
  const hashed = await hashPassword(secretForEmptyPassword(password));
  const accountExpiresAt = nextAccountExpiry();
  const burned: BurnedPrincipal[] = [];

  try {
    const result = await db.transaction(async (tx) => {
      const existing = await findPrincipalByUsername(tx, username);
      if (existing) {
        if (!isExpiredDisposable(existing)) {
          return { ok: false as const, reason: "taken" as const };
        }
        const burnedPrincipal = await burnPrincipalRows(tx, existing.id);
        if (burnedPrincipal) burned.push(burnedPrincipal);
      }

      await tx.insert(principals).values({
        id: principalId,
        kind: PRINCIPAL_KIND_DISPOSABLE,
        username,
        createdAt: now,
        expiresAt: accountExpiresAt,
      });
      await tx.insert(identities).values({
        id: createIdentityId(),
        principalId,
        provider: PASSWORD_IDENTITY_PROVIDER,
        subject: username,
        createdAt: now,
      });
      await tx.insert(passwordCredentials).values({
        principalId,
        salt: hashed.salt,
        hash: hashed.hash,
        iterations: hashed.iterations,
        createdAt: now,
      });
      const session = await insertSession(tx, principalId, STREET_SESSION_TTL_MS);
      return { ok: true as const, session, accountExpiresAt };
    });

    if (!result.ok) {
      return { ok: false, reason: result.reason, burned: burned[0] };
    }
    return { ...result, burned };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return { ok: false, reason: "taken", burned: burned[0] };
    }
    throw error;
  }
}

export async function loginDisposableSession(
  db: EntryDatabase,
  rawUsername: string,
  password: string,
): Promise<DisposableLoginResult> {
  const username = normalizeUsername(rawUsername);
  const dummy = await dummyPasswordRecord();
  if (!isValidUsername(username)) {
    await verifyPassword("invalid", dummy);
    return { ok: false };
  }

  const principal = await findPrincipalByUsername(db, username);
  const [credential] = principal
    ? await db
        .select()
        .from(passwordCredentials)
        .where(eq(passwordCredentials.principalId, principal.id))
        .limit(1)
    : [];
  const record: PasswordRecord = credential
    ? { salt: credential.salt, hash: credential.hash, iterations: credential.iterations }
    : dummy;
  const passwordOk = await verifyPassword(password, record);

  if (!principal || !isDisposableKind(principal.kind)) {
    return { ok: false };
  }
  if (isExpiredDisposable(principal)) {
    const burned = await burnPrincipal(db, principal.id);
    return { ok: false, burned: burned ?? undefined };
  }
  if (!passwordOk) return { ok: false };

  // Re-check that the principal is still a living disposable account.
  // A concurrent link may have converted it to linked and revoked sessions
  // after the password was verified above.
  const accountExpiresAt = await touchDisposableExpiry(db, principal.id);
  if (!accountExpiresAt) return { ok: false };
  const session = await insertSession(db, principal.id, STREET_SESSION_TTL_MS);
  return { ok: true, session, accountExpiresAt };
}

export async function claimUsername(
  db: EntryDatabase,
  principalId: string,
  rawUsername: string,
): Promise<ClaimUsernameResult> {
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) return { result: "invalid" };

  const [principal] = await db
    .select()
    .from(principals)
    .where(eq(principals.id, principalId))
    .limit(1);
  if (!principal) return { result: "invalid" };
  if (principal.username) return { result: principal.username === username ? "ok" : "already" };
  if (accountKind(principal.kind) !== "linked") return { result: "invalid" };

  const existing = await findPrincipalByUsername(db, username);
  let burned: BurnedPrincipal | undefined;
  if (existing) {
    if (!isExpiredDisposable(existing)) return { result: "taken" };
    burned = (await burnPrincipal(db, existing.id)) ?? undefined;
  }

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(principals)
        .set({ username })
        .where(and(eq(principals.id, principalId), isNull(principals.username)));
    });
  } catch {
    return { result: "taken", burned };
  }

  const [updated] = await db
    .select({ username: principals.username })
    .from(principals)
    .where(eq(principals.id, principalId))
    .limit(1);
  if (updated?.username === username) return { result: "ok", burned };
  if (updated?.username) return { result: "already", burned };
  return { result: "taken", burned };
}

export async function touchDisposableExpiry(
  db: Pick<EntryDatabase, "update">,
  principalId: string,
  now = isoTimestamp(),
): Promise<string | undefined> {
  const [updated] = await db
    .update(principals)
    .set({ expiresAt: nextAccountExpiry() })
    .where(
      and(
        eq(principals.id, principalId),
        isNotNull(principals.expiresAt),
        gt(principals.expiresAt, now),
        notInArray(principals.kind, [...LINKED_KINDS]),
      ),
    )
    .returning({ expiresAt: principals.expiresAt });
  return updated?.expiresAt ?? undefined;
}

export async function burnPrincipal(
  db: EntryDatabase,
  principalId: string,
): Promise<BurnedPrincipal | undefined> {
  return db.transaction(async (tx) => burnPrincipalRows(tx, principalId));
}

async function burnPrincipalRows(
  db: PrincipalWriter,
  principalId: string,
  now = isoTimestamp(),
): Promise<BurnedPrincipal | undefined> {
  const [principal] = await db
    .select({
      id: principals.id,
      kind: principals.kind,
      expiresAt: principals.expiresAt,
    })
    .from(principals)
    .where(eq(principals.id, principalId))
    .limit(1);
  if (!principal || !isExpiredDisposable(principal, now)) return undefined;

  const blobRows = await db
    .select({ blobKey: attachments.blobKey })
    .from(attachments)
    .where(eq(attachments.ownerPrincipalId, principalId));
  const publicRows = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.ownerPrincipalId, principalId), eq(entries.visibility, "public")));

  await db.delete(attachments).where(eq(attachments.ownerPrincipalId, principalId));
  await db.delete(entries).where(eq(entries.ownerPrincipalId, principalId));
  await db.delete(relationships).where(
    or(eq(relationships.fromPrincipalId, principalId), eq(relationships.toPrincipalId, principalId)),
  );
  await db.delete(passwordCredentials).where(eq(passwordCredentials.principalId, principalId));
  await db.delete(sessions).where(eq(sessions.principalId, principalId));
  await db.delete(identities).where(eq(identities.principalId, principalId));
  await db.delete(principals).where(eq(principals.id, principalId));

  return {
    principalId,
    blobKeys: blobRows.map((row) => row.blobKey),
    publicEntryIds: publicRows.map((row) => row.id),
  };
}

export async function getPrincipal(
  db: Pick<EntryDatabase, "select">,
  principalId: string,
): Promise<Principal | undefined> {
  const [row] = await db.select().from(principals).where(eq(principals.id, principalId)).limit(1);
  return row;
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
