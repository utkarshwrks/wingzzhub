import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { decideRoute, isPublicPath, LANDING_PATH, PUBLIC_PATHS } from "@/lib/routing";
import { safeNextPath } from "@/lib/security";

/*
 * The gate in front of every page (`src/proxy.ts` runs `decideRoute`).
 *
 * Signed-out visitors used to be sent from "/" to the sign-in page. They are
 * now shown the public landing page there. Nothing else may have opened:
 * every app route still needs a session.
 */

const out = (pathname: string) => decideRoute({ pathname, signedIn: false });
const signedIn = (pathname: string) => decideRoute({ pathname, signedIn: true });

const APP_ROUTES = [
  "/courses",
  "/courses/spoken-english",
  "/courses/spoken-english/lessons/abc",
  "/quizzes",
  "/quizzes/123",
  "/quizzes/123/result",
  "/leaderboard",
  "/library",
  "/fees",
  "/counselling",
  "/companies",
  "/companies/tcs",
  "/question-bank",
  "/ai-practice",
  "/ai-practice/interview",
  "/resume-review",
  "/linkedin-review",
  "/change-password",
  "/admin",
  "/admin/students",
  "/admin/students/new",
  "/admin/fees",
  "/admin/settings",
  "/admin/audit",
  "/admin/question-bank/import",
  "/design/home",
  "/anything-else",
];

describe("a signed-out visitor", () => {
  it("sees the landing page at the front door, with the address unchanged", () => {
    expect(out("/")).toEqual({ kind: "rewrite", path: LANDING_PATH });
  });

  it.each(APP_ROUTES)("is sent to sign in from %s, and brought back after", (pathname) => {
    expect(out(pathname)).toEqual({ kind: "redirect", path: "/login", next: pathname });
  });

  it.each(["/login", "/signup", "/forgot-password", "/auth/callback", "/auth/confirm"])(
    "may open %s",
    (pathname) => {
      expect(out(pathname)).toEqual({ kind: "continue" });
    },
  );

  it.each([
    // Look-alikes of the front door are app routes like any other.
    "//",
    "/.",
    "/index",
    "/?",
    "/home",
    "/Welcome",
    "/welcomex",
    "/%2F",
  ])("gets no landing page at %j", (pathname) => {
    expect(out(pathname).kind).not.toBe("rewrite");
    expect(out(pathname).kind).not.toBe("continue");
  });

  it("is never shown an app page through the landing page's own address", () => {
    for (const pathname of [LANDING_PATH, `${LANDING_PATH}/`, `${LANDING_PATH}/admin`]) {
      expect(out(pathname)).toEqual({ kind: "redirect", path: "/" });
    }
  });

  it("the design previews stay closed unless the server switches them on", () => {
    expect(out("/design/home").kind).toBe("redirect");
    expect(decideRoute({ pathname: "/design/home", signedIn: false, designPreview: true })).toEqual(
      {
        kind: "continue",
      },
    );
    // The switch opens the previews and nothing else.
    expect(decideRoute({ pathname: "/admin", signedIn: false, designPreview: true }).kind).toBe(
      "redirect",
    );
  });

  it("API calls are left to the gateway, which refuses them itself", () => {
    expect(out("/api/v1/me")).toEqual({ kind: "continue" });
  });
});

describe("a signed-in visitor", () => {
  it("goes to their home at the front door, exactly as before", () => {
    expect(signedIn("/")).toEqual({ kind: "continue" });
  });

  it.each(APP_ROUTES)("carries on to %s", (pathname) => {
    expect(signedIn(pathname)).toEqual({ kind: "continue" });
  });

  it.each(["/login", "/signup", "/forgot-password"])("is sent home from %s", (pathname) => {
    expect(signedIn(pathname)).toEqual({ kind: "redirect", path: "/" });
  });

  it("is sent home from the landing page's own address", () => {
    expect(signedIn(LANDING_PATH)).toEqual({ kind: "redirect", path: "/" });
  });
});

describe("the list of public pages", () => {
  it("has not grown: the landing page is reached by rewrite, not by being public", () => {
    expect(PUBLIC_PATHS).toEqual(["/login", "/signup", "/forgot-password", "/auth/"]);
    expect(isPublicPath("/")).toBe(false);
    expect(isPublicPath(LANDING_PATH)).toBe(false);
  });
});

describe("the page to come back to after signing in", () => {
  it("is only ever a path on this site", () => {
    // What the gate records is the path the visitor asked for on this site.
    for (const pathname of APP_ROUTES) {
      const decision = out(pathname);
      if (decision.kind !== "redirect" || !decision.next) throw new Error("expected a redirect");
      expect(safeNextPath(decision.next, "/")).toBe(pathname);
    }
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\\/evil.example",
    "javascript:alert(1)",
    "http:evil.example",
    "evil.example",
    " //evil.example",
    "",
    null,
    undefined,
  ])("a forged value %j falls back to home", (next) => {
    expect(safeNextPath(next, "/")).toBe("/");
  });

  it("a path of ours with a query is kept, still on this site", () => {
    expect(safeNextPath("/leaderboard?quiz=1", "/")).toBe("/leaderboard?quiz=1");
    expect(safeNextPath("/login/../admin", "/")).toBe("/admin");
  });
});

describe("the proxy", () => {
  const source = readFileSync(join(process.cwd(), "src/proxy.ts"), "utf8");

  it("takes its decision from these rules and keeps no list of its own", () => {
    expect(source).toMatch(/decideRoute\(\{/);
    expect(source).not.toMatch(/PUBLIC_PATHS|SIGNED_OUT_ONLY/);
  });

  it("still sets the policy header and forbids caching on every page it answers", () => {
    expect(source).toMatch(/response\.headers\.set\("Content-Security-Policy", csp\)/);
    expect(source).toMatch(/"Cache-Control", "private, no-store"/);
  });

  it("carries refreshed session cookies over to a redirect or a rewrite", () => {
    expect(source).toMatch(
      /for \(const cookie of response\.cookies\.getAll\(\)\) replaced\.cookies\.set\(cookie\)/,
    );
  });
});

describe("wakeDue", () => {
  it("nudges the API on the first page and then at most once a minute", async () => {
    const { wakeDue, WAKE_EVERY_MS } = await import("@/lib/routing");
    expect(wakeDue(1_000, 0)).toBe(true);
    expect(wakeDue(1_000 + WAKE_EVERY_MS - 1, 1_000)).toBe(false);
    expect(wakeDue(1_000 + WAKE_EVERY_MS, 1_000)).toBe(true);
    // a clock that went backwards must not silence it
    expect(wakeDue(500, 1_000)).toBe(true);
  });
});
