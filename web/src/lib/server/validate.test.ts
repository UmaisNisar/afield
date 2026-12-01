import { describe, expect, it } from "vitest";
import {
  IDS_BODY_MAX_BYTES,
  SEARCH_MAX_CHARS,
  SEARCH_MIN_CHARS,
  charCount,
  parseHorizon,
  parseIdsBody,
  parseSearchQuery,
  parseUuid,
  prefixTsQuery,
} from "./validate";

const A = "0b5b2a8e-4c1e-4b7a-9f3e-1d2c3b4a5f60";
const B = "1F2E3D4C-5B6A-4798-8A7B-6C5D4E3F2A10";

describe("parseHorizon", () => {
  it("accepts the three horizons only", () => {
    expect(parseHorizon("today")).toBe("today");
    expect(parseHorizon("week")).toBe("week");
    expect(parseHorizon("month")).toBe("month");
    for (const bad of [null, "", "Today", "year", "today ", "month;"]) expect(parseHorizon(bad)).toBeNull();
  });
});

describe("parseSearchQuery", () => {
  it("trims and collapses whitespace", () => {
    expect(parseSearchQuery("  jazz \t  night ")).toBe("jazz night");
  });

  it("needs 2–80 characters after trimming, counted as characters", () => {
    expect(parseSearchQuery("a")).toBeNull();
    expect(parseSearchQuery("  a  ")).toBeNull();
    expect(parseSearchQuery("ab")).toBe("ab");
    expect(parseSearchQuery("x".repeat(80))).toHaveLength(80);
    expect(parseSearchQuery("x".repeat(81))).toBeNull();
    expect(parseSearchQuery("é".repeat(80))).not.toBeNull();
    expect(parseSearchQuery(null)).toBeNull();
  });

  it("rejects control characters", () => {
    expect(parseSearchQuery("jazz\u0000night")).toBeNull();
    expect(parseSearchQuery("jazz\u001bnight")).toBeNull();
  });
});

describe("parseUuid", () => {
  it("accepts UUIDs in either case and returns lower case", () => {
    expect(parseUuid(A)).toBe(A);
    expect(parseUuid(B)).toBe(B.toLowerCase());
  });

  it("rejects everything else", () => {
    for (const bad of [undefined, null, 42, "", "not-a-uuid", `${A} `, `{${A}}`, "1' OR '1'='1", A.replace(/-/g, "")]) {
      expect(parseUuid(bad)).toBeNull();
    }
  });
});

describe("parseIdsBody", () => {
  it("returns de-duplicated lower-case ids", () => {
    expect(parseIdsBody(JSON.stringify({ ids: [A, B, A.toUpperCase()] }))).toEqual([A, B.toLowerCase()]);
  });

  it("needs 1–200 valid UUIDs in an object", () => {
    expect(parseIdsBody(JSON.stringify({ ids: Array(200).fill(A) }))).toEqual([A]);
    for (const bad of ["", "null", "[]", "{}", '{"ids":"x"}', '{"ids":[]}', `{"ids":["${A}", 5]}`, `{"ids":["${A}", "nope"]}`, "{bad json"]) {
      expect(parseIdsBody(bad)).toBeNull();
    }
    expect(parseIdsBody(JSON.stringify({ ids: Array(201).fill(A) }))).toBeNull();
  });

  it("rejects bodies over 16 KB", () => {
    const body = JSON.stringify({ ids: [A], pad: "x".repeat(IDS_BODY_MAX_BYTES) });
    expect(parseIdsBody(body)).toBeNull();
  });
});

describe("prefixTsQuery", () => {
  it("ANDs the words and makes the last one a prefix", () => {
    expect(prefixTsQuery("Jazz conc")).toBe("jazz & conc:*");
    expect(prefixTsQuery("market")).toBe("market:*");
  });

  it("strips every tsquery operator so input can't change the query's structure", () => {
    expect(prefixTsQuery("a & b | !c <-> (d):*")).toBe("a & b & c & d:*");
    expect(prefixTsQuery("'; DROP TABLE events; --")).toBe("drop & table & events:*");
    expect(prefixTsQuery("!!! ---")).toBeNull();
  });

  it("keeps letters beyond ASCII and caps the token count", () => {
    expect(prefixTsQuery("café crème")).toBe("café & crème:*");
    expect(prefixTsQuery("a b c d e f g h i j")?.split(" & ")).toHaveLength(8);
  });
});

describe("search limits shared with the device", () => {
  it("normaliseQuery's output is always accepted by parseSearchQuery, counted in code points", async () => {
    const { normaliseQuery, SEARCH_MAX_CHARS: deviceMax, SEARCH_MIN_CHARS: deviceMin } = await import("@/lib/client/search");
    expect(deviceMax).toBe(SEARCH_MAX_CHARS);
    expect(deviceMin).toBe(SEARCH_MIN_CHARS);

    // Too long: clipped to the max instead of a 400.
    const long = normaliseQuery("x".repeat(100))!;
    expect(charCount(long)).toBe(SEARCH_MAX_CHARS);
    expect(parseSearchQuery(long)).toBe(long);

    // Emoji are one character each (two UTF-16 units) and are never split into a lone surrogate.
    const emoji = normaliseQuery("😀".repeat(SEARCH_MAX_CHARS + 5))!;
    expect(charCount(emoji)).toBe(SEARCH_MAX_CHARS);
    expect(emoji.length).toBe(SEARCH_MAX_CHARS * 2);
    expect(parseSearchQuery(emoji)).toBe(emoji);
    expect(() => encodeURIComponent(emoji)).not.toThrow();
    expect(parseSearchQuery("😀".repeat(SEARCH_MAX_CHARS))).not.toBeNull();
    expect(parseSearchQuery("😀".repeat(SEARCH_MAX_CHARS + 1))).toBeNull();

    // One emoji is one character: below the minimum on both sides.
    expect(normaliseQuery("😀")).toBeNull();
    expect(parseSearchQuery("😀")).toBeNull();

    // Control characters (which the server rejects) become spaces on the device.
    const pasted = normaliseQuery("jazz\u0000night\u001b")!;
    expect(pasted).toBe("jazz night");
    expect(parseSearchQuery(pasted)).toBe(pasted);
  });
});
