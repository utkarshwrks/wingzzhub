import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AuditDetails } from "@/features/admin/audit/audit-screen";
import type { Schemas } from "@/features/admin/queries";
import { safeFilePath, safeHttpsUrl } from "@/features/admin/reviews/filters";
import { SubmissionCard } from "@/features/admin/reviews/review-screen";
import { removedMessage } from "@/features/admin/team/team-screen";

const item = (extra: Partial<Schemas["QueueItem"]> = {}): Schemas["QueueItem"] => ({
  id: "0b6f4c1e-0000-4000-8000-000000000010",
  kind: "linkedin",
  status: "pending",
  student_id: "0b6f4c1e-0000-4000-8000-000000000002",
  student_name: 'Asha <img src=x onerror="alert(1)">',
  student_email: "asha@example.com",
  course_id: null,
  course_title: "Campus Placement",
  url: "https://www.linkedin.com/in/asha-verma",
  file_name: null,
  content_type: null,
  size_bytes: null,
  feedback: null,
  reviewer_id: null,
  reviewer_name: null,
  reviewed_at: null,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  ...extra,
});

describe("review queue item", () => {
  it("links an https LinkedIn address safely, in a new tab", () => {
    render(<SubmissionCard item={item()} />);
    const link = screen.getByRole("link", { name: /linkedin\.com\/in\/asha-verma/ });
    expect(link).toHaveAttribute("href", "https://www.linkedin.com/in/asha-verma");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Campus Placement")).toBeInTheDocument();
    expect(screen.getByText("Waiting")).toBeInTheDocument();
  });

  it.each([
    "http://www.linkedin.com/in/asha-verma",
    "javascript:alert(document.cookie)",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example/in/asha",
    "linkedin.com/in/asha",
  ])("shows %s as text, never as a link", (url) => {
    render(<SubmissionCard item={item({ url })} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText(url)).toBeInTheDocument();
    expect(screen.getByText(/shown as text/)).toBeInTheDocument();
  });

  it("renders the student's text as text, not as markup", () => {
    const { container } = render(<SubmissionCard item={item()} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText('Asha <img src=x onerror="alert(1)">')).toBeInTheDocument();
  });

  it("accepts only https addresses and only our own file paths", () => {
    expect(safeHttpsUrl("https://www.linkedin.com/in/a")).toBe("https://www.linkedin.com/in/a");
    expect(safeHttpsUrl(" JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeHttpsUrl("https://")).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
    expect(safeFilePath("/api/v1/staff/submission-files?token=abc.DEF_123-x")).not.toBeNull();
    expect(safeFilePath("https://evil.example/api/v1/x?token=abc")).toBeNull();
    expect(safeFilePath("//evil.example/api/v1/x?token=abc")).toBeNull();
    expect(safeFilePath("javascript:alert(1)")).toBeNull();
  });
});

describe("audit details", () => {
  const entry = (details: Record<string, unknown>): Schemas["AuditEntry"] => ({
    id: "0b6f4c1e-0000-4000-8000-000000000020",
    at: "2026-12-20T10:00:00Z",
    actor_id: null,
    actor_name: null,
    actor_role: null,
    action: "student.updated",
    entity_type: "profile",
    entity_id: null,
    request_id: "req-1",
    ip: null,
    details,
  });

  it("renders the details as JSON text, so markup inside them does nothing", () => {
    const { container } = render(
      <AuditDetails
        entry={entry({
          fields: ["full_name"],
          note: '<img src=x onerror="alert(1)"><script>alert(2)</script>',
        })}
      />,
    );
    const pre = container.querySelector("pre")!;
    expect(pre.textContent).toContain('"fields": [');
    expect(pre.textContent).toContain("<script>alert(2)</script>");
    expect(pre.children).toHaveLength(0);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(within(container).getByText("Show details")).toBeInTheDocument();
  });

  it("says so when there are no details", () => {
    render(<AuditDetails entry={entry({})} />);
    expect(screen.getByText("None")).toBeInTheDocument();
  });
});

describe("team", () => {
  it("says what a removed person is now", () => {
    expect(removedMessage("Ravi", "student")).toMatch(/now a student/);
    expect(removedMessage("Ravi", "user")).toMatch(/free account/);
  });
});
