import type { NextRequest } from "next/server";
import { candidatesCacheControl, getCandidatesCached } from "@/lib/server/candidates";
import { clientError, json, serverError } from "@/lib/server/http";
import { parseHorizon } from "@/lib/server/validate";

export const dynamic = "force-dynamic";

/** GET /api/candidates?h=today|week|month: one CDN-cached payload per horizon (plan D3). */
export async function GET(request: NextRequest) {
  const horizon = parseHorizon(request.nextUrl.searchParams.get("h"));
  if (!horizon) return clientError(400, "Unknown horizon");
  try {
    const body = await getCandidatesCached(horizon);
    // Never cached past window.end, and no stale "today" (see candidatesCacheControl).
    return json(body, candidatesCacheControl(body));
  } catch (err) {
    return serverError("candidates", err);
  }
}
