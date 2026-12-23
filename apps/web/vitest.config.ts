import path from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Next.js turns an imported picture into `{ src, width, height }`. Do the
 * same here, so components that read those fields behave as they do in the app.
 */
const staticImages = {
  name: "static-images",
  enforce: "pre" as const,
  load(id: string) {
    const file = id.split("?")[0] ?? id;
    if (!/\.(webp|png|jpe?g|avif)$/.test(file)) return null;
    const src = `/_next/static/media/${path.basename(file)}`;
    return `export default ${JSON.stringify({ src, width: 800, height: 600 })};`;
  },
};

export default defineConfig({
  plugins: [staticImages, react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "tests/unit/stubs/server-only.ts"),
      "next/font/local": path.resolve(import.meta.dirname, "tests/unit/stubs/next-font-local.ts"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/unit/setup.ts"],
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://example-project.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key_for_unit_tests",
      NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    },
  },
});
