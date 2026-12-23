import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ToastProvider } from "@/components/ui/toast";

/** Regression tests for the Phase 2 QA pass: admin screens. */

const { get, patch, put, post, router } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn(), replace: vi.fn() },
}));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: { GET: get, PATCH: patch, PUT: put, POST: post } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
}));

import { OVERVIEW, RECENT_STUDENTS } from "@/app/design/fixtures";
import { AddStudentForm } from "@/features/admin/add-student-form";
import { AUDIT_COLUMNS, AuditDetails } from "@/features/admin/audit/audit-screen";
import { ACTION_LABELS, actionLabel, entityName } from "@/features/admin/audit/labels";
import { kindInSentence } from "@/features/admin/content/lesson-assets";
import { describeUploadError } from "@/features/admin/content/upload-queue";
import { AdminDashboard } from "@/features/admin/dashboard";
import { FeatureAccessEditor } from "@/features/admin/feature-access-editor";
import {
  MODE_LABEL,
  parseFeeFilters,
  PAYMENT_MODES,
  RECORDABLE_MODES,
} from "@/features/admin/fees/filters";
import { PaymentForm } from "@/features/admin/fees/payment-form";
import type { Schemas } from "@/features/admin/queries";
import { QuestionForm } from "@/features/admin/quizzes/question-form";
import { ReviewScreen } from "@/features/admin/reviews/review-screen";
import { EnrolmentRows } from "@/features/admin/students/enrolment-rows";
import {
  StudentEditor,
  studentUpdateBody,
  unsavedSummary,
} from "@/features/admin/students/student-editor";
import { ApiError } from "@/lib/api/errors";
import { notRealFileMessage } from "@/lib/uploads/problems";

const source = (path: string) => readFileSync(join(process.cwd(), "src", path), "utf8");
const ok = (data: unknown, status = 200) => ({ data, response: new Response(null, { status }) });

function wrap(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

const STUDENT_ID = "0b6f4c1e-0000-4000-8000-000000000002";
const student = (extra: Partial<Schemas["StudentDetail"]> = {}): Schemas["StudentDetail"] =>
  ({
    id: STUDENT_ID,
    full_name: "Asha Verma",
    email: "asha@example.com",
    phone: "9876543210",
    status: "active",
    must_change_password: false,
    created_at: "2026-06-01T10:00:00Z",
    last_sign_in_at: null,
    total_fee: "12000.00",
    total_paid: "4000.00",
    total_due: "8000.00",
    courses: ["Course 1"],
    next_due_on: null,
    enrollments: [
      {
        id: "e1",
        course_id: "course-1",
        course_title: "Course 1",
        fee_amount: "12000.00",
        paid_amount: "4000.00",
        due_amount: "8000.00",
        starts_on: "2026-12-23",
        access_until: "2027-03-31",
        next_due_on: null,
        status: "active",
      },
    ],
    ...extra,
  }) as Schemas["StudentDetail"];

beforeEach(() => {
  for (const mock of [get, patch, put, post]) mock.mockReset();
  get.mockResolvedValue(ok([{ id: "course-1", title: "Course 1", is_published: true }]));
});

describe("student page: details and courses are saved together", () => {
  // The page's own status line (a toast is a status too).
  const status = () =>
    within(screen.getByRole("region", { name: "Save changes" })).getByRole("status");
  const saveButton = () => screen.getByRole("button", { name: "Save changes" });
  const feeInput = async () => (await screen.findByLabelText("Fee (₹)")) as HTMLInputElement;

  it("builds one request with only what was edited", () => {
    expect(studentUpdateBody(null, [])).toBeNull();
    expect(studentUpdateBody({ full_name: "A", phone: "" }, [])).toEqual({
      full_name: "A",
      phone: null,
    });
    const course = { course_id: "c", fee_amount: "1.00" };
    expect(studentUpdateBody(null, [course])).toEqual({ enrollments: [course] });
    expect(studentUpdateBody({ full_name: "A", phone: "9876543210" }, [course])).toEqual({
      full_name: "A",
      phone: "9876543210",
      enrollments: [course],
    });
  });

  it("the status line never says 'no unsaved changes' while either card is edited", () => {
    expect(unsavedSummary(false, 0)).toBe("No unsaved changes.");
    expect(unsavedSummary(true, 0)).toBe("Not saved yet: details edited.");
    expect(unsavedSummary(false, 2)).toBe("Not saved yet: 2 courses changed.");
    expect(unsavedSummary(true, 1)).toBe("Not saved yet: details edited, 1 course changed.");
    for (const [details, courses] of [
      [true, 0],
      [false, 1],
      [true, 3],
    ] as const) {
      expect(unsavedSummary(details, courses)).not.toMatch(/No unsaved changes/);
    }
  });

  it("each card shows its own state, and one Save sends both in one request", async () => {
    const onSaved = vi.fn();
    const saved = student({
      full_name: "Asha V. Rao",
      enrollments: [{ ...student().enrollments[0]!, fee_amount: "15000.00" }],
    });
    patch.mockResolvedValue(ok(saved));
    render(wrap(<StudentEditor student={student()} onSaved={onSaved} />));
    const fee = await feeInput();

    expect(status()).toHaveTextContent("No unsaved changes.");
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByText(/not saved yet/i)).toBeNull();
    // There is one Save for the page, not one per card.
    expect(screen.queryByRole("button", { name: "Save details" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Save changes" })).toHaveLength(1);

    // Edit the name only: the Details card says so, the Courses card does not.
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Asha V. Rao" } });
    await waitFor(() => expect(screen.getByText("Edited, not saved yet")).toBeInTheDocument());
    expect(screen.queryByText(/course changed, not saved yet/)).toBeNull();
    expect(status()).toHaveTextContent("Not saved yet: details edited.");
    expect(saveButton()).toBeEnabled();

    // Now a course too.
    fireEvent.change(fee, { target: { value: "15000" } });
    expect(screen.getByText("1 course changed, not saved yet")).toBeInTheDocument();
    expect(status()).toHaveTextContent("Not saved yet: details edited, 1 course changed.");

    fireEvent.click(saveButton());
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![1]).toEqual({
      params: { path: { student_id: STUDENT_ID } },
      body: {
        full_name: "Asha V. Rao",
        phone: "9876543210",
        enrollments: [{ course_id: "course-1", fee_amount: "15000.00" }],
      },
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    await waitFor(() => expect(status()).toHaveTextContent("No unsaved changes."));
    expect(screen.queryByText("Edited, not saved yet")).toBeNull();
  });

  it("a course-only change does not send the details, and the reverse", async () => {
    patch.mockResolvedValue(ok(student()));
    render(wrap(<StudentEditor student={student()} onSaved={vi.fn()} />));
    fireEvent.change(await feeInput(), { target: { value: "9000" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![1].body).toEqual({
      enrollments: [{ course_id: "course-1", fee_amount: "9000.00" }],
    });
  });

  it("a failed save keeps both cards' edits and says nothing was saved", async () => {
    patch.mockResolvedValue({
      error: { error: { code: "server_error", message: "Something broke.", details: [] } },
      response: new Response(null, { status: 503 }),
    });
    render(wrap(<StudentEditor student={student()} onSaved={vi.fn()} />));
    const fee = await feeInput();
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: "9000000000" } });
    fireEvent.change(fee, { target: { value: "9000" } });
    fireEvent.click(saveButton());
    expect(await screen.findByText("Nothing was saved")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Phone/)).toHaveValue("9000000000");
    expect(fee).toHaveValue("9000");
    expect(status()).toHaveTextContent("Not saved yet: details edited, 1 course changed.");
  });

  it("Discard puts both cards back", async () => {
    render(wrap(<StudentEditor student={student()} onSaved={vi.fn()} />));
    const fee = await feeInput();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Someone Else" } });
    fireEvent.change(fee, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(status()).toHaveTextContent("No unsaved changes."));
    expect(screen.getByLabelText("Full name")).toHaveValue("Asha Verma");
    expect(fee).toHaveValue("12000.00");
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([
    ["the details", () => screen.getByLabelText("Full name"), "New Name"],
    ["a course", () => screen.getByLabelText("Fee (₹)"), "9000"],
  ])(
    "leaving with %s edited asks first, for links and for closing the tab",
    async (_n, field, v) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(
        wrap(
          <>
            <Link href="/admin/students">All students</Link>
            <StudentEditor student={student()} onSaved={vi.fn()} />
          </>,
        ),
      );
      await feeInput();
      const link = screen.getByRole("link", { name: "All students" });

      // Nothing edited: no question, the tab closes freely.
      expect(fireEvent.click(link)).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(true);

      fireEvent.change(field(), { target: { value: v } });
      await waitFor(() => expect(status()).toHaveTextContent(/^Not saved yet/));
      expect(fireEvent.click(link)).toBe(false);
      expect(confirm).toHaveBeenCalledWith(
        "You have changes to this student that are not saved. Leave anyway?",
      );
      expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
      confirm.mockRestore();
    },
  );

  it("shows the start date like every other date", async () => {
    render(wrap(<StudentEditor student={student()} onSaved={vi.fn()} />));
    await feeInput();
    expect(screen.getByText(/started 23 Dec 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/2026-12-23/)).toBeNull();
  });
});

describe("admin dashboard at phone width", () => {
  it("nothing in a grid can push the page wider, and amounts are never cut", () => {
    const { container } = render(<AdminDashboard overview={OVERVIEW} recent={RECENT_STUDENTS} />);
    // Every grid has a base column that may shrink below its content.
    for (const grid of container.querySelectorAll('[class*="grid"]')) {
      const classes = grid.className.split(/\s+/);
      if (!classes.includes("grid")) continue;
      expect(classes.some((c) => /^grid-cols-/.test(c))).toBe(true);
    }
    // The two cards that sit side by side on wide screens may shrink.
    const pair = container.querySelector(".xl\\:grid-cols-2")!;
    for (const card of pair.children) expect(card.className).toContain("min-w-0");
    // In every row the name truncates and the amount keeps its width.
    for (const name of container.querySelectorAll("a .truncate")) {
      expect(name.closest(".min-w-0")).not.toBeNull();
    }
    const due = screen.getAllByText("due")[0]!.parentElement!;
    expect(due.className).toContain("shrink-0");
    expect(due.className).not.toContain("truncate");
    // The three fee totals stack on a phone instead of sharing one narrow row.
    const totals = screen.getByText("Collected").closest("dl")!;
    expect(totals.className).toContain("grid-cols-1");
    expect(totals.className).toContain("sm:grid-cols-3");
    for (const figure of totals.querySelectorAll("dd")) {
      expect(figure.className).toContain("shrink-0");
    }
  });

  it("no grid in the admin or student screens is left without a base column", () => {
    const files = [
      "features/home/student-home.tsx",
      "features/home/toppers.tsx",
      "features/learn/course-list.tsx",
      "features/quiz/quiz-list.tsx",
      "features/library/library-view.tsx",
      "features/admin/add-student-form.tsx",
      "features/admin/fees/payment-form.tsx",
      "features/admin/fees/fees-screen.tsx",
      "features/admin/team/team-screen.tsx",
      "features/admin/students/enrolment-rows.tsx",
      "features/admin/students/student-editor.tsx",
      "features/admin/quizzes/quiz-form.tsx",
      "features/admin/quizzes/bulk-paste.tsx",
      "features/admin/reviews/review-screen.tsx",
      "features/admin/content/lesson-editor.tsx",
      "features/admin/dashboard.tsx",
    ];
    for (const file of files) {
      for (const match of source(file).matchAll(/className="([^"]*)"/g)) {
        const classes = match[1]!.split(/\s+/);
        if (!classes.includes("grid")) continue;
        expect(
          classes.some((c) => /^grid-cols-/.test(c)),
          `${file}: "${match[1]}"`,
        ).toBe(true);
        // A bare 1fr column cannot shrink below its content.
        expect(match[1], file).not.toMatch(/grid-cols-\[1fr_/);
      }
    }
  });
});

describe("feature access", () => {
  const features = [
    { key: "quizzes", title: "Quizzes", mode: "enrolled", course_ids: [] },
  ] as unknown as Parameters<typeof FeatureAccessEditor>[0]["features"];
  const courses = [{ id: "c1", title: "Campus Placement" }];

  it("Save is always there, disabled until something changes", async () => {
    put.mockResolvedValue(
      ok({ key: "quizzes", title: "Quizzes", mode: "courses", course_ids: ["c1"] }),
    );
    render(wrap(<FeatureAccessEditor features={features} courses={courses} />));
    const save = screen.getByRole("button", { name: "Save Quizzes" });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Quizzes"), { target: { value: "courses" } });
    // Certain courses, none ticked yet: cannot be saved, and it says why.
    expect(save).toBeDisabled();
    expect(screen.getByText("Choose at least one course.")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Campus Placement"));
    expect(screen.queryByText("Choose at least one course.")).toBeNull();
    expect(screen.getByText("Changed, not saved yet.")).toBeInTheDocument();
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(put).toHaveBeenCalledTimes(1);
    expect(save).toBeDisabled();
  });

  it("the page says when changes apply", () => {
    const page = source("app/admin/features/page.tsx");
    expect(page).toContain("Changes apply as soon as you press Save.");
    expect(page).not.toContain("Changes apply at once");
  });
});

describe("add student", () => {
  it("'Choose at least one course.' goes as soon as a course is ticked", async () => {
    render(wrap(<AddStudentForm courses={[{ id: "c1", title: "Spoken English" }]} />));
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Asha Verma" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "asha@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add student" }));
    expect(await screen.findByText("Choose at least one course.")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Spoken English"));
    await waitFor(() => expect(screen.queryByText("Choose at least one course.")).toBeNull());
    expect(post).not.toHaveBeenCalled();
  });
});

describe("upgrade a free account", () => {
  it("does not render an empty list before a course is added", () => {
    const { container } = render(
      <EnrolmentRows
        rows={[]}
        onChange={vi.fn()}
        courses={[{ id: "c1", title: "Spoken English", draft: false }]}
        errors={{}}
      />,
    );
    expect(screen.getByText("No courses yet. Add one below.")).toBeInTheDocument();
    expect(container.querySelector("ul")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("audit log", () => {
  const entry = (extra: Partial<Schemas["AuditEntry"]> = {}): Schemas["AuditEntry"] => ({
    id: "0b6f4c1e-0000-4000-8000-000000000020",
    at: "2026-12-20T10:00:00Z",
    actor_id: null,
    actor_name: "Ravi",
    actor_role: "admin",
    action: "student.blocked",
    entity_type: "profile",
    entity_id: "0b6f4c1e-0000-4000-8000-000000000002",
    request_id: "req-1",
    ip: null,
    details: {},
    ...extra,
  });
  const cell = (id: string, e: Schemas["AuditEntry"]) =>
    render(<>{AUDIT_COLUMNS.find((c) => c.id === id)!.cell(e)}</>).container;

  it("known actions are written in words; an unknown code is shown as it is", () => {
    expect(actionLabel("student.blocked")).toBe("Blocked a student");
    expect(actionLabel("payment.recorded")).toBe("Recorded a payment");
    expect(actionLabel("quiz.results_exported")).toBe("Downloaded quiz results");
    expect(actionLabel("something.brand_new")).toBe("something.brand_new");
    for (const [code, label] of Object.entries(ACTION_LABELS)) {
      expect(code).toMatch(/^[a-z_]+\.[a-z_]+$/);
      expect(label).not.toMatch(/[._]/);
    }
    expect(cell("action", entry())).toHaveTextContent("Blocked a student");
    expect(cell("action", entry({ action: "something.brand_new" }))).toHaveTextContent(
      "something.brand_new",
    );
  });

  it("shows a name when the entry has one, and keeps the id and code under 'Show details'", () => {
    expect(entityName({ title: "  Tenses  " })).toBe("Tenses");
    expect(entityName({ fields: ["full_name"] })).toBeNull();
    expect(entityName({ title: 42 })).toBeNull();
    expect(entityName(null)).toBeNull();

    const named = cell(
      "entity",
      entry({ entity_type: "course", details: { title: "<b>Tenses</b>" } }),
    );
    expect(named).toHaveTextContent("Course");
    expect(named).toHaveTextContent("<b>Tenses</b>");
    expect(named.querySelector("b")).toBeNull();
    expect(named.textContent).not.toMatch(/0b6f4c1e/);

    const details = render(<AuditDetails entry={entry()} />).container;
    expect(details).toHaveTextContent("student.blocked");
    expect(details).toHaveTextContent("0b6f4c1e-0000-4000-8000-000000000002");
  });
});

describe("payment methods", () => {
  it("the filter offers exactly what the Record payment form can record", async () => {
    render(
      wrap(
        <PaymentForm
          studentId={STUDENT_ID}
          studentName="Asha Verma"
          enrollments={student().enrollments}
          onRecorded={vi.fn()}
        />,
      ),
    );
    const select = (await screen.findByLabelText("Paid by")) as HTMLSelectElement;
    const offered = Array.from(select.options, (o) => [o.value, o.textContent]);
    expect(offered).toEqual(RECORDABLE_MODES.map((mode) => [mode, MODE_LABEL[mode]]));
    expect(offered.map(([value]) => value)).toEqual(["upi", "bank_transfer", "cash", "other"]);

    // The filter and the form are built from the same list.
    const screenSource = source("features/admin/fees/fees-screen.tsx");
    expect(screenSource).toContain("{RECORDABLE_MODES.map((mode) => (");
    expect(screenSource).not.toContain("PAYMENT_MODES");
    expect(source("features/admin/fees/payment-form.tsx")).toContain("z.enum(RECORDABLE_MODES");
  });

  it("an address cannot ask for a method the filter does not offer", () => {
    const filters = (query: string) => parseFeeFilters(new URLSearchParams(query));
    expect(filters("view=payments&mode=upi").mode).toBe("upi");
    expect(filters("view=payments&mode=card").mode).toBeNull();
    // Old payments by card still have a label where they are listed.
    expect(PAYMENT_MODES).toContain("card");
    expect(MODE_LABEL.card).toBe("Card");
  });
});

describe("upload refusals", () => {
  it("a file that is not what it claims is called that, per kind", () => {
    const refusal = (kind: Parameters<typeof describeUploadError>[1]) =>
      describeUploadError(new ApiError(422, { code: "file_type_mismatch", message: "x" }), kind);
    expect(refusal("pdf")).toEqual({
      code: "file_type_mismatch",
      message: "This file is not a real PDF. Choose a PDF file.",
      canRetry: false,
    });
    expect(refusal("video").message).toBe(
      "This file is not a real video. Choose an MP4 or WebM file.",
    );
    expect(refusal("audio").message).toMatch(/^This file is not a real audio file\. Choose an? /);
    expect(refusal("file").message).toMatch(/^This file is not what its name says it is\./);
    expect(notRealFileMessage("resume")).toBe(
      "This file is not a real PDF or DOCX. Choose a PDF or DOCX file.",
    );
  });
});

describe("small wording", () => {
  it("a PDF is a PDF in dialog titles", () => {
    expect(kindInSentence("pdf")).toBe("PDF");
    expect(kindInSentence("video")).toBe("video");
    expect(kindInSentence("link")).toBe("link");
    const assets = source("features/admin/content/lesson-assets.tsx");
    expect(assets).toContain("title={`Edit ${kindInSentence(editing.kind)}`}");
  });
});

describe("typed text is not thrown away silently", () => {
  it("the question form says when it holds unsaved text, and the dialog asks before closing", async () => {
    const onDirtyChange = vi.fn();
    render(
      wrap(
        <Dialog open>
          <DialogContent title="New question">
            <QuestionForm hasAttempts={false} onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
          </DialogContent>
        </Dialog>,
      ),
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "What is a verb?" } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    const tab = source("features/admin/quizzes/questions-tab.tsx");
    expect(tab).toContain("onOpenChange={(open) => (open ? undefined : closeForm())}");
    expect(tab).toContain("if (typed.current && !window.confirm(DISCARD_QUESTION)) return;");
    expect(tab).toContain("onDirtyChange={noteTyped}");
  });

  it("leaving a review with feedback that was typed and not sent asks first", async () => {
    const item: Schemas["QueueItem"] = {
      id: "0b6f4c1e-0000-4000-8000-000000000010",
      kind: "linkedin",
      status: "in_review",
      student_id: STUDENT_ID,
      student_name: "Asha Verma",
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
    };
    get.mockResolvedValue(ok(item));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(wrap(<ReviewScreen id={item.id} canDelete={false} />));
    const box = await screen.findByLabelText("Feedback for the student");
    const back = within(screen.getByRole("banner")).getByRole("link");
    expect(back).toHaveAttribute("href", "/admin/reviews");

    expect(fireEvent.click(back)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "Add a headline." } });
    expect(fireEvent.click(back)).toBe(false);
    expect(confirm).toHaveBeenCalledWith("The feedback you wrote has not been sent. Leave anyway?");
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    confirm.mockRestore();
  });
});
