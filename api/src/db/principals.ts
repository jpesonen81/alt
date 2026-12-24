import { and, eq, isNull } from "drizzle-orm";
import { createIdentityId, createPrincipalId, createSessionId, isoTimestamp } from "../lib/ids";
import { createGuestToken, hashToken } from "../lib/guestToken";
import {
  dummyPasswordRecord,
  generateStreetPassword,
  hashPassword,
  verifyPassword,
  type PasswordRecord,
} from "../lib/password";
import {
  generateStreetUsername,
  isValidUsername,
  nextUsernameCandidate,
  normalizeUsername,
} from "../lib/username";
import {
  identities,
  passwordCredentials,
  principals,
  sessions,
  type Principal,
  type Session,
} from "./schema";
import type { EntryDatabase } from "./entries";

export const CLERK_IDENTITY_PROVIDER = "clerk";
export const PASSWORD_IDENTITY_PROVIDER = "password";
export const PRINCIPAL_KIND_LINKED = "linked";
export const PRINCIPAL_KIND_STREET = "street";
/** @deprecated Use PRINCIPAL_KIND_LINKED */
export const PRINCIPAL_KIND_CLERK = PRINCIPAL_KIND_LINKED;
/** @deprecated Use PRINCIPAL_KIND_STREET */
export const PRINCIPAL_KIND_GUEST = PRINCIPAL_KIND_STREET;

export const STREET_ACCOUNT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const STREET_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const INVALID_STREET_LOGIN = "invalid username or password";
const USERNAME_RETRY_LIMIT = 8;

export type WorkerSessionRecord = {
  sessionId: string;
  principalId: string;
  token: string;
  expiresAt: string;
};

export type StreetRandomSessionRecord = WorkerSessionRecord & {
  username: string;
  password: string;
  accountExpiresAt: string;
};

export type AccountProfile = {
  username: string | null;
  kind: "street" | "linked";
  accountExpiresAt: string | null;
  needsUsername: boolean;
};

export type GuestSessionRecord = WorkerSessionRecord;

function accountKind(kind: string): "street" | "linked" {
  return kind === PRINCIPAL_KIND_LINKED || kind === "clerk" ? "linked" : "street";
}

export function toAccountProfile(principal: Principal): AccountProfile {
  return {
    username: principal.username,
    kind: accountKind(principal.kind),
    accountExpiresAt: principal.expiresAt,
    needsUsername: !principal.username,
  };
}

async function insertSession(
  db: EntryDatabase,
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

type PrincipalReader = Pick<EntryDatabase, "select">;

async function usernameTaken(db: PrincipalReader, username: string): Promise<boolean> {
  const [row] = await db
    .select({ id: principals.id })
    .from(principals)
    .where(eq(principals.username, username))
    .limit(1);
  return Boolean(row);
}

async function allocateGeneratedUsername(db: PrincipalReader): Promise<string> {
  for (let attempt = 0; attempt < USERNAME_RETRY_LIMIT; attempt += 1) {
    const candidate = generateStreetUsername();
    if (!(await usernameTaken(db, candidate))) return candidate;
  }
  for (let attempt = 1; attempt < USERNAME_RETRY_LIMIT; attempt += 1) {
    const candidate = nextUsernameCandidate(generateStreetUsername(), attempt);
    if (!(await usernameTaken(db, candidate))) return candidate;
  }
  throw new Error("Could not allocate a unique street username.");
}

export async function createStreetRandomSession(db: EntryDatabase): Promise<StreetRandomSessionRecord> {
  const now = isoTimestamp();
  const principalId = createPrincipalId();
  const password = generateStreetPassword();
  const hashed = await hashPassword(password);
  const accountExpiresAt = new Date(Date.now() + STREET_ACCOUNT_TTL_MS).toISOString();

  const username = await db.transaction(async (tx) => {
    const name = await allocateGeneratedUsername(tx);
    await tx.insert(principals).values({
      id: principalId,
      kind: PRINCIPAL_KIND_STREET,
      username: name,
      createdAt: now,
      expiresAt: accountExpiresAt,
    });
    await tx.insert(identities).values({
      id: createIdentityId(),
      principalId,
      provider: PASSWORD_IDENTITY_PROVIDER,
      subject: name,
      createdAt: now,
    });
    await tx.insert(passwordCredentials).values({
      principalId,
      salt: hashed.salt,
      hash: hashed.hash,
      iterations: hashed.iterations,
      createdAt: now,
    });
    return name;
  });

  const session = await insertSession(db, principalId, STREET_SESSION_TTL_MS);
  return { ...session, username, password, accountExpiresAt };
}

/** @deprecated Random creds replaced unnamed guests. */
export async function createGuestSession(db: EntryDatabase): Promise<GuestSessionRecord> {
  const created = await createStreetRandomSession(db);
  return {
    sessionId: created.sessionId,
    principalId: created.principalId,
    token: created.token,
    expiresAt: created.expiresAt,
  };
}

export async function loginStreetSession(
  db: EntryDatabase,
  rawUsername: string,
  password: string,
): Promise<WorkerSessionRecord | null> {
  const username = normalizeUsername(rawUsername);
  const dummy = await dummyPasswordRecord();
  if (!isValidUsername(username)) {
    await verifyPassword(password, dummy);
    return null;
  }

  const [row] = await db
    .select({
      principal: principals,
      credential: passwordCredentials,
    })
    .from(principals)
    .innerJoin(passwordCredentials, eq(passwordCredentials.principalId, principals.id))
    .where(eq(principals.username, username))
    .limit(1);

  const record: PasswordRecord = row
    ? { salt: row.credential.salt, hash: row.credential.hash, iterations: row.credential.iterations }
    : dummy;
  const ok = await verifyPassword(password, record);
  if (!row || accountKind(row.principal.kind) !== "street" || !ok) return null;
  return insertSession(db, row.principal.id, STREET_SESSION_TTL_MS);
}

export async function claimUsername(
  db: EntryDatabase,
  principalId: string,
  rawUsername: string,
): Promise<"ok" | "invalid" | "taken" | "already"> {
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) return "invalid";

  const [principal] = await db
    .select()
    .from(principals)
    .where(eq(principals.id, principalId))
    .limit(1);
  if (!principal) return "invalid";
  if (principal.username) return principal.username === username ? "ok" : "already";
  if (await usernameTaken(db, username)) return "taken";

  const now = isoTimestamp();
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(principals)
        .set({ username })
        .where(and(eq(principals.id, principalId), isNull(principals.username)));
      if (accountKind(principal.kind) === "linked") {
        return;
      }
      await tx.insert(identities).values({
        id: createIdentityId(),
        principalId,
        provider: PASSWORD_IDENTITY_PROVIDER,
        subject: username,
        createdAt: now,
      }).onConflictDoNothing();
    });
  } catch {
    return "taken";
  }

  const [updated] = await db
    .select({ username: principals.username })
    .from(principals)
    .where(eq(principals.id, principalId))
    .limit(1);
  if (updated?.username === username) return "ok";
  if (updated?.username) return "already";
  return "taken";
}

export async function getPrincipal(
  db: EntryDatabase,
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
