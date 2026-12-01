import { describe, expect, it } from "vitest";
import { memoize } from "./memo";

describe("memoize", () => {
  it("serves one load per key until the TTL passes", async () => {
    let t = 0;
    let loads = 0;
    const get = memoize(async (k: string) => `${k}${++loads}`, 1000, () => t);
    expect(await get("a")).toBe("a1");
    t = 999;
    expect(await get("a")).toBe("a1");
    expect(await get("b")).toBe("b2");
    t = 1000;
    expect(await get("a")).toBe("a3");
  });

  it("shares an in-flight load between concurrent callers", async () => {
    let loads = 0;
    const get = memoize(async () => ++loads, 1000, () => 0);
    expect(await Promise.all([get("a"), get("a"), get("a")])).toEqual([1, 1, 1]);
  });

  it("forgets a failure so the next caller retries", async () => {
    let fail = true;
    const get = memoize(async () => {
      if (fail) throw new Error("down");
      return "up";
    }, 1000, () => 0);
    await expect(get("a")).rejects.toThrow("down");
    fail = false;
    expect(await get("a")).toBe("up");
  });
});
