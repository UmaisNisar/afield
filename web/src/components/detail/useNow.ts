"use client";

import { useEffect, useState } from "react";

/**
 * "Now" for relative times. The first render uses the server's render time, so hydration
 * matches the HTML (which may come from a cache); after mount it follows the clock.
 */
export function useNow(renderedAt: string, everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date(renderedAt));
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0); // catch up with the clock right after hydration
    const timer = window.setInterval(tick, everyMs);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [everyMs]);
  return now;
}
