import pg from "pg";
import { nextDayBoundary } from "../../src/lib/time/horizon";

/**
 * Synthetic rows added on top of the real-data fixture, for cases the real data doesn't have
 * (no cancelled events, no rule/ai attributes, no images today) or needs exact timing for.
 * Ids are fixed and obviously synthetic.
 */
export const IDS = {
  boundaryIn: "00000000-0000-4000-8000-00000000b001",
  boundaryOut: "00000000-0000-4000-8000-00000000b002",
  provenance: "00000000-0000-4000-8000-00000000b003",
  cancelled: "00000000-0000-4000-8000-00000000b004",
  longSeries: "00000000-0000-4000-8000-00000000b005",
} as const;

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export async function seedScenarios(adminUrl: string, now: Date): Promise<void> {
  const boundary = nextDayBoundary(now).getTime();
  const at = (ms: number) => new Date(ms).toISOString();
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const event = (id: string, title: string, extra: { status?: string; kind?: string; attributes?: object; image?: object } = {}) =>
      client.query(
        `INSERT INTO events (id, title, slug, category, kind, status, geom, venue_name, neighbourhood_name,
                             price_status, attributes, image, quality, uniqueness, last_verified_at, description)
         VALUES ($1, $2, $3, 'arts-exhibitions', $4::event_kind, $5::event_status,
                 'SRID=4326;POINT(-79.3832 43.6532)', 'Synthetic Hall', 'Synthetic Park',
                 'unknown', $6::jsonb, $7::jsonb, 0.800, 0.500, $8, 'Synthetic scenario row for web integration tests.')`,
        [id, title, title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), extra.kind ?? "single", extra.status ?? "scheduled",
          JSON.stringify(extra.attributes ?? {}), extra.image ? JSON.stringify(extra.image) : null, at(now.getTime())],
      );
    const occurrence = (eventId: string, start: number, end: number | null) =>
      client.query("INSERT INTO event_occurrences (event_id, starts_at, ends_at) VALUES ($1, $2, $3)", [eventId, at(start), end === null ? null : at(end)]);

    // 04:30 and 05:30 Toronto on the next going-out-day boundary.
    await event(IDS.boundaryIn, "Synthetic Late Set 0430");
    await occurrence(IDS.boundaryIn, boundary - 30 * MIN, boundary - 5 * MIN);
    await event(IDS.boundaryOut, "Synthetic Early Set 0530");
    await occurrence(IDS.boundaryOut, boundary + 30 * MIN, boundary + 90 * MIN);

    // Facts of every provenance; only source/venue may reach the client. Plus a displayable image.
    await event(IDS.provenance, "Synthetic Provenance Show", {
      attributes: {
        age: { v: "19+", p: "source" },
        accessibility: { v: ["accessible_event"], p: "venue" },
        // big-events D4: the City's headline flag reaches facts (source provenance).
        featured: { v: true, p: "source" },
        setting: { v: "indoor", p: "rule:venue-kind" },
        booking: { v: "required", p: "ai:2026-12" },
        language: { v: ["English"], p: "ai:2026-12" },
        // M7: AI labels in the current format: ranking features, never facts.
        topics: { v: ["visual-art"], p: "ai:gemini-2.5-flash-lite@2026-12" },
        social: { v: "solo-friendly", p: "ai:gemini-2.5-flash-lite@2026-12" },
      },
      image: { url: "https://images.example.test/a.jpg", width: 1200, height: 800, dominant: "#AA3300", credit: null, status: "ok" },
    });
    // Inside Today whatever the clock: Today ends at the next 05:00 boundary, so "now + 1 h" falls
    // outside it between 04:00 and 05:00 Toronto (CI failed at 04:09). Start no later than 30 min
    // before the boundary (possibly already on), and always end after now.
    const provStart = Math.min(now.getTime() + 60 * MIN, boundary - 30 * MIN);
    await occurrence(IDS.provenance, provStart, Math.max(provStart + 60 * MIN, now.getTime() + 10 * MIN));
    await client.query(
      `INSERT INTO source_records (source_id, source_event_id, event_id, source_url)
       SELECT id, 'synthetic-provenance', $1, 'https://www.toronto.ca/synthetic' FROM sources WHERE key = 'toronto-open-data-events'`,
      [IDS.provenance],
    );

    await event(IDS.cancelled, "Synthetic Cancelled Concert", { status: "cancelled" });
    await occurrence(IDS.cancelled, now.getTime() + DAY, now.getTime() + DAY + 120 * MIN);

    // Weekly for 10 weeks from tomorrow: 5 slots in Month (30 days), last one ~64 days out.
    await event(IDS.longSeries, "Synthetic Weekly Workshop", { kind: "series" });
    for (let week = 0; week < 10; week++) {
      const start = now.getTime() + DAY + week * 7 * DAY;
      await occurrence(IDS.longSeries, start, start + 120 * MIN);
    }
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}
