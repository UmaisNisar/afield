import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Server read-path tests: integration (as the afield_read login against the real-data fixture)
// plus unit tests of server-only modules. Run from web/: npx vitest run --config test/vitest.config.mts
// `server-only` resolves to Next's empty stub, as it does in a server bundle.
export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../src", import.meta.url)),
      "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/integration/global-setup.ts"],
    // One database and one pool per run: files share the env var and must not interleave.
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 20_000,
  },
});
