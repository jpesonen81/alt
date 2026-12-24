export const SEED_USER_COUNT = 5;
export const SEED_EMAIL_DOMAIN = "example.com";

export type SeedUserSpec = {
  index: number;
  email: string;
  username: string;
  firstName: string;
  lastName: string;
};

const FIRST_NAMES = ["Aino", "Elias", "Mira", "Onni", "Saima"] as const;
const LAST_NAMES = ["Laine", "Korhonen", "Niemi", "Virtanen", "Salmi"] as const;

export function seedUserEmail(index: number): string {
  return `munjuttu.seed.${index}+clerk_test@${SEED_EMAIL_DOMAIN}`;
}

export function seedUsername(index: number): string {
  return `munjuttu_seed_${index}`;
}

export function seedUserSpecs(): SeedUserSpec[] {
  return Array.from({ length: SEED_USER_COUNT }, (_, offset) => {
    const index = offset + 1;
    return {
      index,
      email: seedUserEmail(index),
      username: seedUsername(index),
      firstName: FIRST_NAMES[offset]!,
      lastName: LAST_NAMES[offset]!,
    };
  });
}

export function isSeedEmail(email: string | null | undefined): boolean {
  return Boolean(email && /^munjuttu\.seed\.\d+\+clerk_test@example\.com$/i.test(email));
}
