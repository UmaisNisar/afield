import { execFile } from "node:child_process";
import { NextRequest } from "next/server";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { GET as candidatesGET } from "@/app/api/candidates/route";
import { GET as detailGET } from "@/app/api/e/[id]/route";
import { POST as byIdsPOST } from "@/app/api/events/by-ids/route";
import { GET as searchGET } from "@/app/api/search/route";
import { closePool } from "@/lib/db/pool";
import { db, useReadLogin } from "./helpers";
import { IDS } from "./scenarios";

const req = (path: string) => new NextRequest(`http://localhost${path}`);
const post = (body: string) =>
  new Request("http://localhost/api/events/by-ids", { method: "POST", headers: { "content-type": "application/json" }, body });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!db)("the web login is least-privilege", () => {
  const asReader = async <T,>(fn: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: db!.readUrl });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };

  it("reads all four views", async () => {
    await asReader(async (c) => {
      for (const v of ["v_feed_candidates", "v_event_detail", "v_event_status", "v_search"]) {
        await expect(c.query(`SELECT 1 FROM ${v} LIMIT 1`)).resolves.toBeDefined();
      }
    });
  });

  it("passes scripts/check-web-login.mjs, which prints no URL", async () => {
    const { stdout, code } = await new Promise<{ stdout: string; code: number | null }>((resolve) => {
      execFile(process.execPath, ["scripts/check-web-login.mjs"], { env: { ...process.env, AFIELD_WEB_DB_URL: db!.readUrl } },
        (err, out) => resolve({ stdout: out, code: err ? (typeof err.code === "number" ? err.code : 1) : 0 }));
    });
    expect(stdout).toContain("PASS all checks");
    expect(stdout).not.toMatch(/FAIL/);
    expect(code).toBe(0);
    expect(stdout).not.toContain(new URL(db!.readUrl).password);
    expect(stdout.split("\n").filter(Boolean).every((l) => /^(PASS|FAIL) /.test(l))).toBe(true);
  });

  it("gets 42501 on tables and on writes", async () => {
    await asReader(async (c) => {
      for (const sql of ["SELECT 1 FROM events LIMIT 1", "SELECT 1 FROM source_records LIMIT 1", "SELECT 1 FROM sources LIMIT 1",
        "INSERT INTO sources (key, name, kind, licence_note, reliability) VALUES ('x', 'x', 'api', 'x', 0.5)"]) {
        await expect(c.query(sql)).rejects.toMatchObject({ code: "42501" });
      }
    });
  });
});

describe.skipIf(!db)("routes", () => {
  useReadLogin();

  it("GET /api/candidates: 400 on an unknown horizon, CDN-cacheable JSON otherwise", async () => {
    for (const h of ["", "year", "TODAY", "today;"]) {
      const res = await candidatesGET(req(`/api/candidates?h=${encodeURIComponent(h)}`));
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    const res = await candidatesGET(req("/api/candidates?h=today"));
    expect(res.status).toBe(200);
    // Today: CDN-only, never past window.end, no stale-while-revalidate (lib/server/candidates.ts).
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=0, s-maxage=\d+, must-revalidate$/);
    const body = await res.json();
    expect(body.window.horizon).toBe("today");
    const sMaxAge = Number(/s-maxage=(\d+)/.exec(res.headers.get("cache-control")!)![1]);
    expect(sMaxAge).toBeLessThanOrEqual(Math.max(1, Math.ceil((Date.parse(body.window.end) - Date.now()) / 1000)));
    const week = await candidatesGET(req("/api/candidates?h=week"));
    expect(week.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=600, stale-while-revalidate=3600");
    expect(body.candidates.length).toBeGreaterThan(0);
  });

  it("GET /api/search: 400 outside 2–80 characters", async () => {
    expect((await searchGET(req("/api/search?q=a"))).status).toBe(400);
    expect((await searchGET(req(`/api/search?q=${"x".repeat(81)}`))).status).toBe(400);
    const res = await searchGET(req("/api/search?q=%20%20market%20"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=300");
    expect((await res.json()).query).toBe("market");
  });

  it("GET /api/e/[id]: 404 for unknown or malformed ids, detail otherwise", async () => {
    expect((await detailGET(req("/x"), ctx("not-a-uuid"))).status).toBe(404);
    expect((await detailGET(req("/x"), ctx("00000000-0000-4000-8000-00000000ffff"))).status).toBe(404);
    const res = await detailGET(req("/x"), ctx(IDS.provenance));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=1800");
  });

  it("POST /api/events/by-ids: validates the body and never caches", async () => {
    for (const body of ["", "[]", "{}", '{"ids":[]}', '{"ids":["nope"]}', `{"ids":${JSON.stringify(Array(201).fill(IDS.cancelled))}}`]) {
      expect((await byIdsPOST(post(body))).status).toBe(400);
    }
    expect((await byIdsPOST(post(`{"ids":["${IDS.cancelled}"],"pad":"${"x".repeat(17_000)}"}`))).status).toBe(413);
    const res = await byIdsPOST(post(JSON.stringify({ ids: [IDS.cancelled] })));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).events[0].status).toBe("cancelled");
  });

  it("answers 503 with a generic message, and logs no URL, when the database is unreachable", async () => {
    const saved = process.env.AFIELD_WEB_DB_URL;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await closePool();
      process.env.AFIELD_WEB_DB_URL = "postgres://nobody:secret-pw@127.0.0.1:1/afield";
      const res = await searchGET(req("/api/search?q=market"));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "Couldn't search events" });
      const logged = errors.mock.calls.flat().join(" ");
      expect(logged).toContain("search");
      expect(logged).not.toContain("secret-pw");
      expect(logged).not.toContain("127.0.0.1");
    } finally {
      errors.mockRestore();
      await closePool();
      process.env.AFIELD_WEB_DB_URL = saved;
    }
  });
});
