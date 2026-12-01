import type { Candidate, Category } from "@/lib/contracts";

/** Family names as in DESIGN_SYSTEM §1. */
const CATEGORY_LABELS: Record<Category, string> = {
  "music-nightlife": "Music & nightlife",
  "arts-exhibitions": "Arts & exhibitions",
  "stage-screen": "Stage & screen",
  "food-markets": "Food & markets",
  "outdoors-active": "Outdoors & active",
  "learn-make": "Learn & make",
  "community-culture": "Community & culture",
  family: "Family",
};

export function categoryLabel(category: Category): string {
  return CATEGORY_LABELS[category];
}

/** The fallback poster word per family when nothing more specific is known. */
const CATEGORY_WORDS: Record<Category, string> = {
  "music-nightlife": "Music",
  "arts-exhibitions": "Art",
  "stage-screen": "Stage",
  "food-markets": "Food",
  "outdoors-active": "Outdoors",
  "learn-make": "Learn",
  "community-culture": "Community",
  family: "Family",
};

/** Title words that say plainly what the event is. Checked first, in order. */
const TITLE_WORDS: readonly [RegExp, string][] = [
  [/\bjazz\b/i, "Jazz"],
  [/\bchess\b/i, "Chess"],
  [/\bcarols?\b/i, "Carols"],
  [/\b(choir|choristers)\b/i, "Choir"],
  [/\bmarket\b/i, "Market"],
  [/\bbook club\b/i, "Book club"],
  [/\btrivia\b/i, "Trivia"],
  [/\byoga\b/i, "Yoga"],
  [/\bfilm festival|screening|movie/i, "Film"],
  [/\bexhibit(ion)?\b/i, "Exhibit"],
  [/\bconcert\b/i, "Concert"],
];

/** Subcategory → word. Checked in this order (most specific first). */
const SUBCATEGORY_WORDS: readonly [string, string][] = [
  ["farmers-market", "Market"],
  ["book-clubs", "Book club"],
  ["book-clubs-and-writers-groups", "Book club"],
  ["writing-groups", "Writing"],
  ["author-talks-and-lectures", "Talk"],
  ["talks", "Talk"],
  ["seminars-workshops", "Workshop"],
  ["crafts-and-hobbies", "Workshop"],
  ["3d-printing", "3D print"],
  ["coding-and-robotics", "Coding"],
  ["fabrication-studio", "Make"],
  ["computer-basics-and-office-software", "Tech help"],
  ["artificial-intelligence", "AI"],
  ["conversation-circles", "Conversation"],
  ["language-learning", "Language"],
  ["reading-programs-and-storytimes", "Story time"],
  ["theatre", "Theatre"],
  ["comedy", "Comedy"],
  ["dance", "Dance"],
  ["film", "Film"],
  ["arts-exhibits", "Gallery"],
  ["exhibits", "Exhibit"],
  ["museum", "Museum"],
  ["music", "Music"],
  ["food-culinary", "Food"],
  ["run-walk", "Run"],
  ["tour", "Tour"],
  ["games-and-sports", "Games"],
  ["sports", "Sport"],
  ["street-festival", "Festival"],
  ["live-performances", "Live"],
];

/**
 * A short, honest word for the typographic poster (DESIGN_SYSTEM §7: "Jazz", "Market",
 * "Gallery"): from the title when it says so plainly, then the subcategories, then the family.
 */
export function posterWord(candidate: Pick<Candidate, "title" | "category" | "subcategories">): string {
  for (const [pattern, word] of TITLE_WORDS) if (pattern.test(candidate.title)) return word;
  for (const [sub, word] of SUBCATEGORY_WORDS) if (candidate.subcategories.includes(sub)) return word;
  return CATEGORY_WORDS[candidate.category];
}

/** Source accessibility codes (City feed). Unknown codes get no label rather than a guess. */
const ACCESSIBILITY_LABELS: Record<string, string> = {
  accessible_event: "Accessible event",
  accessible_washroom: "Accessible washroom",
  accessible_parking: "Accessible parking",
};

export function accessibilityLabel(code: string): string | null {
  return ACCESSIBILITY_LABELS[code] ?? null;
}

const BOOKING_LABELS: Record<string, string> = {
  required: "Booking required",
  none: "No booking needed",
};

export function bookingLabel(code: string): string | null {
  return BOOKING_LABELS[code] ?? null;
}
