import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("a signed-out visitor sees the public landing page, which is accessible", async ({ page }) => {
  // The entrance animations fade content in; measure contrast on the settled page.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  // The address stays "/": the landing page is shown there, not redirected to.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Find your voice.");
  await expect(page.getByRole("heading", { level: 2, name: "What you can learn" })).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(results.violations).toEqual([]);

  // Its own file address is never served: it goes back to the front door.
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/$/);
});

test("the landing page leads to the login page, which works and is accessible", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");

  await page.getByRole("button", { name: "Show password" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");

  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(results.violations).toEqual([]);

  await page.getByRole("link", { name: "Create a free account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
});

test("protected pages remember where the visitor was going", async ({ page }) => {
  await page.goto("/admin/students");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fstudents$/);
});

// Nothing in the weekly sections, the corners or their staff screens works signed out.
for (const path of [
  "/notice-board",
  "/notice-board/words",
  "/notice-board/gd-topics/00000000-0000-4000-8000-000000000000",
  "/practice/00000000-0000-4000-8000-000000000000",
  "/cat",
  "/mba",
  "/mba/case-studies/00000000-0000-4000-8000-000000000000",
  "/movies",
  "/movies/00000000-0000-4000-8000-000000000000",
  "/fun-fact",
  "/admin/notice-board",
  "/admin/practice",
  "/admin/gd-topics",
  "/admin/words",
  "/admin/mba",
  "/admin/movies",
]) {
  test(`${path} sends a signed-out visitor to sign in`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(path)}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });
}

// Nothing in the Writing section, GD brainstorming or their staff screens works signed out.
for (const path of [
  "/writing",
  "/writing/00000000-0000-4000-8000-000000000000",
  "/gd",
  "/gd/00000000-0000-4000-8000-000000000000",
  "/admin/writing",
  "/admin/ai",
]) {
  test(`${path} sends a signed-out visitor to sign in`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(path)}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });
}

// Nothing in Internships and jobs or its staff screen works signed out.
for (const path of [
  "/opportunities",
  "/opportunities?tab=jobs",
  "/opportunities/profile",
  "/opportunities/00000000-0000-4000-8000-000000000000",
  "/admin/opportunities",
]) {
  test(`${path} sends a signed-out visitor to sign in`, async ({ page }) => {
    await page.goto(path);
    // The sign-in page is told the path to come back to, without the filters.
    const back = encodeURIComponent(path.split("?")[0] ?? path);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${back}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });
}

test("the opportunities routes refuse a caller with no session", async ({ request }) => {
  for (const path of [
    "/api/v1/opportunities",
    "/api/v1/opportunities/profile",
    "/api/v1/opportunities/00000000-0000-4000-8000-000000000000",
    "/api/v1/staff/opportunities/openings",
    "/api/v1/admin/opportunities/overview",
    "/api/v1/admin/opportunities/listings",
  ]) {
    expect((await request.get(path)).status(), path).toBe(401);
  }
  for (const path of [
    "/api/v1/opportunities/profile/readings",
    "/api/v1/opportunities/00000000-0000-4000-8000-000000000000/explanation",
    "/api/v1/staff/opportunities/openings",
    "/api/v1/admin/opportunities/sync",
  ]) {
    expect([401, 403], path).toContain((await request.post(path, { data: {} })).status());
  }
});

test("the Writing, GD and AI routes refuse a caller with no session", async ({ request }) => {
  for (const path of [
    "/api/v1/writing/prompts?kind=essay",
    "/api/v1/writing/attempts",
    "/api/v1/writing/media?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "/api/v1/gd/topics",
    "/api/v1/gd/sessions",
    "/api/v1/staff/writing/prompts",
    "/api/v1/admin/ai/health",
  ]) {
    expect((await request.get(path)).status(), path).toBe(401);
  }
  for (const path of [
    "/api/v1/gd/sessions",
    "/api/v1/writing/attempts/00000000-0000-4000-8000-000000000000/review",
    "/api/v1/admin/ai/index/run",
  ]) {
    // A write with no session is refused before it reaches the API (401), or as a
    // request that did not come from this site (403).
    expect([401, 403], path).toContain((await request.post(path, { data: {} })).status());
  }
});

test("the new API routes refuse a caller with no session", async ({ request }) => {
  for (const path of [
    "/api/v1/notice-board",
    "/api/v1/cat",
    "/api/v1/mba",
    "/api/v1/movies",
    "/api/v1/fun-fact",
    "/api/v1/staff/words",
    "/api/v1/admin/movies",
  ]) {
    expect((await request.get(path)).status(), path).toBe(401);
  }
});

test("security headers are set", async ({ request }) => {
  const response = await request.get("/login");
  const headers = response.headers();
  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(csp).not.toContain("unsafe-eval");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["strict-transport-security"]).toContain("max-age=63072000");
  expect(headers["x-powered-by"]).toBeUndefined();
  expect(headers["cache-control"]).toContain("no-store");
});

test("the API gateway refuses callers with no session, and writes that fail the CSRF check", async ({
  request,
}) => {
  const read = await request.get("/api/v1/admin/students");
  expect(read.status()).toBe(401);
  expect((await read.json()).error.code).toBe("unauthorized");

  const forged = await request.post("/api/v1/admin/students", {
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    data: {},
  });
  expect(forged.status()).toBe(403);
  expect((await forged.json()).error.code).toBe("csrf_failed");

  const traversal = await request.get("/api/v1/..%2F..%2Fdocs");
  expect([400, 404]).toContain(traversal.status());
});

test("the production build ships no source maps", async ({ page, request }) => {
  await page.goto("/login");
  const scripts = await page
    .locator("script[src]")
    .evaluateAll((nodes) =>
      nodes
        .map((n) => (n as HTMLScriptElement).src)
        .filter((src) => src.includes("/_next/static/")),
    );
  expect(scripts.length).toBeGreaterThan(0);
  for (const src of scripts.slice(0, 5)) {
    expect((await request.get(`${src}.map`)).status()).toBe(404);
    expect(await (await request.get(src)).text()).not.toContain("sourceMappingURL");
  }
});

for (const [name, path, heading] of [
  ["student home", "/design/home", "Hi Asha"],
  ["admin dashboard", "/design/admin", "Dashboard"],
  ["notice board and Fun Fact", "/design/weekly", "Notice board"],
  ["writing and GD brainstorming", "/design/writing", "Writing"],
] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`${name} renders and is accessible (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      // Nothing may scroll sideways on a phone.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
      expect(results.violations).toEqual([]);
    });
  }
}
