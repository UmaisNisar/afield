import { errorCode } from "@/lib/db/pool";
import { json } from "@/lib/server/http";
import { getWeather } from "@/lib/server/weather";

export const dynamic = "force-dynamic";

/** GET /api/weather: Toronto now + next 24 h from ECCC, cached 30 min (plan D9). */
export async function GET() {
  try {
    return json(await getWeather(), "public, s-maxage=1800, stale-while-revalidate=1800");
  } catch (err) {
    console.error(`[api] weather failed status=503 code=${errorCode(err)}`);
    return json({ error: "Weather unavailable" }, "no-store", 503);
  }
}
