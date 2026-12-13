import { describe, expect, it } from "vitest";
import type { Candidate, CandidateFeatures, SignalEvent, Slot } from "@/lib/contracts";
import { makeCandidate, weekInput, weekNow, weekReal, windowOf } from "./__fixtures__/make";
import { withSyntheticFeatures } from "./__fixtures__/replay";
import { assertGrounded } from "./__fixtures__/grounding";
import { explain } from "./explain";
import { signalFields } from "./profile";
import { relevanceParts, scoreCandidate, type ScoreContext } from "./score";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { composeFeed } from "./index";
import { composeFeedDetailed, rankList } from "./slate";
import { surprise } from "./surprise";
import type { RankingInput, WeatherHour } from "./types";
import { WEATHER_TEXT } from "./explain";
import { badWeather, representativeHours, slotWeather, toHours, weatherOutlook } from "./weather";

/**
 * M7 (plan decision 2, RECOMMENDATION_ENGINE §3–4, §6): the ranking-only features. They move the
 * score; they are never words on a card unless a source or venue states the setting.
 */

const now = new Date("2026-11-30T20:00:00Z"); // Mon 15:00 EST
const MIN = 60_000;
const at = (min: number) => new Date(now.getTime() + min * MIN).toISOString();
const slotIn = (startMin: number): Slot => ({ start: at(startMin), end: at(startMin + 120), allDay: false });
const hours = (precipChance: number | null, temperatureC: number | null, from = now): WeatherHour[] =>
  Array.from({ length: 24 }, (_, i) => ({ at: new Date(Math.floor(from.getTime() / 3_600_000) * 3_600_000 + i * 3_600_000).toISOString(), precipChance, temperatureC }));
const RAIN = hours(80, 5);
const FINE = hours(10, 5);
const withFeatures = (c: Candidate, features: CandidateFeatures): Candidate => ({ ...c, features });

const signal = (over: Partial<SignalEvent>): SignalEvent => ({ type: "save", at: now.getTime(), eventId: "x", category: "outdoors-active", venue: null, ...over });

describe("signalFields records the features, only where the candidate has them", () => {
  it("copies topics, setting and social; leaves them out without features", () => {
    const c = makeCandidate({ features: { topics: ["nature-parks", "walks-tours"], setting: "outdoor", social: "social" } });
    expect(signalFields(c, null)).toMatchObject({ topics: ["nature-parks", "walks-tours"], setting: "outdoor", social: "social" });
    const plain = signalFields(makeCandidate(), null);
    expect(plain).not.toHaveProperty("topics");
    expect(plain).not.toHaveProperty("setting");
    expect(plain).not.toHaveProperty("social");
  });
});

describe("the profile folds topics, settings and social modes, each value on its own", () => {
  it("leans outdoor and social from saves of outdoor, social events; topics by value", () => {
    const log = [1, 2, 3].map((i) => signal({ eventId: `o${i}`, topics: ["nature-parks"], setting: "outdoor", social: "social" }));
    const p = summariseSignals(log, now);
    expect(p.settingAffinity.outdoor).toBeGreaterThan(0.5);
    expect(p.settingAffinity.indoor).toBe(0);
    expect(p.socialAffinity.social).toBeGreaterThan(0.5);
    expect(p.topicAffinity.get("nature-parks")).toBeCloseTo(p.categoryAffinity["outdoors-active"]);
    expect(p.dimensionEvidence.setting).toBeCloseTo(p.dimensionEvidence.category);
  });

  it("6 indoor and 3 outdoor saves leave both positive (a single axis made outdoor −0.76); a dismiss counts against its own value", () => {
    const saves = [
      ...Array.from({ length: 6 }, (_, i) => signal({ eventId: `i${i}`, setting: "indoor", social: "solo-friendly" })),
      ...Array.from({ length: 3 }, (_, i) => signal({ eventId: `o${i}`, setting: "outdoor", social: "social" })),
    ];
    const p = summariseSignals(saves, now);
    expect(p.settingAffinity.indoor).toBeGreaterThan(p.settingAffinity.outdoor);
    expect(p.settingAffinity.outdoor).toBeGreaterThan(0.5);
    expect(p.socialAffinity.social).toBeGreaterThan(0.5);
    expect(p.dimensionEvidence.setting).toBeCloseTo(9);
    const dismissed = summariseSignals([signal({ type: "dismiss", eventId: "c", setting: "outdoor" }), signal({ eventId: "m", setting: "mixed" })], now);
    expect(dismissed.settingAffinity.outdoor).toBeLessThan(0);
    expect(dismissed.settingAffinity.mixed).toBeGreaterThan(0);
    expect(dismissed.settingAffinity.indoor).toBe(0);
  });

  it("entries without features (pre-M7, or invalid old data) add nothing to the new dimensions", () => {
    const old = { ...signal({}), topics: ["religion"], setting: "rooftop", social: "constructor" } as unknown as SignalEvent;
    const p = summariseSignals([signal({}), old], now);
    expect(p.topicAffinity.size).toBe(0);
    expect(p.settingAffinity).toEqual(EMPTY_SIGNALS.settingAffinity);
    expect(p.socialAffinity).toEqual(EMPTY_SIGNALS.socialAffinity);
    expect(p.categoryAffinity["outdoors-active"]).toBeGreaterThan(0);
  });
});

describe("relevance uses the features, and is unchanged without them", () => {
  const profile = summariseSignals(
    Array.from({ length: 12 }, (_, i) => signal({ eventId: `o${i}`, topics: ["nature-parks"], setting: "outdoor", social: "social" })),
    now,
  );
  const ctx: ScoreContext = { horizon: "week", now, windowEnd: Date.parse("2026-12-07T10:00:00Z"), signals: profile, personalisation: true, c: 1 };
  const base = makeCandidate({ category: "learn-make", slots: [slotIn(60)] });

  it("an outdoor, social, nature-parks event scores higher than its indoor, solo twin", () => {
    const liked = withFeatures(base, { topics: ["nature-parks"], setting: "outdoor", social: "social" });
    const other = withFeatures(base, { topics: ["books-reading"], setting: "indoor", social: "solo-friendly" });
    const parts = relevanceParts(liked, liked.slots[0]!, profile);
    expect(parts.topic).toBeGreaterThan(0);
    expect(parts.setting).toBeGreaterThan(0);
    expect(parts.social).toBeGreaterThan(0);
    expect(relevanceParts(other, other.slots[0]!, profile).setting).toBe(0); // nothing known about indoor
    expect(scoreCandidate(liked, liked.slots[0]!, ctx).total).toBeGreaterThan(scoreCandidate(other, other.slots[0]!, ctx).total);
  });

  it("without features the new parts are 0, so M6 scores are unchanged", () => {
    const parts = relevanceParts(base, base.slots[0]!, profile);
    expect([parts.topic, parts.setting, parts.social]).toEqual([0, 0, 0]);
  });
});

describe("weather_fit (RECOMMENDATION_ENGINE §4)", () => {
  it("an hour is bad at ≥ 60 % precipitation, below −10 °C or above 32 °C", () => {
    expect(badWeather({ precipChance: 60, temperatureC: 5 })).toBe("precipitation");
    expect(badWeather({ precipChance: 70, temperatureC: -4 })).toBe("precipitation"); // flurries: not "rain"
    expect(badWeather({ precipChance: 59, temperatureC: 5 })).toBeNull();
    expect(badWeather({ precipChance: null, temperatureC: -10.5 })).toBe("cold");
    expect(badWeather({ precipChance: 0, temperatureC: -10 })).toBeNull();
    expect(badWeather({ precipChance: 0, temperatureC: 32.5 })).toBe("heat");
    expect(badWeather({ precipChance: 0, temperatureC: 32 })).toBeNull();
    expect(badWeather({ precipChance: null, temperatureC: null })).toBeNull();
  });

  const ctx = (weather: WeatherHour[] | null): ScoreContext => ({
    horizon: "today", now, windowEnd: Date.parse(at(600)), signals: EMPTY_SIGNALS, personalisation: true, c: 0, weather: weatherOutlook(weather),
  });
  const ev = (setting: CandidateFeatures["setting"] | undefined, startMin = 60) =>
    makeCandidate({ slots: [slotIn(startMin)], ...(setting ? { features: { setting } } : {}) });
  const term = (c: Candidate, weather: WeatherHour[] | null) => scoreCandidate(c, c.slots[0]!, ctx(weather)).terms.weather;

  it("outdoor −0.6 and indoor +0.2 (× 0.3) in bad weather; mixed, unknown setting and fine weather 0", () => {
    expect(term(ev("outdoor"), RAIN)).toBeCloseTo(-0.18);
    expect(term(ev("indoor"), RAIN)).toBeCloseTo(0.06);
    expect(term(ev("outdoor"), hours(0, -15))).toBeCloseTo(-0.18);
    expect(term(ev("mixed"), RAIN)).toBe(0);
    expect(term(ev(undefined), RAIN)).toBe(0);
    expect(term(ev("outdoor"), FINE)).toBe(0);
    expect(term(ev("outdoor"), null)).toBe(0);
  });

  it("uses the hour of the slot (or now, for something on now) and is 0 outside the forecast", () => {
    const rainLater = [...hours(0, 5).slice(0, 3), ...hours(90, 5).slice(3)];
    expect(term(ev("outdoor", 30), rainLater)).toBe(0);
    expect(term(ev("outdoor", 4 * 60), rainLater)).toBeCloseTo(-0.18);
    expect(term(ev("outdoor", -30), RAIN)).toBeCloseTo(-0.18); // on now: the hour now
    expect(term(ev("outdoor", 30 * 60), RAIN)).toBe(0); // past the 24 h forecast: no guess
  });

  it("judges a slot by its representative hours: all-day at 12:00 and 15:00, else up to 3 h from the start; bad when most are", () => {
    const H = 3_600_000;
    const allDay: Slot = { start: "2026-12-01T05:00:00Z", end: "2026-12-02T05:00:00Z", allDay: true }; // Tue 00:00 Toronto
    expect(representativeHours(allDay, now.getTime())).toEqual([Date.parse("2026-12-01T17:00:00Z"), Date.parse("2026-12-01T20:00:00Z")]);
    const long: Slot = { start: at(60), end: at(60 + 8 * 60), allDay: false }; // 10:00–18:00-like: 3 hours, not 8
    expect(representativeHours(long, now.getTime())).toHaveLength(3);
    // Rain only in the first hour of a 3-hour window: 1 of 3 bad → not bad. In two of three → bad.
    const base = Math.floor(Date.parse(at(60)) / H) * H;
    const rainAt = (...offs: number[]) => weatherOutlook(hours(0, 5).map((h) => (offs.some((o) => Date.parse(h.at) === base + o * H) ? { ...h, precipChance: 90 } : h)));
    const aligned: Slot = { start: new Date(base).toISOString(), end: new Date(base + 8 * H).toISOString(), allDay: false };
    expect(slotWeather(rainAt(0), aligned, now.getTime())).toBeNull();
    expect(slotWeather(rainAt(0, 1), aligned, now.getTime())).toBe("precipitation");
    // An all-day slot is not judged on its midnight start: rain at 00:00 only is fine weather.
    const tomorrow0 = Date.parse("2026-12-01T05:00:00Z");
    const midnightRain = weatherOutlook(hours(0, 5).map((h) => (Date.parse(h.at) === tomorrow0 ? { ...h, precipChance: 95 } : h)));
    expect(slotWeather(midnightRain, allDay, now.getTime())).toBeNull();
    expect(slotWeather(null, aligned, now.getTime())).toBeUndefined();
  });

  it("hides nothing: the outdoor event is still in the feed in the rain, just lower", () => {
    const outdoor = makeCandidate({ id: "outdoor", quality: 0.9, slots: [slotIn(90)], features: { setting: "outdoor" } });
    const indoor = makeCandidate({ id: "indoor", quality: 0.8, slots: [slotIn(90)], features: { setting: "indoor" } });
    const input = (weather: WeatherHour[] | null) =>
      weekInput({ candidates: [outdoor, indoor], now, window: windowOf("today", now.toISOString(), at(600)), weather });
    const order = (weather: WeatherHour[] | null) => rankList(input(weather)).map((i) => i.candidate.id);
    expect(order(FINE)).toEqual(["outdoor", "indoor"]);
    expect(order(RAIN)).toEqual(["indoor", "outdoor"]);
    expect(composeFeedDetailed(input(RAIN)).eligible).toBe(2);
  });
});

describe("explanations never use an AI setting (hard rule 5)", () => {
  const ctxFor = (weather: WeatherHour[]): ScoreContext => ({
    horizon: "week", now, windowEnd: Date.parse("2026-12-07T10:00:00Z"), signals: EMPTY_SIGNALS, personalisation: true, c: 0, weather: weatherOutlook(weather),
  });
  // A series with no timing, urgency or uniqueness fact (and uniqueness 0): weather is the only term with words.
  const series = makeCandidate({ kind: "series", slotCount: 3, uniqueness: 0, finalEnd: "2026-12-30T00:00:00Z", slots: [slotIn(20 * 60)] });
  const reason = (c: Candidate) => {
    const breakdown = scoreCandidate(c, c.slots[0]!, ctxFor(RAIN));
    return explain({ candidate: c, slot: c.slots[0]!, bucket: "quality", breakdown }, { now, c: 0 });
  };

  it("an AI indoor setting moves the score but gives no reason; a venue-stated one does", () => {
    const ai = withFeatures(series, { setting: "indoor" });
    expect(scoreCandidate(ai, ai.slots[0]!, ctxFor(RAIN)).terms.weather).toBeGreaterThan(0);
    expect(reason(ai)).toBeNull();
    const stated = { ...ai, facts: { setting: "indoor" as const } };
    expect(reason(stated)).toEqual({ term: "weather", text: "Indoors, with rain or snow likely" });
    expect(reason({ ...stated, features: undefined })).toBeNull(); // no weather_fit, no weather reason
  });

  it("words the reason by its trigger, from the values the score used: precipitation (snow too), cold, heat", () => {
    const stated = { ...withFeatures(series, { setting: "indoor" }), facts: { setting: "indoor" as const } };
    const say = (weather: WeatherHour[]) => {
      const breakdown = scoreCandidate(stated, stated.slots[0]!, ctxFor(weather));
      return explain({ candidate: stated, slot: stated.slots[0]!, bucket: "quality", breakdown }, { now, c: 0 })?.text;
    };
    expect(say(hours(70, -4))).toBe(WEATHER_TEXT.precipitation); // flurries at −4 °C: never "rain" alone
    expect(say(hours(70, -4))).not.toMatch(/^Indoors, with rain likely$/);
    expect(say(hours(10, -15))).toBe("Indoors, on a bitterly cold day");
    expect(say(hours(10, 34))).toBe("Indoors, on a very hot day");
    expect(say(hours(10, 5))).toBeUndefined();
  });

  it("over the real week with AI settings on every event and rain all day: no card, list or Surprise reason names a setting", () => {
    const settings = ["indoor", "outdoor", "mixed"] as const;
    const candidates = weekReal.candidates.map((c, i) => withFeatures(c, { setting: settings[i % 3]! }));
    const input: RankingInput = weekInput({ candidates, weather: hours(90, 5, weekNow) });
    const feed = composeFeedDetailed(input);
    const items = [...feed.blocks.flatMap((b) => b.items), ...rankList(input), ...surprise(input).flatMap((s) => (s.item ? [s.item] : []))];
    expect(items.some((i) => i.explanation)).toBe(true);
    for (const item of items) {
      expect(item.explanation?.text ?? "").not.toMatch(/\b(indoors?|outdoors?|rain|cold|heat)\b/i);
      assertGrounded(item, weekNow, feed.c);
    }
  });
});

describe("Surprise prefers indoor events in bad weather, without saying so", () => {
  it("rain moves Close by from the better outdoor event to the indoor one; the reason is not about weather", () => {
    const outdoor = makeCandidate({ id: "out", venue: "A", quality: 0.95, slots: [slotIn(60)], features: { setting: "outdoor" } });
    const indoor = makeCandidate({ id: "in", venue: "B", quality: 0.8, slots: [slotIn(60)], features: { setting: "indoor" } });
    const input = (weather: WeatherHour[]) => weekInput({ candidates: [outdoor, indoor], now, window: windowOf("week", now.toISOString(), "2026-12-07T10:00:00Z"), weather });
    const closeBy = (weather: WeatherHour[]) => surprise(input(weather)).find((s) => s.kind === "close-by")!.item!;
    expect(closeBy(FINE).candidate.id).toBe("out");
    const wet = closeBy(RAIN);
    expect(wet.candidate.id).toBe("in");
    expect(wet.explanation?.term).not.toBe("weather");
  });
});

describe("toHours (the forecast the page and the device pass to ranking)", () => {
  it("keeps at most 24 hours with a readable time; out-of-range values become null", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ at: at(i * 60), precipChance: 50, temperatureC: 5 }));
    expect(toHours({ hours: many })).toHaveLength(24);
    expect(toHours({ hours: [{ at: at(0), precipChance: 120, temperatureC: -95 }, { at: "soon", precipChance: 1, temperatureC: 1 }] })).toEqual([
      { at: at(0), precipChance: null, temperatureC: null },
    ]);
    expect(toHours({ hours: [{ at: at(0), precipChance: "60", temperatureC: Number.NaN }] })).toEqual([{ at: at(0), precipChance: null, temperatureC: null }]);
    expect(toHours({ hours: [] })).toBeNull();
    expect(toHours({ error: "Weather unavailable" })).toBeNull();
    expect(toHours(null)).toBeNull();
  });
});

describe("performance with features and a forecast", () => {
  it("composes 400 real candidates (synthetic features, rain, a learned profile) within the 15 ms budget", () => {
    const candidates = withSyntheticFeatures(weekReal.candidates.slice(0, 400));
    const log = candidates.slice(0, 60).map((c, i) => ({ ...signal({ eventId: c.id, category: c.category, at: weekNow.getTime() - i * 3_600_000 }), ...signalFields(c, c.slots[0]!) }));
    const input = weekInput({ candidates, signals: summariseSignals(log, weekNow), weather: hours(90, 5, weekNow) });
    for (let i = 0; i < 5; i++) composeFeed({ ...input, seed: 100 + i }); // warm up (JIT)
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      composeFeed({ ...input, seed: i });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.info(`composeFeed(400, M7 features + forecast + profile) median ${times[3]!.toFixed(1)} ms, all ${times.map((t) => t.toFixed(1)).join(" / ")}`);
    expect(times[3]!).toBeLessThan(15);
  });
});
