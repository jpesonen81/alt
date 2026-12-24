import {
  MAX_ENTRY_BODY_LENGTH,
  MAX_ENTRY_MOOD_LENGTH,
  MAX_ENTRY_TITLE_LENGTH,
} from "../../src/lib/entryLimits";

export const SEED_ID_PREFIX = "seed_";
export const ENTRIES_PER_USER = 6;

export type SeedEntryFixture = {
  title: string;
  body: string;
  mood: string;
  visibility: "private" | "public";
  hoursAgo: number;
  imageFixture?: string;
};

const FIXTURES: SeedEntryFixture[][] = [
  [
    {
      title: "A quiet morning",
      body: "Coffee by the window, rain tapping on the glass. Nothing urgent today, and for once that felt like enough.",
      mood: "calm",
      visibility: "private",
      hoursAgo: 72,
    },
    {
      title: "Walk after work",
      body: "Took the long way home. The light was low and the air smelled like wet leaves. Remembered to call Mum.",
      mood: "grateful",
      visibility: "private",
      hoursAgo: 50,
    },
    {
      title: "Small note to self",
      body: "Not every thought needs to become a plan. Some are just worth writing down and keeping.",
      mood: "reflective",
      visibility: "public",
      hoursAgo: 30,
      imageFixture: "seed-1.webp",
    },
    {
      title: "Market tomatoes",
      body: "Bought too many tomatoes again. They will become soup, and the kitchen will smell like summer for an hour.",
      mood: "content",
      visibility: "public",
      hoursAgo: 18,
    },
    {
      title: "Late train",
      body: "The last carriage was almost empty. I watched the city thin out and tried not to check my phone.",
      mood: "tired",
      visibility: "private",
      hoursAgo: 9,
    },
    {
      title: "Open window",
      body: "Left the window open while I wrote. The street was ordinary, and that was the whole point.",
      mood: "calm",
      visibility: "public",
      hoursAgo: 3,
    },
  ],
  [
    {
      title: "Library afternoon",
      body: "Sat with a book I did not finish. The quiet room made it easier to hear my own thoughts.",
      mood: "focused",
      visibility: "private",
      hoursAgo: 80,
    },
    {
      title: "Shared bread",
      body: "A neighbour left a loaf by the door. I wrote a thank-you note and meant every word.",
      mood: "grateful",
      visibility: "public",
      hoursAgo: 60,
      imageFixture: "seed-2.webp",
    },
    {
      title: "Unsent message",
      body: "Typed a long reply and deleted it. Some conversations can wait until morning.",
      mood: "hesitant",
      visibility: "private",
      hoursAgo: 41,
    },
    {
      title: "River path",
      body: "The path was muddy and the water was high. I still walked the whole loop.",
      mood: "steady",
      visibility: "public",
      hoursAgo: 22,
    },
    {
      title: "Broken mug",
      body: "Dropped the blue mug. It was only a mug, and I still felt the small loss of a familiar thing.",
      mood: "wistful",
      visibility: "private",
      hoursAgo: 11,
    },
    {
      title: "Kitchen light",
      body: "Washed the dishes slowly. The day ended without a speech, which felt honest.",
      mood: "calm",
      visibility: "public",
      hoursAgo: 4,
    },
  ],
  [
    {
      title: "First frost",
      body: "The car windows were white this morning. I stood outside longer than I needed to.",
      mood: "alert",
      visibility: "public",
      hoursAgo: 90,
      imageFixture: "seed-3.webp",
    },
    {
      title: "Old playlist",
      body: "Found songs from a year I rarely think about. They still fit, which surprised me.",
      mood: "nostalgic",
      visibility: "private",
      hoursAgo: 66,
    },
    {
      title: "Short apology",
      body: "Said sorry without decorating it. The other person nodded, and that was enough.",
      mood: "relieved",
      visibility: "public",
      hoursAgo: 44,
    },
    {
      title: "Desk drawer",
      body: "Cleared one drawer and found three pens that still work. A small, useful afternoon.",
      mood: "orderly",
      visibility: "private",
      hoursAgo: 27,
    },
    {
      title: "Evening soup",
      body: "Cooked from leftovers. It tasted better than the original meals, or maybe I was just hungry.",
      mood: "content",
      visibility: "public",
      hoursAgo: 13,
    },
    {
      title: "Unread chapter",
      body: "Stopped reading at a good sentence and kept it for tomorrow.",
      mood: "patient",
      visibility: "private",
      hoursAgo: 2,
    },
  ],
  [
    {
      title: "Bus window",
      body: "Watched rain race down the glass and missed my stop by one. Walked back without minding.",
      mood: "easy",
      visibility: "public",
      hoursAgo: 77,
    },
    {
      title: "Borrowed ladder",
      body: "Returned the ladder and stayed for tea. Ordinary kindness still feels like news.",
      mood: "grateful",
      visibility: "private",
      hoursAgo: 55,
    },
    {
      title: "Blank page",
      body: "Opened the notebook and wrote the date. That counted as starting.",
      mood: "hopeful",
      visibility: "public",
      hoursAgo: 36,
    },
    {
      title: "Night radio",
      body: "Left the radio on low while I folded laundry. The voice made the room less empty.",
      mood: "lonely",
      visibility: "private",
      hoursAgo: 20,
    },
    {
      title: "Public bench",
      body: "Sat in the square and watched people hurry. I did not hurry.",
      mood: "calm",
      visibility: "public",
      hoursAgo: 8,
    },
    {
      title: "Closed laptop",
      body: "Finished the last message and shut the lid. The evening belonged to nobody else.",
      mood: "done",
      visibility: "private",
      hoursAgo: 1,
    },
  ],
  [
    {
      title: "Garden frost",
      body: "Covered the herbs with an old sheet. The small care felt larger than the plants.",
      mood: "tender",
      visibility: "private",
      hoursAgo: 84,
    },
    {
      title: "Shared umbrella",
      body: "Walked a stranger to the corner because the rain came all at once. We laughed and parted.",
      mood: "light",
      visibility: "public",
      hoursAgo: 63,
    },
    {
      title: "Slow breakfast",
      body: "Ate without a screen. The toast burned a little, and I ate it anyway.",
      mood: "present",
      visibility: "public",
      hoursAgo: 39,
    },
    {
      title: "Half-written letter",
      body: "Started a letter I may never send. Writing it was the part I needed.",
      mood: "reflective",
      visibility: "private",
      hoursAgo: 24,
    },
    {
      title: "Street musician",
      body: "Stopped for one song on the way home. The day got a little wider.",
      mood: "moved",
      visibility: "public",
      hoursAgo: 10,
    },
    {
      title: "Lamp left on",
      body: "Came back to a warm room. I had forgotten I left the lamp on, and I was glad.",
      mood: "safe",
      visibility: "private",
      hoursAgo: 5,
    },
  ],
];

export function seedEntryId(userIndex: number, entryIndex: number): string {
  return `${SEED_ID_PREFIX}u${userIndex}_e${entryIndex}`;
}

export function seedAttachmentId(userIndex: number, entryIndex: number): string {
  return `${SEED_ID_PREFIX}u${userIndex}_e${entryIndex}_a1`;
}

export function isSeedEntryId(id: string): boolean {
  return id.startsWith(SEED_ID_PREFIX);
}

export function fixturesForUser(userIndex: number): SeedEntryFixture[] {
  const fixtures = FIXTURES[userIndex - 1];
  if (!fixtures || fixtures.length !== ENTRIES_PER_USER) {
    throw new Error(`Missing seed fixtures for user ${userIndex}.`);
  }
  for (const fixture of fixtures) {
    assertFixtureLimits(fixture);
  }
  return fixtures;
}

export function hoursAgoIso(hoursAgo: number, now = Date.now()): string {
  return new Date(now - hoursAgo * 60 * 60 * 1000).toISOString();
}

function assertFixtureLimits(fixture: SeedEntryFixture): void {
  if (fixture.title.length > MAX_ENTRY_TITLE_LENGTH) {
    throw new Error(`Seed title exceeds ${MAX_ENTRY_TITLE_LENGTH} characters.`);
  }
  if (fixture.body.length > MAX_ENTRY_BODY_LENGTH) {
    throw new Error(`Seed body exceeds ${MAX_ENTRY_BODY_LENGTH} characters.`);
  }
  if (fixture.mood.length > MAX_ENTRY_MOOD_LENGTH) {
    throw new Error(`Seed mood exceeds ${MAX_ENTRY_MOOD_LENGTH} characters.`);
  }
}
