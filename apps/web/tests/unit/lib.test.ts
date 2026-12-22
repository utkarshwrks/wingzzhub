import { describe, expect, it } from "vitest";

import { featureNavState, studentNav } from "@/components/shell/nav";
import { ApiError, NetworkError } from "@/lib/api/errors";
import { daysUntil, firstName, formatDate, formatRupees, initials } from "@/lib/utils";

describe("ApiError", () => {
  it("separates 'not found' from 'failed to load'", () => {
    expect(new ApiError(404, null).kind).toBe("not_found");
    expect(new ApiError(500, null).kind).toBe("unavailable");
    expect(new ApiError(503, null).kind).toBe("unavailable");
    expect(new NetworkError().kind).toBe("unavailable");
  });

  it("only offers a retry where a retry can help", () => {
    expect(new ApiError(404, null).retryable).toBe(false);
    expect(new ApiError(403, null).retryable).toBe(false);
    expect(new ApiError(429, null).retryable).toBe(true);
    expect(new NetworkError().retryable).toBe(true);
  });

  it("carries the API's code and message", () => {
    const error = new ApiError(403, { code: "account_blocked", message: "On hold", details: [] });
    expect(error.code).toBe("account_blocked");
    expect(error.message).toBe("On hold");
    expect(error.kind).toBe("forbidden");
  });
});

describe("formatting", () => {
  it("formats rupees the Indian way", () => {
    expect(formatRupees("1536000.00")).toBe("₹15,36,000");
    expect(formatRupees("not a number")).toBe("₹0");
  });

  it("formats dates", () => {
    expect(formatDate("2027-03-31")).toBe("31 Mar 2027");
    expect(formatDate(null)).toBe("No end date");
  });

  it("counts days left in Indian time", () => {
    const now = new Date("2027-01-01T20:00:00Z"); // already 2 Jan in India
    expect(daysUntil("2027-01-02", now)).toBe(0);
    expect(daysUntil("2027-01-12", now)).toBe(10);
    expect(daysUntil(null, now)).toBeNull();
  });

  it("makes initials and first names", () => {
    expect(initials("Asha Verma")).toBe("AV");
    expect(initials("Asha Rani Verma")).toBe("AV");
    expect(initials("Asha")).toBe("AS");
    expect(firstName("  Asha Verma ")).toBe("Asha");
  });
});

describe("student menu", () => {
  const f = (
    key: string,
    mode: "all_users" | "enrolled" | "courses" | "coming_soon",
    allowed: boolean,
  ) => ({
    key,
    title: key,
    mode,
    allowed,
  });

  it("marks each feature open, locked or coming soon from what the API said", () => {
    expect(featureNavState(f("library", "all_users", true))).toBe("open");
    expect(featureNavState(f("quiz", "enrolled", false))).toBe("locked");
    expect(featureNavState(f("ai_practice", "coming_soon", false))).toBe("soon");
  });

  it("always has Home and ignores features it does not know", () => {
    const nav = studentNav([f("library", "all_users", true), f("mystery", "all_users", true)]);
    expect(nav.map((n) => n.label)).toEqual(["Home", "Library"]);
  });
});
