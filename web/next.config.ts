import type { NextConfig } from "next";

// One id per build. It names the service worker's caches, so a new deploy drops the old ones.
const buildId =
  process.env.NEXT_PUBLIC_BUILD_ID ??
  process.env.VERCEL_DEPLOYMENT_ID ??
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ??
  `local-${Date.now().toString(36)}`;

/*
 * CSP without nonces: nonces would make every page dynamic and break precaching the static
 * /offline page, so Next's inline bootstrap scripts need 'unsafe-inline'. React's dev build also
 * needs 'unsafe-eval', which production never gets.
 *
 * Map (M4): MapLibre fetches tiles and glyphs from OpenFreeMap (connect-src). Its worker is served
 * from our own origin (public/map/vendor, scripts/copy-map-worker.mjs), so worker-src stays 'self'
 * and no blob: worker is needed. The worker gets this same policy from its response headers.
 */
const MAP_TILES_ORIGIN = "https://tiles.openfreemap.org";
const isDev = process.env.NODE_ENV === "development";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  `connect-src 'self' ${MAP_TILES_ORIGIN}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: { NEXT_PUBLIC_BUILD_ID: buildId },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
