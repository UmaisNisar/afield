import pkg from "../../../../package.json";

export const dynamic = "force-dynamic";

/** Liveness for uptime checks. No database access in M1. */
export function GET() {
  return Response.json(
    {
      ok: true,
      version: pkg.version,
      commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local",
      time: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
