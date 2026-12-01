import { connection } from "next/server";
import { DiscoverScreen } from "@/components/discover/DiscoverScreen";
import type { CandidatesResponse, Horizon } from "@/lib/contracts";
import { parseDiscoveryContext, serialiseDiscoveryContext } from "@/lib/discovery-context";
import { getCandidatesCached } from "@/lib/server/candidates";

const EMBEDDED: ReadonlySet<Horizon> = new Set(["today", "week"]);
const INITIAL_DATA_DEADLINE_MS = 700;

export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Rendered per request: the contextual title depends on the current Toronto time.
  await connection();
  const context = parseDiscoveryContext(await searchParams);

  // Today and This week ship with the page (~13 / ~62 KB gz on production data) so the feed needs
  // no client round trip. Month (~141 KB gz, a documented exception to the 60 KB payload budget,
  // TECHNICAL_ARCHITECTURE §8) would bloat the HTML: the device fetches it only when chosen (CDN
  // and service worker cached).
  // Memoised per instance for 10 min (lib/server), so this is not a database query per page
  // view. If the database is unreachable the page still renders and the device fetches.
  // A deadline keeps the HTML fast when Neon is waking from scale-to-zero (measured 2026-11-30:
  // ~3.4 s to first paint on a cold database). Past it, the page ships with the skeleton and the
  // device fetches /api/candidates (CDN-cached); the query keeps running and warms the memo.
  let initialData: CandidatesResponse | null = null;
  if (EMBEDDED.has(context.horizon)) {
    const load = getCandidatesCached(context.horizon).catch((error: unknown) => {
      console.error("discover: initial candidates unavailable:", error instanceof Error ? error.name : "unknown");
      return null;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), INITIAL_DATA_DEADLINE_MS);
    });
    initialData = await Promise.race([load, deadline]);
    clearTimeout(timer);
  }

  return (
    <DiscoverScreen
      initialNow={new Date().toISOString()}
      initialQuery={serialiseDiscoveryContext(context)}
      initialData={initialData}
    />
  );
}
