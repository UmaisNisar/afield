import type { NextRequest } from "next/server";
import { clientError, json, serverError } from "@/lib/server/http";
import { searchEvents } from "@/lib/server/search";
import { parseSearchQuery } from "@/lib/server/validate";

export const dynamic = "force-dynamic";

/** GET /api/search?q=: 2–80 characters, at most 30 results. */
export async function GET(request: NextRequest) {
  const q = parseSearchQuery(request.nextUrl.searchParams.get("q"));
  if (!q) return clientError(400, "Search needs 2 to 80 characters");
  try {
    return json(await searchEvents(q), "public, s-maxage=300");
  } catch (err) {
    return serverError("search", err, "Couldn't search events");
  }
}
