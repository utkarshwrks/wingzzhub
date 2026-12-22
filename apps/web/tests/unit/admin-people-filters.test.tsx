import { describe, expect, it } from "vitest";

import {
  auditQuery,
  parseAuditFilters,
  serializeAuditFilters,
} from "@/features/admin/audit/filters";
import {
  feesExportHref,
  parseFeeFilters,
  paymentsExportHref,
  serializeFeeFilters,
} from "@/features/admin/fees/filters";
import { formatInr, isPositiveAmount, sameAmount } from "@/features/admin/format";
import {
  parseQueueFilters,
  queueQuery,
  serializeQueueFilters,
} from "@/features/admin/reviews/filters";
import {
  hasStudentFilters,
  parseStudentFilters,
  serializeStudentFilters,
  studentListQuery,
} from "@/features/admin/students/filters";

const COURSE = "0b6f4c1e-0000-4000-8000-000000000001";
const STUDENT = "0b6f4c1e-0000-4000-8000-000000000002";

describe("students list: address ⇄ filters", () => {
  it("has a plain address for the plain list", () => {
    const filters = parseStudentFilters(new URLSearchParams(""));
    expect(filters).toEqual({
      status: null,
      course: null,
      fee: null,
      signedIn: null,
      expiring: null,
      sort: "newest",
      page: 1,
    });
    expect(serializeStudentFilters(filters).toString()).toBe("");
  });

  it("round-trips every filter", () => {
    const address = `status=blocked&course=${COURSE}&fee=due&signed_in=no&expiring=14&sort=due&page=3`;
    const filters = parseStudentFilters(new URLSearchParams(address));
    expect(serializeStudentFilters(filters).toString()).toBe(address);
    expect(studentListQuery(filters, "  asha v ")).toEqual({
      q: "asha v",
      status: "blocked",
      course_id: COURSE,
      fee_state: "due",
      signed_in: false,
      expiring_within_days: 14,
      sort: "due",
      limit: 25,
      offset: 50,
    });
  });

  it("never reads the search text from the address, and never writes it there", () => {
    const filters = parseStudentFilters(new URLSearchParams("q=9876543210&status=blocked"));
    expect(filters).not.toHaveProperty("q");
    expect(studentListQuery(filters).q).toBeUndefined();
    expect(serializeStudentFilters({ ...filters, q: "asha@example.com" } as never).toString()).toBe(
      "status=blocked",
    );
    expect(hasStudentFilters(parseStudentFilters(new URLSearchParams("q=asha")))).toBe(false);
    expect(hasStudentFilters(parseStudentFilters(new URLSearchParams("")), "asha")).toBe(true);
  });

  it("ignores values typed into the address that are not allowed", () => {
    const filters = parseStudentFilters(
      new URLSearchParams(
        "status=admin&course=1%20or%201=1&fee=free&signed_in=maybe&expiring=9999&sort=evil&page=-4",
      ),
    );
    expect(serializeStudentFilters(filters).toString()).toBe("");
    expect(studentListQuery(filters)).toMatchObject({ signed_in: undefined, offset: 0 });
  });

  it("keeps 'expiring today' (0 days) apart from 'no filter'", () => {
    const filters = parseStudentFilters(new URLSearchParams("expiring=0"));
    expect(filters.expiring).toBe(0);
    expect(serializeStudentFilters(filters).toString()).toBe("expiring=0");
  });
});

describe("fees: address ⇄ filters and CSV links", () => {
  it("carries the filters on screen into the fees export link", () => {
    const filters = parseFeeFilters(
      new URLSearchParams(`q=typed-in-address&state=due&course=${COURSE}&page=2`),
    );
    // The search text comes from the screen's state, at the moment of the click.
    expect(feesExportHref(filters, "asha")).toBe(
      `/api/v1/admin/fees/export.csv?q=asha&course_id=${COURSE}&state=due`,
    );
    expect(feesExportHref(filters)).toBe(
      `/api/v1/admin/fees/export.csv?course_id=${COURSE}&state=due`,
    );
    // ...and is never read from, or written to, the address bar.
    expect(filters).not.toHaveProperty("q");
    expect(serializeFeeFilters(filters).toString()).toBe(`state=due&course=${COURSE}&page=2`);
  });

  it("carries the payment filters into the payments export link", () => {
    const filters = parseFeeFilters(
      new URLSearchParams(
        `view=payments&student=${STUDENT}&mode=upi&from=2026-12-01&to=2026-12-23&cancelled=hide`,
      ),
    );
    expect(paymentsExportHref(filters)).toBe(
      `/api/v1/admin/payments/export.csv?student_id=${STUDENT}&mode=upi&from=2026-12-01&to=2026-12-23&include_voided=false`,
    );
  });

  it("exports everything, cancelled payments included, when nothing is filtered", () => {
    const filters = parseFeeFilters(new URLSearchParams("view=payments"));
    expect(feesExportHref(filters)).toBe("/api/v1/admin/fees/export.csv");
    expect(paymentsExportHref(filters)).toBe(
      "/api/v1/admin/payments/export.csv?include_voided=true",
    );
  });

  it("drops filters that belong to another view and rejects bad dates", () => {
    const filters = parseFeeFilters(
      new URLSearchParams("view=courses&q=asha&mode=upi&from=2026-02-31&page=5"),
    );
    expect(filters.from).toBe("");
    expect(serializeFeeFilters(filters).toString()).toBe("view=courses");
  });
});

describe("review queue: address ⇄ filters", () => {
  it("round-trips and builds the API query", () => {
    const address = `kind=linkedin&status=in_review&course=${COURSE}&student=${STUDENT}&page=2`;
    const filters = parseQueueFilters(new URLSearchParams(address));
    expect(serializeQueueFilters(filters).toString()).toBe(address);
    expect(queueQuery(filters)).toEqual({
      kind: "linkedin",
      status: "in_review",
      course_id: COURSE,
      student_id: STUDENT,
      limit: 25,
      offset: 25,
    });
  });

  it("ignores unknown kinds and statuses", () => {
    const filters = parseQueueFilters(new URLSearchParams("kind=cv&status=done&student=me"));
    expect(serializeQueueFilters(filters).toString()).toBe("");
  });
});

describe("audit log: address ⇄ filters", () => {
  it("round-trips and sends whole Indian days", () => {
    const address = `actor=${STUDENT}&action=payment.&entity=payment&from=2026-12-01&to=2026-12-31`;
    const filters = parseAuditFilters(new URLSearchParams(address));
    expect(serializeAuditFilters(filters).toString()).toBe(address);
    expect(auditQuery(filters, "cursor-123")).toEqual({
      limit: 50,
      cursor: "cursor-123",
      actor_id: STUDENT,
      action: "payment.",
      entity_type: "payment",
      from: "2026-12-01T00:00:00+05:30",
      // "to" is the last day shown; the API's bound is "before", so the next midnight.
      to: "2027-01-01T00:00:00+05:30",
    });
  });

  it("never sends an action the API would refuse", () => {
    const filters = parseAuditFilters(new URLSearchParams("action=%25'%3B--&actor=someone"));
    expect(filters).toMatchObject({ action: "", actor: null });
    expect(auditQuery(filters, null)).toMatchObject({ action: undefined, cursor: undefined });
  });
});

describe("money", () => {
  it("formats the API's decimal strings as rupees without float maths", () => {
    expect(formatInr("1536000.00")).toBe("₹15,36,000");
    expect(formatInr("999.50")).toBe("₹999.50");
    expect(formatInr("0.00")).toBe("₹0");
    expect(formatInr("123456789012.34")).toBe("₹1,23,45,67,89,012.34");
    // Larger than a float can hold exactly: still shown digit for digit.
    expect(formatInr("90071992547409931.07")).toBe("₹90,07,19,92,54,74,09,931.07");
    expect(formatInr("not a number")).toBe("—");
  });

  it("compares amounts as amounts", () => {
    expect(sameAmount("12000", "12000.00")).toBe(true);
    expect(sameAmount("012000.5", "12000.50")).toBe(true);
    expect(sameAmount("12000", "12000.01")).toBe(false);
    expect(isPositiveAmount("0.00")).toBe(false);
    expect(isPositiveAmount("0.01")).toBe(true);
  });
});
