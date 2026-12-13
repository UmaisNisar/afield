import type { DayPart, DayType, PriceBand } from "@/lib/contracts";
import { categoryLabel } from "@/lib/format/labels";
import type { ProfileDescription } from "@/lib/ranking/describe";

/** "a", "a and b", "a, b and c" */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

const PRICE_WORDS: Record<PriceBand, string> = {
  free: "free things",
  under25: "things under $25",
  under60: "things between $25 and $60",
  over60: "things over $60",
};
const DAY_PARTS: Record<DayPart, string> = { morning: "mornings", afternoon: "afternoons", evening: "evenings", late: "late nights" };
const DAY_TYPES: Record<DayType, string> = { weekday: "weekday", weekend: "weekend" };
/** "Mostly" means more than half. */
const MAJORITY = 0.5;

interface Clause {
  categories: string[];
  price: string | null;
  neighbourhood: string | null;
  time: string | null;
}

const emptyClause = (): Clause => ({ categories: [], price: null, neighbourhood: null, time: null });
const hasAny = (c: Clause) => c.categories.length > 0 || c.price !== null || c.neighbourhood !== null || c.time !== null;

/** "music & nightlife events and free things around Kensington-Chinatown, mostly on weekend evenings" */
function phrase(c: Clause): string {
  const nouns: string[] = [];
  if (c.categories.length > 0) nouns.push(`${joinWords(c.categories)} events`);
  if (c.price) nouns.push(c.price);
  let out = nouns.length > 0 ? joinWords(nouns) : "events";
  if (c.neighbourhood) out += ` around ${c.neighbourhood}`;
  if (c.time) out += `, mostly on ${c.time}`;
  return out;
}

/**
 * "Why am I seeing this?" in plain words (PRIVACY §3, M6 plan D7), from `describeProfile`. Only
 * dimensions it names are mentioned. "Saving" is said only of what current saves back (`saved`).
 * The rest leans positive from some mix of saves (including ones later removed), page opens, long
 * views, links, directions and map taps, so it gets a line that is true for any of them. A time of
 * day is named only when it holds more than half of the positive time-of-day lean ("mostly").
 * null: nothing to name (the caller says there isn't enough to go on yet).
 */
export function whyText(d: ProfileDescription): string | null {
  const saved = emptyClause();
  const other = emptyClause();
  for (const c of d.categories) (c.saved ? saved : other).categories.push(categoryLabel(c.value).toLowerCase());
  if (d.price) (d.price.saved ? saved : other).price = PRICE_WORDS[d.price.value];
  if (d.neighbourhood) (d.neighbourhood.saved ? saved : other).neighbourhood = d.neighbourhood.value;
  if (d.time && d.time.share > MAJORITY) (d.time.saved ? saved : other).time = `${DAY_TYPES[d.time.dayType]} ${DAY_PARTS[d.time.dayPart]}`;

  const sentences: string[] = [];
  if (hasAny(saved)) sentences.push(`You’ve been saving ${phrase(saved)}.`);
  if (hasAny(other)) {
    const also = sentences.length > 0 ? " also" : "";
    sentences.push(`From what you’ve saved, opened or tapped in Afield, your feed${also} leans towards ${phrase(other)}.`);
  }
  if (sentences.length === 0) return null;
  return `${sentences.join(" ")} Those rank a little higher. Timing and quality still come first, and some picks are deliberately different.`;
}
