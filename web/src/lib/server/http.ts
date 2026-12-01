import "server-only";
import { DbUnavailableError, errorCode } from "@/lib/db/pool";

/** Shared response helpers for the read-model routes. Clients get generic messages only. */

export function json(body: unknown, cacheControl: string, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": cacheControl } });
}

/** 4xx with a short generic message; never cached. */
export function clientError(status: 400 | 404 | 413, message: string): Response {
  return json({ error: message }, "no-store", status);
}

/**
 * 503 when the database is unreachable, 500 for anything else. Logs the route and an error code,
 * never the URL, the query, the input or the server's message.
 */
export function serverError(route: string, err: unknown, message = "Couldn't load events"): Response {
  const unavailable = err instanceof DbUnavailableError;
  console.error(`[api] ${route} failed status=${unavailable ? 503 : 500} code=${errorCode(err)}`);
  return json({ error: message }, "no-store", unavailable ? 503 : 500);
}
