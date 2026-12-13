import pg from "pg";

/**
 * TEST-ONLY DATA for e2e (M7): one labelled synthetic event added to the e2e fixture database, for a
 * case the real data doesn't hold yet (an AI summary and AI labels). Its only slot is 45 days out, past
 * every horizon (Month is 30 days), so it never enters a feed, the map or Surprise; it is reached by
 * its id. Integration tests have their own scenarios (test/integration/scenarios.ts).
 */
export const E2E_AI_EVENT = {
  id: "00000000-0000-4000-8000-0000000e2e07",
  slug: "e2e-test-only-chess-club",
  title: "E2E test-only Chess Club",
  summary: "A chess club at the library.",
  provenance: "ai:gemini-2.5-flash-lite@2026-12",
} as const;

export async function seedE2eScenarios(adminUrl: string, now = new Date()): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const e = E2E_AI_EVENT;
    const start = new Date(now.getTime() + 45 * 86_400_000);
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO events (id, title, slug, category, kind, status, geom, venue_name, neighbourhood_name, price_status,
                           attributes, quality, uniqueness, last_verified_at, summary, summary_provenance)
       VALUES ($1, $2, $3, 'learn-make', 'single', 'scheduled', 'SRID=4326;POINT(-79.3832 43.6532)', 'Synthetic Library',
               NULL, 'unknown', $4::jsonb, 0.500, 0.500, $5, $6, $7)`,
      [e.id, e.title, e.slug, JSON.stringify({
        topics: { v: ["games-hobbies"], p: e.provenance },
        setting: { v: "indoor", p: e.provenance },
        social: { v: "social", p: e.provenance },
      }), now.toISOString(), e.summary, e.provenance],
    );
    await client.query("INSERT INTO event_occurrences (event_id, starts_at, ends_at) VALUES ($1, $2, $3)", [
      e.id, start.toISOString(), new Date(start.getTime() + 2 * 3_600_000).toISOString(),
    ]);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}
