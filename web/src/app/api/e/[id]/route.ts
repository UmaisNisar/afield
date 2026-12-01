import type { NextRequest } from "next/server";
import { getEventDetail } from "@/lib/server/events";
import { clientError, json, serverError } from "@/lib/server/http";
import { parseUuid } from "@/lib/server/validate";

export const dynamic = "force-dynamic";

/** GET /api/e/{id}: full detail for one event (any status), 404 when unknown. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = parseUuid((await params).id);
  if (!id) return clientError(404, "Event not found");
  try {
    const detail = await getEventDetail(id);
    if (!detail) return clientError(404, "Event not found");
    return json(detail, "public, s-maxage=1800");
  } catch (err) {
    return serverError("event-detail", err, "Couldn't load this event");
  }
}
