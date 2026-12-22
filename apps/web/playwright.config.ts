import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

/**
 * End-to-end smoke test. It runs against the production build with made-up
 * settings and needs no Supabase project or API: it checks what a signed-out
 * visitor (or attacker) can reach.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "android-phone", use: { ...devices["Pixel 7"] } }],
  webServer: {
    command: `pnpm build && pnpm start --port ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://example-project.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_placeholder_for_smoke_test",
      NEXT_PUBLIC_SITE_URL: `http://localhost:${PORT}`,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "false",
      API_URL: "http://127.0.0.1:59999",
      PROXY_SHARED_SECRET: "smoke-test-proxy-secret-0123456789abcdef",
      DESIGN_PREVIEW: "1",
    },
  },
});
