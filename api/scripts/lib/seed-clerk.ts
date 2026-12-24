import { createClerkClient, type ClerkClient, type User } from "@clerk/backend";
import { seedUserSpecs, type SeedUserSpec } from "./seed-users";

export type SeededClerkUser = SeedUserSpec & {
  clerkUserId: string;
};

export function createSeedClerkClient(secretKey: string): ClerkClient {
  return createClerkClient({ secretKey });
}

export async function ensureSeedUsers(
  clerk: ClerkClient,
  password: string,
): Promise<SeededClerkUser[]> {
  const users: SeededClerkUser[] = [];
  for (const spec of seedUserSpecs()) {
    const existing = await findUserByEmail(clerk, spec.email);
    const user =
      existing ??
      (await clerk.users.createUser({
        emailAddress: [spec.email],
        username: spec.username,
        password,
        firstName: spec.firstName,
        lastName: spec.lastName,
        skipLegalChecks: true,
      }));
    users.push({ ...spec, clerkUserId: user.id });
  }
  return users;
}

export async function requireSeedUsers(clerk: ClerkClient): Promise<SeededClerkUser[]> {
  const users: SeededClerkUser[] = [];
  for (const spec of seedUserSpecs()) {
    const existing = await findUserByEmail(clerk, spec.email);
    if (!existing) {
      throw new Error(
        `Seed user ${spec.email} is missing. Run npm run seed -- --target local --confirm first.`,
      );
    }
    users.push({ ...spec, clerkUserId: existing.id });
  }
  return users;
}

export async function mintSessionToken(clerk: ClerkClient, clerkUserId: string): Promise<string> {
  const sessions = await clerk.sessions.getSessionList({
    userId: clerkUserId,
    status: "active",
    limit: 1,
  });
  const sessionId = sessions.data[0]?.id ?? (await clerk.sessions.createSession({ userId: clerkUserId })).id;
  const jwt = await clerk.sessions.getToken(sessionId);
  if (!jwt?.jwt) {
    throw new Error("Clerk Backend API did not return a session token.");
  }
  return jwt.jwt;
}

async function findUserByEmail(clerk: ClerkClient, email: string): Promise<User | undefined> {
  const result = await clerk.users.getUserList({
    emailAddress: [email],
    limit: 1,
  });
  return result.data[0];
}
