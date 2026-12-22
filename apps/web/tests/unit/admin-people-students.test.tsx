import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import type { Schemas } from "@/features/admin/queries";
import {
  apiRowErrors,
  blankRow,
  enrolmentChanges,
  newEnrolments,
  rowsFromEnrollments,
  validateRows,
} from "@/features/admin/students/enrolments";
import { TempPasswordDialog } from "@/features/admin/temp-password-dialog";

type Enrollment = Schemas["StudentEnrollment"];

const enrolment = (n: number, extra: Partial<Enrollment> = {}): Enrollment => ({
  id: `e${n}`,
  course_id: `course-${n}`,
  course_title: `Course ${n}`,
  fee_amount: "12000.00",
  paid_amount: "4000.00",
  due_amount: "8000.00",
  starts_on: "2026-06-01",
  access_until: "2027-03-31",
  next_due_on: null,
  status: "active",
  ...extra,
});

describe("enrolments editor: what is sent", () => {
  const original = [enrolment(1), enrolment(2), enrolment(3, { status: "paused" })];

  it("sends nothing when nothing changed, however the fee is typed", () => {
    const rows = rowsFromEnrollments(original);
    rows[0]!.fee = "12000";
    expect(enrolmentChanges(original, rows)).toEqual([]);
  });

  it("sends only the fields that changed, only for the courses that changed", () => {
    const rows = rowsFromEnrollments(original);
    rows[0]!.fee = "15000";
    rows[1]!.access_until = "";
    rows[1]!.next_due_on = "2027-01-15";
    rows[2]!.status = "active";
    expect(enrolmentChanges(original, rows)).toEqual([
      { course_id: "course-1", fee_amount: "15000.00" },
      { course_id: "course-2", access_until: null, next_due_on: "2027-01-15" },
      { course_id: "course-3", status: "active" },
    ]);
  });

  it("sends a removed course as cancelled, and an added course in full, in one list", () => {
    const rows = rowsFromEnrollments(original);
    rows[1]!.status = "cancelled";
    rows.push({
      ...blankRow({ id: "course-9", title: "Course 9" }),
      fee: "8000",
      status: "paused",
    });
    rows.push({ ...blankRow({ id: "course-8", title: "Course 8" }), fee: "0" });
    expect(enrolmentChanges(original, rows)).toEqual([
      { course_id: "course-2", status: "cancelled" },
      {
        course_id: "course-9",
        fee_amount: "8000.00",
        access_until: null,
        next_due_on: null,
        status: "paused",
      },
      { course_id: "course-8", fee_amount: "0.00", access_until: null, next_due_on: null },
    ]);
  });

  it("builds the body for enrolling a free account", () => {
    const rows = [
      {
        ...blankRow({ id: "course-1", title: "Course 1" }),
        fee: "9000.5",
        access_until: "2027-06-30",
      },
    ];
    expect(newEnrolments(rows)).toEqual([
      {
        course_id: "course-1",
        fee_amount: "9000.50",
        access_until: "2027-06-30",
        next_due_on: null,
      },
    ]);
  });

  it("catches a bad fee and a past access date on a new course before sending", () => {
    const rows = [
      ...rowsFromEnrollments(original),
      {
        ...blankRow({ id: "course-9", title: "Course 9" }),
        fee: "lots",
        access_until: "2026-01-01",
      },
    ];
    expect(validateRows(rows, "2026-12-23")).toEqual({
      "course-9": {
        fee: expect.stringContaining("Enter the fee") as string,
        access_until: "The access date cannot be in the past.",
      },
    });
  });

  it("puts the API's field messages beside the right course", () => {
    const sent = [{ course_id: "course-2" }, { course_id: "course-9" }];
    expect(
      apiRowErrors(
        [
          {
            field: "enrollments.1.fee_amount",
            message: "Input should be greater than or equal to 0",
          },
          { field: "full_name", message: "ignored here" },
        ],
        sent,
      ),
    ).toEqual({ "course-9": { fee: "Input should be greater than or equal to 0" } });
  });
});

describe("TempPasswordDialog", () => {
  function Harness() {
    // The way every caller holds it: in state, dropped when the dialog closes.
    const [password, setPassword] = useState<string | null>("Tmp-9fK2-xPq7");
    return (
      <TempPasswordDialog
        password={password}
        who="asha@example.com"
        onClose={() => setPassword(null)}
      />
    );
  }

  it("shows the password once, and it is gone after closing", () => {
    render(<Harness />);
    expect(screen.getByRole("dialog", { name: "Temporary password" })).toBeInTheDocument();
    expect(screen.getByTestId("temp-password")).toHaveTextContent("Tmp-9fK2-xPq7");
    expect(screen.getByText(/shown only once/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Tmp-9fK2-xPq7");
    expect(document.body.innerHTML).not.toContain("Tmp-9fK2-xPq7");
  });

  it("keeps the password out of browser storage and the address", () => {
    render(<Harness />);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain("Tmp-9fK2-xPq7");
  });

  it("renders nothing when there is no password to show", () => {
    render(<TempPasswordDialog password={null} who="asha@example.com" onClose={() => undefined} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
