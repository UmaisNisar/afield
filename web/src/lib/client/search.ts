"use client";

/**
 * Live search over GET /api/search?q= (never cached by sw.js). Min 2 characters, 250 ms debounce,
 * stale requests aborted. Each settled query records one "search" signal, which carries no text
 * (signals-core drops every field of a search signal).
 */
import { useEffect, useState } from "react";
import type { SearchResult } from "@/lib/contracts";
import { SEARCH_MAX_CHARS, SEARCH_MIN_CHARS, charCount } from "@/lib/server/validate";
import { recordSignal } from "@/lib/store/signals-core";
import { useOnline } from "./online";

// The same limits the server enforces (validate.ts has no server-only imports).
export { SEARCH_MAX_CHARS, SEARCH_MIN_CHARS };
export const SEARCH_DEBOUNCE_MS = 250;

const NO_RESULTS: SearchResult[] = [];

type SearchState = "idle" | "loading" | "ready" | "error";

/**
 * The query as sent, or null when it is too short to search. Shaped so the server always accepts
 * it: control characters become spaces, whitespace collapses, and it is clipped to
 * SEARCH_MAX_CHARS code points (never splitting an emoji) instead of being rejected.
 */
export function normaliseQuery(query: string): string | null {
  const collapsed = query.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  const q = [...collapsed].slice(0, SEARCH_MAX_CHARS).join("").trim();
  return charCount(q) >= SEARCH_MIN_CHARS ? q : null;
}

function parseResults(body: unknown): SearchResult[] | null {
  if (!body || typeof body !== "object") return null;
  const results = (body as { results?: unknown }).results;
  if (!Array.isArray(results)) return null;
  return results.filter(
    (r): r is SearchResult => !!r && typeof r === "object" && typeof (r as SearchResult).id === "string",
  );
}

export function useSearch(query: string): { results: SearchResult[]; state: SearchState; offline: boolean } {
  const online = useOnline();
  const q = normaliseQuery(query);
  const [result, setResult] = useState<{ q: string; results: SearchResult[]; state: "ready" | "error" } | null>(null);

  useEffect(() => {
    if (q === null || !online) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        const results = res.ok ? parseResults(await res.json()) : null;
        if (controller.signal.aborted) return;
        if (results === null) {
          setResult({ q, results: [], state: "error" });
          return;
        }
        setResult({ q, results, state: "ready" });
        recordSignal({ type: "search", eventId: null, category: null, venue: null });
      } catch {
        if (!controller.signal.aborted) setResult({ q, results: [], state: "error" });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, online]);

  if (q === null) return { results: NO_RESULTS, state: "idle", offline: !online };
  if (!online) return { results: NO_RESULTS, state: "error", offline: true };
  // Results for an older query are not shown while the new one loads.
  if (!result || result.q !== q) return { results: NO_RESULTS, state: "loading", offline: false };
  return { results: result.results, state: result.state, offline: false };
}
