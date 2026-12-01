import { expect, type Locator } from "@playwright/test";

/*
 * The M5 exit criterion (plan D4, DESIGN_SYSTEM §8, CLAUDE.md hard rule 1): every travel, parking
 * and price fact on screen renders inside a [data-confidence] element with the right state.
 *
 * Facts are found by their wording, not by test ids, so a fact that a component forgot to wrap is
 * still found. Each element's own text (its direct text nodes) is checked against RULES in order;
 * the first rule that matches decides the expected state. Text that isn't ours to qualify (event
 * titles in headings, source descriptions, venue names and credits marked data-prose, screen-reader
 * only copies) is skipped.
 */

export type ConfidenceState = "verified" | "estimated" | "unknown";

export interface ConfidenceRule {
  name: string;
  pattern: RegExp;
  state: ConfidenceState;
}

/** Order matters: "≈ $2.50 / 30 min · 2019 rate" is a rate (estimated) before it is a "$" price. */
export const RULES: readonly ConfidenceRule[] = [
  { name: "no parking", pattern: /No Green P/, state: "unknown" },
  { name: "no transit", pattern: /No subway/, state: "unknown" },
  { name: "price unknown", pattern: /price not listed/i, state: "unknown" },
  { name: "parking rate", pattern: /\/ 30 min|\brate\b/, state: "estimated" },
  { name: "walk", pattern: /min walk|\d km\b/, state: "estimated" },
  { name: "lot name", pattern: /Green P ·/, state: "verified" },
  { name: "occupancy", pattern: /% full/, state: "verified" },
  { name: "capacity", pattern: /\bspaces?\b/, state: "verified" },
  { name: "lot kind", pattern: /^(Garage|Surface lot)\b/, state: "verified" },
  { name: "transit", pattern: /\bstation\b|streetcar/, state: "verified" },
  { name: "price", pattern: /\bFree\b|\$|Pay what you can|\b[A-Z]{3} \d/, state: "verified" },
];

/** Not facts we state: titles, source free text, hidden duplicates for assistive tech. */
const SKIP = "h1, h2, h3, h4, h5, h6, [data-prose], .visually-hidden, [aria-hidden='true'], script, style, template";

/*
 * A state counts only from the NEAREST [data-confidence] ancestor, and only when that holder is
 * tight: a ConfidenceText span or a one-line meta span, holding no block element and no other
 * qualified fact. A broad wrapper (a section, a list, a span around other qualified facts) could
 * otherwise vouch for facts nobody qualified; it is reported as "<state> on a broad <tag>".
 */
const BROAD = "p, div, li, ul, ol, dl, section, article, header, footer, table, h1, h2, h3, h4, h5, h6, [data-confidence]";

export interface FoundFact {
  text: string;
  /** The element holding the text, e.g. "p.eyebrow", for the failure message. */
  element: string;
  rule: string;
  expected: ConfidenceState;
  actual: string | null;
}

export interface ConfidenceOptions {
  /** At least this many facts must be found (default 1): an audit that finds nothing proves nothing. */
  minFacts?: number;
  /** Rules that must each match at least one fact here, e.g. ["walk", "price|price unknown"] ("|": any of). */
  expectRules?: string[];
  /** Check the "est." tag: on the first estimate in the scope only (detail). */
  firstUseTag?: boolean;
}

/**
 * Asserts the confidence state of every travel, parking and price fact inside `scope`. Returns
 * the facts it found, so a test can make further claims about them.
 */
export async function assertConfidenceStates(scope: Locator, options: ConfidenceOptions = {}): Promise<FoundFact[]> {
  await expect(scope.first()).toBeVisible();
  const rules = RULES.map((r) => ({ name: r.name, source: r.pattern.source, flags: r.pattern.flags, state: r.state }));
  const { facts, estimates } = await scope.first().evaluate(
    (root, { rules, skip, broad }) => {
      const compiled = rules.map((r) => ({ ...r, re: new RegExp(r.source, r.flags) }));
      const found: { text: string; element: string; rule: string; expected: string; actual: string | null }[] = [];
      for (const el of [root, ...root.querySelectorAll("*")]) {
        if (el.closest(skip) || !el.checkVisibility()) continue;
        const own = [...el.childNodes]
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent ?? "")
          .join("")
          .replace(/\s+/g, " ")
          .trim();
        if (!own) continue;
        const rule = compiled.find((r) => r.re.test(own));
        if (!rule) continue;
        const holder = el.closest("[data-confidence]");
        const element = el.tagName.toLowerCase() + [...el.classList].map((c) => `.${c}`).join("");
        const state = holder?.getAttribute("data-confidence") ?? null;
        const tight = !holder || (holder.tagName === "SPAN" && !holder.querySelector(broad));
        const actual = tight ? state : `${state} on a broad <${holder.tagName.toLowerCase()}>`;
        found.push({ text: own, element, rule: rule.name, expected: rule.state, actual });
      }
      // The "est." tag (ConfidenceText firstUse) on each visible estimate, in document order.
      const estimates = [...root.querySelectorAll("[data-confidence='estimated']")]
        .filter((el) => el.checkVisibility())
        .map((el) => [...el.querySelectorAll("span")].some((s) => s.textContent?.trim() === "est."));
      return { facts: found, estimates };
    },
    { rules, skip: SKIP, broad: BROAD },
  );

  const wrong = facts.filter((f) => f.actual !== f.expected);
  expect(wrong, `facts in the wrong confidence state:\n${wrong.map((f) => `  "${f.text}" in ${f.element} (${f.rule}): ${f.actual ?? "no state"}, expected ${f.expected}`).join("\n")}`).toEqual([]);
  expect(facts.length, "travel, parking or price facts found").toBeGreaterThanOrEqual(options.minFacts ?? 1);
  for (const names of options.expectRules ?? []) {
    const any = names.split("|");
    expect(facts.some((f) => any.includes(f.rule)), `a "${names}" fact on this screen`).toBe(true);
  }
  if (options.firstUseTag) {
    expect(estimates.filter(Boolean).length, '"est." appears at most once').toBeLessThanOrEqual(1);
    if (estimates.length > 0) expect(estimates[0], '"est." is on the first estimate').toBe(true);
  }
  return facts as FoundFact[];
}
