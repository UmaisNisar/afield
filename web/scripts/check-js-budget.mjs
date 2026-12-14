// JS budget check for Discover (`/`), run after `next build` (npm run check:budget, ci-web.yml).
//
// Sums the gzip size (level 6) of the scripts a cold load of `/` runs before anything is lazy:
// the root main files (.next/build-manifest.json, Next's and React's runtime) plus the `/` page's
// entry chunks (.next/server/app/page_client-reference-manifest.js, entryJSFiles for
// "[project]/src/app/page", which include the root layout's). That is the set the HTML references;
// it matches the browser's own count of Discover's scripts (TECHNICAL_ARCHITECTURE §8, M8).
// Lazy chunks (sheets, the Map screen, MapLibre) are not counted. The polyfill file is not counted
// either: it is a nomodule script that modern browsers never download.
//
// Fails when the total is over the ceiling in perf-budget.json, or when the build output isn't
// shaped as expected (a Next upgrade that moves the manifests must not pass silently).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const next = join(web, ".next");
const PAGE_ENTRY = "[project]/src/app/page";

function fail(message) {
  console.error(`check-js-budget: ${message}`);
  process.exit(1);
}

function read(path, what) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fail(`${what} not found at ${path}. Run \`npm run build\` first.`);
  }
}

const budget = JSON.parse(read(join(web, "perf-budget.json"), "perf-budget.json"));
const ceiling = budget.discoverInitialJsGzBytes;
if (!Number.isInteger(ceiling) || ceiling <= 0) fail("perf-budget.json needs a positive integer discoverInitialJsGzBytes");

const buildManifest = JSON.parse(read(join(next, "build-manifest.json"), "build-manifest.json"));
const rootMain = buildManifest.rootMainFiles;
if (!Array.isArray(rootMain) || rootMain.length === 0) fail("build-manifest.json has no rootMainFiles");

// The client reference manifest is a script that assigns globalThis.__RSC_MANIFEST["/page"].
const sandbox = { globalThis: {} };
sandbox.globalThis = sandbox;
runInNewContext(read(join(next, "server", "app", "page_client-reference-manifest.js"), "the `/` client reference manifest"), sandbox);
const pageEntry = sandbox.__RSC_MANIFEST?.["/page"]?.entryJSFiles?.[PAGE_ENTRY];
if (!Array.isArray(pageEntry) || pageEntry.length === 0) fail(`no entryJSFiles for ${PAGE_ENTRY}`);

const files = [...new Set([...rootMain, ...pageEntry])];
let total = 0;
const rows = files.map((file) => {
  const gz = gzipSync(readFileSync(join(next, file)), { level: 6 }).length;
  total += gz;
  return `  ${String(gz).padStart(7)}  ${file}`;
});

const kb = (bytes) => `${(bytes / 1000).toFixed(1)} KB`;
console.log(`Discover (/) initial JS, gzip -6: ${files.length} files\n${rows.join("\n")}`);
console.log(`Total ${total} B (${kb(total)}), ceiling ${ceiling} B (${kb(ceiling)})`);
if (total > ceiling) {
  fail(
    `Discover's initial JS is ${total - ceiling} B over its ceiling. Move code that only runs after an ` +
      `interaction behind a lazy import (components/lazySheet.tsx), or, if the growth is worth it, ` +
      `raise the ceiling in perf-budget.json and record why in TECHNICAL_ARCHITECTURE §8.`,
  );
}
if (ceiling - total > 5000) {
  console.log(`Note: ${kb(ceiling - total)} under the ceiling. Lower it in perf-budget.json to keep the ratchet tight.`);
}
