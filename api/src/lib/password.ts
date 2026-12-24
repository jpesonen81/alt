const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const DUMMY_SECRET = "munjuttu-dummy-verify";

export const MAX_STREET_LOGIN_JSON_BODY_BYTES = 1024;

/** Empty chosen passwords become a random secret that is hashed and never returned. */
export function secretForEmptyPassword(password: string): string {
  return password.length === 0 ? crypto.randomUUID() : password;
}

export type PasswordRecord = {
  salt: string;
  hash: string;
  iterations: number;
};

let dummyRecord: PasswordRecord | undefined;

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

export function generateStreetPassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function hashPassword(password: string): Promise<PasswordRecord> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return { salt: bytesToHex(salt), hash: bytesToHex(hash), iterations: PBKDF2_ITERATIONS };
}

export async function verifyPassword(password: string, record: PasswordRecord): Promise<boolean> {
  const salt = hexToBytes(record.salt);
  const expected = hexToBytes(record.hash);
  const actual = await pbkdf2(password, salt, record.iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i]! ^ expected[i]!;
  return diff === 0;
}

export async function dummyPasswordRecord(): Promise<PasswordRecord> {
  dummyRecord ??= await hashPassword(DUMMY_SECRET);
  return dummyRecord;
}
