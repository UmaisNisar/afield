import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { CandidatesResponse } from "../src/lib/contracts";
import { feedReady, settle } from "./helpers";

/*
 * M8 S5 accessibility audit: axe with each Discover sheet open, the shared Sheet's keyboard focus
 * (trapped while open, back to the opener on close), Reduce Motion, and 200 % text at 390 × 844.
 * The Filters sheet's axe check is in filters.spec.ts and discover.spec.ts; the map card sheet's
 * is in map.spec.ts (it needs the map project's WebGL).
 */

async function axeBlocking(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) }));
}

/** Waits until nothing in the sheet animates: axe measures contrast, and a fade in flight fails it. */
async function settled(sheet: Locator) {
  await expect(sheet).toBeVisible();
  await expect
    .poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length))
    .toBe(0);
}

const moreButton = (page: Page) => page.getByRole("button", { name: "Settings and more" });

test("axe: More, Privacy and Surprise sheets open have no serious or critical violations", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);

  await moreButton(page).click();
  const more = page.getByRole("dialog", { name: "More" });
  await settled(more);
  expect(await axeBlocking(page), "More").toEqual([]);

  await more.getByRole("button", { name: /^Privacy/ }).click();
  const privacy = page.getByRole("dialog", { name: "Privacy" });
  await settled(privacy);
  expect(await axeBlocking(page), "Privacy").toEqual([]);
  await page.keyboard.press("Escape");
  await expect(privacy).toBeHidden();

  await page.getByRole("button", { name: "Surprise me" }).click();
  const surprise = page.getByRole("dialog", { name: "Surprise me" });
  await settled(surprise);
  expect(await axeBlocking(page), "Surprise").toEqual([]);
});

/**
 * Tabs forwards then backwards through the open sheet. Focus must never land on the page behind
 * it. Past the last control a modal <dialog> hands focus to the browser's own UI (here: the
 * document itself, with no element focused) and the next Tab comes back into the sheet.
 */
async function expectFocusTrapped(page: Page, sheet: Locator) {
  const where = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return "browser";
      return active.closest("dialog[open]") ? "sheet" : `page: ${active.outerHTML.slice(0, 80)}`;
    });
  const controls = await sheet.evaluate(
    (el) => el.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])").length,
  );
  const seen: string[] = [await where()];
  for (let i = 0; i < controls + 2; i++) {
    await page.keyboard.press("Tab");
    seen.push(await where());
  }
  for (let i = 0; i < controls + 2; i++) {
    await page.keyboard.press("Shift+Tab");
    seen.push(await where());
  }
  expect(seen.filter((w) => w.startsWith("page"))).toEqual([]);
  expect(seen.filter((w) => w === "sheet").length).toBeGreaterThan(seen.length / 2);
}

test("keyboard: sheets keep focus inside while open and give it back to their opener", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);

  // More, opened and closed from the keyboard.
  await moreButton(page).focus();
  await page.keyboard.press("Enter");
  const more = page.getByRole("dialog", { name: "More" });
  await expect(more).toBeVisible();
  await expectFocusTrapped(page, more);
  await page.keyboard.press("Escape");
  await expect(more).toBeHidden();
  await expect(moreButton(page)).toBeFocused();

  // Privacy, opened from inside More: focus returns to ⋯, the control that's still on screen.
  await page.keyboard.press("Enter");
  await more.getByRole("button", { name: /^Privacy/ }).click();
  const privacy = page.getByRole("dialog", { name: "Privacy" });
  await expect(privacy).toBeVisible();
  await expectFocusTrapped(page, privacy);
  await privacy.getByRole("button", { name: "Close" }).click();
  await expect(privacy).toBeHidden();
  await expect(moreButton(page)).toBeFocused();

  // Filters, closed with its Close button.
  const chip = page.getByTestId("more-filters");
  await chip.focus();
  await page.keyboard.press("Enter");
  const filters = page.getByRole("dialog", { name: "Filters" });
  await expect(filters).toBeVisible();
  await expectFocusTrapped(page, filters);
  await filters.getByRole("button", { name: "Close" }).click();
  await expect(filters).toBeHidden();
  await expect(chip).toBeFocused();
});

/*
 * Records which CSS properties animate (transitions and keyframe animations, pseudo-elements
 * included) on every frame, from before the page loads.
 */
async function recordMotion(page: Page) {
  await page.addInitScript(() => {
    const seen = new Set<string>();
    (window as unknown as { __motion: Set<string> }).__motion = seen;
    const tick = () => {
      for (const a of document.getAnimations()) {
        if ("transitionProperty" in a) seen.add((a as CSSTransition).transitionProperty);
        else for (const k of (a.effect as KeyframeEffect | null)?.getKeyframes() ?? []) for (const p of Object.keys(k)) seen.add(p);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const motion = (page: Page) =>
  page.evaluate(() => [...(window as unknown as { __motion: Set<string> }).__motion].sort());
const clearMotion = (page: Page) => page.evaluate(() => (window as unknown as { __motion: Set<string> }).__motion.clear());

/** Opens and closes More, toggles Free (the feed cross-fades), switches horizon. */
async function sheetsAndFades(page: Page) {
  await page.goto("/?h=week");
  await feedReady(page);
  await clearMotion(page);
  await moreButton(page).click();
  const more = page.getByRole("dialog", { name: "More" });
  await settled(more);
  await page.keyboard.press("Escape");
  await expect(more).toBeHidden();
  const free = page.getByRole("button", { name: "Free", exact: true });
  await free.click();
  await expect(free).toHaveAttribute("aria-pressed", "true");
  const month = page.getByRole("tab", { name: "This month", exact: true }).first();
  await month.click();
  await expect(month).toHaveAttribute("aria-selected", "true");
  await feedReady(page);
}

// Anything that moves or resizes. Opacity, colour and visibility are not motion.
const MOVING = /transform|translate|scale|rotate|grid-template|height|width|^top$|^left$|^right$|^bottom$|inset|margin|offset-/;

test("Reduce Motion: sheets, the feed cross-fade and tab changes only fade", async ({ page }) => {
  await recordMotion(page);
  // The recorder works: without the preference, the sheet slides (transform).
  await sheetsAndFades(page);
  expect(await motion(page)).toContain("transform");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await sheetsAndFades(page);
  const props = await motion(page);
  expect(props).toContain("opacity"); // it still fades
  expect(props.filter((p) => MOVING.test(p))).toEqual([]);
});

/**
 * Text that can't be read at 200 %: text overlapping other text (each line box clipped to what
 * its scroll/clip ancestors show), text spilling out of its link or button (a selected capsule
 * item draws paper text on an ink pill: what spills is paper on glass), text cut off without an
 * ellipsis or line clamp, controls whose label is ellipsised, and text past the right edge of the
 * screen outside a sideways scroller.
 */
async function unreadable(region: Locator): Promise<string[]> {
  return region.evaluate((root) => {
    type R = { l: number; t: number; r: number; b: number };
    const problems: string[] = [];
    const vw = document.documentElement.clientWidth;
    const label = (el: Element) => `${el.tagName.toLowerCase()} "${el.textContent?.trim().slice(0, 30)}"`;
    const hidden = (el: Element) =>
      !!el.closest("[aria-hidden='true'], .visually-hidden") || getComputedStyle(el).visibility === "hidden";
    const clipOf = (el: Element): R => {
      let box: R = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };
      for (let a: Element | null = el; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
          const r = a.getBoundingClientRect();
          box = { l: Math.max(box.l, r.left), t: Math.max(box.t, r.top), r: Math.min(box.r, r.right), b: Math.min(box.b, r.bottom) };
        }
      }
      return box;
    };
    const lines: Array<{ el: Element; box: R }> = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || !node.textContent?.trim() || hidden(el) || el.getClientRects().length === 0) continue;
      const clip = clipOf(el);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        const box = { l: Math.max(r.left, clip.l), t: Math.max(r.top, clip.t), r: Math.min(r.right, clip.r), b: Math.min(r.bottom, clip.b) };
        if (box.r - box.l <= 1 || box.b - box.t <= 1) continue;
        lines.push({ el, box });
        const control = el.closest("a, button")?.getBoundingClientRect();
        if (control && (box.l < control.left - 1 || box.r > control.right + 1)) problems.push(`spills out of its control: ${label(el)}`);
      }
    }
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i]!;
        const b = lines[j]!;
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const x = Math.min(a.box.r, b.box.r) - Math.max(a.box.l, b.box.l);
        const y = Math.min(a.box.b, b.box.b) - Math.max(a.box.t, b.box.t);
        if (x > 2 && y > 4) problems.push(`overlap: ${label(a.el)} / ${label(b.el)}`);
      }
    }
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!(el instanceof HTMLElement) || hidden(el) || el.getClientRects().length === 0) continue;
      const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!hasText || el.clientWidth <= 1) continue;
      const cs = getComputedStyle(el);
      const clamped = cs.webkitLineClamp !== "none" && cs.webkitLineClamp !== "";
      const ellipsis = cs.textOverflow === "ellipsis";
      if (cs.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && !ellipsis && !clamped)
        problems.push(`cut off: ${label(el)}`);
      if (ellipsis && el.scrollWidth > el.clientWidth + 1 && el.closest("button, label, [role='tab'], [role='switch']"))
        problems.push(`control label truncated: ${label(el)}`);
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1) {
        let scrolled = false;
        for (let a = el.parentElement; a && !scrolled; a = a.parentElement) {
          const ox = getComputedStyle(a).overflowX;
          scrolled = ox === "auto" || ox === "scroll" || ((ox === "hidden" || ox === "clip") && a.getBoundingClientRect().right <= vw + 1);
        }
        if (!scrolled) problems.push(`off screen: ${label(el)}`);
      }
    }
    return problems;
  });
}

/** Doubles the root font size (the type scale is rem-based, as Dynamic Type / browser text size). */
const doubleText = (page: Page) => page.addStyleTag({ content: "html { font-size: 200% !important; }" });

test("200 % text at 390 × 844: Discover header, a card, the Filters sheet and detail stay readable", async ({ page, request }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  await doubleText(page);
  expect(await unreadable(page.getByTestId("discover-header")), "Discover header").toEqual([]);
  expect(await unreadable(page.getByRole("navigation", { name: "Primary" })), "capsule").toEqual([]);
  for (const card of await page.locator("#discover-feed [data-card-id]").all().then((all) => all.slice(0, 3))) {
    expect(await unreadable(card), "card").toEqual([]);
  }

  await page.getByTestId("more-filters").click();
  const filters = page.getByRole("dialog", { name: "Filters" });
  await settled(filters);
  expect(await unreadable(filters), "Filters sheet").toEqual([]);

  const res = await request.get("/api/candidates?h=month");
  const event = ((await res.json()) as CandidatesResponse).candidates.find((c) => c.lat !== null);
  expect(event, "the fixture should hold a placed event").toBeDefined();
  await page.goto(`/e/${event!.id}/${event!.slug}`);
  await settle(page);
  await doubleText(page);
  expect(await unreadable(page.locator("main")), "event detail").toEqual([]);

  await page.goto("/privacy");
  await settle(page);
  await doubleText(page);
  expect(await unreadable(page.locator("main")), "privacy notice").toEqual([]);
});
