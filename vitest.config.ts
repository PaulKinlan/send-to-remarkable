import { mkdirSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// Workers Static Assets requires the directory to exist even before `vite build`.
mkdirSync("dist", { recursive: true });
const TEST_SESSION_SECRET = "test-session-secret-that-is-at-least-32-chars";
// Satisfies wrangler.jsonc's `secrets.required` check in the test runtime.
process.env.SESSION_SECRET ??= TEST_SESSION_SECRET;

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        main: "./src/worker.ts",
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // The pool's bundled workerd may predate wrangler.jsonc's date.
          compatibilityDate: "2026-07-30",
          compatibilityFlags: ["nodejs_compat"],
          bindings: {
            SESSION_SECRET: TEST_SESSION_SECRET,
            // Keep tests independent of a developer's local .dev.vars.
            APP_URL: "https://sendvia.me",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/setup.ts"],
    },
  };
});
