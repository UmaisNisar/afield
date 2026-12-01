import { CATEGORIES, type Category } from "@/lib/contracts";

/** RECOMMENDATION_ENGINE: personalisation confidence c = min(1, evidence / 25). */
const EVIDENCE_FOR_FULL_CONFIDENCE = 25;
/** "Why am I seeing this?" speaks in personal terms only once c ≥ 0.5. */
export const EXPLAIN_FROM_CONFIDENCE = 0.5;

/** The categories the profile leans towards (positive affinity, strongest first), or null when evidence is thin. */
export function topCategories(affinity: Readonly<Record<Category, number>>, evidence: number, max = 3): Category[] | null {
  const confidence = Math.min(1, evidence / EVIDENCE_FOR_FULL_CONFIDENCE);
  if (confidence < EXPLAIN_FROM_CONFIDENCE) return null;
  const top = CATEGORIES.filter((c) => affinity[c] > 0)
    .sort((a, b) => affinity[b] - affinity[a])
    .slice(0, max);
  return top.length > 0 ? top : null;
}

/** "a", "a and b", "a, b and c" */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
