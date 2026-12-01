import { getEventStatuses } from "@/lib/server/events";
import { clientError, json, serverError } from "@/lib/server/http";
import { IDS_BODY_MAX_BYTES, parseIdsBody, utf8Length } from "@/lib/server/validate";

export const dynamic = "force-dynamic";

/** POST /api/events/by-ids `{ids}`: status refresh for saved events. The body holds only ids. */
export async function POST(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > IDS_BODY_MAX_BYTES) return clientError(413, "Too many ids");

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return clientError(400, "Invalid request");
  }
  if (utf8Length(raw) > IDS_BODY_MAX_BYTES) return clientError(413, "Too many ids");
  const ids = parseIdsBody(raw);
  if (!ids) return clientError(400, "Expected 1 to 200 event ids");

  try {
    return json(await getEventStatuses(ids), "no-store");
  } catch (err) {
    return serverError("events-by-ids", err);
  }
}
