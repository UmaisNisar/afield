#!/usr/bin/env node
/*
 * Copies MapLibre's worker into public/map/vendor/ (git-ignored) before `next dev` / `next build`.
 *
 * maplibre-gl 6 finds its worker next to its own module via import.meta.url, which a bundler
 * rewrites, so the app sets the worker URL explicitly (components/map/engine.ts). Serving it from
 * our own origin keeps the CSP at `worker-src 'self'`: no blob: workers. The file is the package's
 * own build, unchanged (BSD-3-Clause, licence header kept).
 */
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pkg = require.resolve("maplibre-gl/package.json");
const from = join(dirname(pkg), "dist", "maplibre-gl-worker.mjs");
const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "map", "vendor");
// .js, not .mjs: every static host serves .js as JavaScript, which a module worker requires.
const to = join(outDir, "maplibre-gl-worker.js");

await mkdir(outDir, { recursive: true });
await copyFile(from, to);
console.log(`map worker: ${to}`);
