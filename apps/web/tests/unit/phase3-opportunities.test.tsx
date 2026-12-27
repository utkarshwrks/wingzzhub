import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_NAV, studentNav, TRAINER_NAV } from "@/components/shell/nav";
import { ToastProvider } from "@/components/ui/toast";
import { actionLabel, entityLabel } from "@/features/admin/audit/labels";
import {
  bodyOf,
  closesAt,
  dayInIndia,
  openingSchema,
  syncProblem,
  valuesOf,
} from "@/features/admin/opportunities/forms";
import { OpportunitiesScreen } from "@/features/admin/opportunities/opportunities-screen";
import { SETTING_TITLES } from "@/features/admin/settings/validation";
import { FitExplanation } from "@/features/opportunities/fit-explanation";
import { ApplyLink, JobCard, SourceLine } from "@/features/opportunities/job-card";
import {
  applyHref,
  bodyFrom,
  closesIn,
  fileProblem,
  formFrom,
  listOf,
  opportunityProblem,
  placeOf,
  postedAgo,
  profileProblems,
  readingProblem,
  strengthOf,
} from "@/features/opportunities/logic";
import { ProfileEditor } from "@/features/opportunities/profile-editor";
import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  api: {
    GET: (...args: unknown[]) => mocks.get(...args),
    POST: (...args: unknown[]) => mocks.post(...args),
    PUT: (...args: unknown[]) => mocks.put(...args),
    PATCH: (...args: unknown[]) => mocks.patch(...args),
    DELETE: (...args: unknown[]) => mocks.del(...args),
  },
  unwrap: (request: Promise<unknown>) => request,
}));
vi.mock("@/lib/uploads/upload", () => ({
  uploadFile: (...args: unknown[]) => mocks.upload(...args),
}));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

const NOW = new Date("2026-12-28T10:00:00Z");
const APPLY = "https://himalayas.app/apply/acme/data-intern?ref=a%20b&utm=Wingz#Top";

const job = (over: Partial<Schemas["Opportunity"]> = {}): Schemas["Opportunity"] => ({
  id: "11111111-1111-4111-8111-111111111111",
  title: "Data Intern",
  company: "Acme Analytics",
  kind: "internship",
  seniority: ["intern"],
  countries: [],
  worldwide: true,
  is_remote: true,
  location: "",
  skills: ["python", "sql", "tableau"],
  salary_text: "USD 500 a month",
  apply_url: APPLY,
  apply_email: null,
  listing_url: "https://himalayas.app/companies/acme/jobs/data-intern",
  posted_at: "2026-12-25T09:00:00Z",
  closes_at: null,
  source: "himalayas",
  source_name: "Himalayas",
  strength: "high",
  matched_skills: ["python", "sql"],
  missing_skills: ["tableau"],
  ...over,
});

const profile = (over: Partial<Schemas["CareerProfile"]> = {}): Schemas["CareerProfile"] => ({
  version: 2,
  source: "form",
  skills: ["python", "sql"],
  education: [{ degree: "B.Com", field: "Finance", year: 2027 }],
  experience_level: "student",
  past_roles: ["Campus ambassador"],
  target_roles: ["Data analyst intern"],
  locations: ["Lucknow"],
  remote_ok: true,
  wants: "internships",
  seniority: ["intern", "entry", "junior"],
  use_for_matching: true,
  updated_at: "2026-12-27T10:00:00Z",
  ...over,
});

const state = (
  over: Partial<Schemas["CareerProfileState"]> = {},
): Schemas["CareerProfileState"] => ({
  profile: null,
  reading: null,
  ai_available: true,
  upload_available: true,
  ...over,
});

const reading = (over: Partial<Schemas["ResumeReading"]> = {}): Schemas["ResumeReading"] => ({
  id: "r-1",
  source: "text",
  status: "text_ready",
  error: null,
  draft: null,
  created_at: "2026-12-28T09:00:00Z",
  ...over,
});

const draft: Schemas["ProfileDraft"] = {
  skills: ["python", "excel"],
  education: [{ degree: "BBA", field: "", year: null }],
  experience_level: "fresher",
  past_roles: [],
  target_roles: ["Business analyst"],
  locations: ["Pune"],
  remote_ok: false,
  wants: "jobs",
  seniority: ["intern", "entry", "junior"],
};

const apiError = (code: string, status = 400, message = "The message from the API.") =>
  new ApiError(status, { code, message });

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

describe("listing logic", () => {
  it("says how long ago a listing was posted in whole days", () => {
    expect(postedAgo("2026-12-28T01:00:00Z", NOW)).toBe("Posted today");
    expect(postedAgo("2026-12-27T09:00:00Z", NOW)).toBe("Posted yesterday");
    expect(postedAgo("2026-12-25T09:00:00Z", NOW)).toBe("Posted 3 days ago");
    expect(postedAgo("2027-01-05T09:00:00Z", NOW)).toBe("Posted today");
  });

  it("mentions a closing date only when it is near", () => {
    expect(closesIn(null, NOW)).toBeNull();
    expect(closesIn("2026-12-28T18:00:00Z", NOW)).toBe("Closes tomorrow");
    expect(closesIn("2027-01-01T10:00:00Z", NOW)).toBe("Closes in 4 days");
    expect(closesIn("2027-06-01T10:00:00Z", NOW)).toBeNull();
  });

  it("shows a band only for the three the API works out, never a number", () => {
    expect(strengthOf("high")).toBe("high");
    expect(strengthOf(null)).toBeNull();
    expect(strengthOf("92%")).toBeNull();
  });

  it("describes where the work is", () => {
    expect(placeOf({ location: "", is_remote: true, worldwide: true })).toBe("Remote · Worldwide");
    expect(placeOf({ location: "Lucknow", is_remote: false, worldwide: false })).toBe("Lucknow");
    expect(placeOf({ location: "", is_remote: false, worldwide: false })).toBe(
      "Location not stated",
    );
  });

  it("uses the source's apply link exactly as given, and refuses anything that is not https", () => {
    expect(applyHref({ apply_url: APPLY, apply_email: null })).toBe(APPLY);
    for (const bad of [
      "http://x.example/a",
      "javascript:alert(1)",
      "https://a@evil.example/",
      "//x.example",
    ]) {
      expect(applyHref({ apply_url: bad, apply_email: null }), bad).toBeNull();
    }
    expect(applyHref({ apply_url: null, apply_email: "jobs@acme.example" })).toBe(
      "mailto:jobs@acme.example",
    );
    for (const bad of ["jobs@acme.example?bcc=x@y.example", "a b@c.example", "nobody"]) {
      expect(applyHref({ apply_url: null, apply_email: bad }), bad).toBeNull();
    }
  });
});

describe("JobCard", () => {
  it("shows the band, the skills, the age, the source link and an unchanged apply link", () => {
    render(<JobCard job={job()} now={NOW} />);
    expect(screen.getByText("High match")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    expect(screen.getByText("Posted 3 days ago")).toBeInTheDocument();
    expect(screen.getByText("tableau")).toBeInTheDocument();
    const apply = screen.getByRole("link", { name: /^Apply: Data Intern at Acme Analytics/ });
    expect(apply.getAttribute("href")).toBe(APPLY);
    expect(apply).toHaveAttribute("target", "_blank");
    expect(apply.getAttribute("rel")).toContain("noopener");
    const via = screen.getByRole("link", { name: /via Himalayas/ });
    expect(via).toHaveAttribute("href", "https://himalayas.app/companies/acme/jobs/data-intern");
    expect(via).toHaveAttribute("target", "_blank");
  });

  it("calls a listing that is not a match Recent", () => {
    render(
      <JobCard job={job({ strength: null, matched_skills: [], missing_skills: [] })} now={NOW} />,
    );
    expect(screen.getByText("Recent")).toBeInTheDocument();
    expect(screen.queryByText(/match$/)).not.toBeInTheDocument();
    expect(screen.queryByText("You have")).not.toBeInTheDocument();
  });

  it("always links a Himalayas listing back to Himalayas, and marks academy openings", () => {
    const { rerender } = render(<SourceLine job={job({ listing_url: null })} />);
    expect(screen.getByRole("link", { name: /via Himalayas/ })).toHaveAttribute(
      "href",
      "https://himalayas.app/",
    );
    rerender(
      <SourceLine job={job({ source: "academy", source_name: "Academy", listing_url: null })} />,
    );
    expect(screen.getByText("Posted by the academy")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("offers no apply button when there is no safe way to apply", () => {
    const { container } = render(
      <ApplyLink job={job({ apply_url: "javascript:alert(1)", apply_email: null })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("profile form logic", () => {
  it("cleans a typed list", () => {
    expect(listOf(" Python, SQL ,python\n  Power   BI ,,", true)).toEqual([
      "python",
      "sql",
      "power bi",
    ]);
    expect(listOf("Data Analyst, data analyst")).toEqual(["Data Analyst"]);
  });

  it("never ticks the box for the student when the profile is new or drafted", () => {
    expect(formFrom(null).use_for_matching).toBe(false);
    expect(formFrom(draft).use_for_matching).toBe(false);
    expect(formFrom(profile()).use_for_matching).toBe(true);
    expect(formFrom(profile({ seniority: ["entry", "senior"] })).wider).toBe(true);
  });

  it("needs a target role and sane lists, a degree with a subject, and a real year", () => {
    const form = formFrom(profile());
    expect(profileProblems(form)).toEqual({});
    expect(profileProblems({ ...form, target_roles: " , " }).target_roles).toMatch(/at least one/);
    expect(profileProblems({ ...form, target_roles: "a,b,c,d,e,f" }).target_roles).toMatch(/5/);
    expect(profileProblems({ ...form, skills: "x".repeat(41) }).skills).toMatch(/40/);
    expect(
      profileProblems({ ...form, degree: "", field: "Finance", year: "" }).degree,
    ).toBeTruthy();
    expect(profileProblems({ ...form, year: "20x7" }).year).toBeTruthy();
    expect(profileProblems({ ...form, year: "1900" }).year).toBeTruthy();
  });

  it("builds the request body", () => {
    const body = bodyFrom({ ...formFrom(profile()), skills: "Python, SQL", wider: true }, "text");
    expect(body).toMatchObject({
      source: "text",
      skills: ["python", "sql"],
      target_roles: ["Data analyst intern"],
      education: [{ degree: "B.Com", field: "Finance", year: 2027 }],
      use_for_matching: true,
    });
    expect(body.seniority).toContain("senior");
    expect(bodyFrom(formFrom(null), "form").education).toEqual([]);
  });

  it("checks a resume file before sending it", () => {
    expect(fileProblem({ type: "application/pdf", size: 1000 })).toBeNull();
    expect(fileProblem({ type: "image/png", size: 1000 })).toMatch(/PDF or a Word/);
    expect(fileProblem({ type: "application/pdf", size: 6 * 1024 * 1024 })).toMatch(/5 MB/);
    expect(fileProblem({ type: "application/pdf", size: 0 })).toMatch(/empty/);
  });

  it("explains a file that could not be read and what to do instead", () => {
    for (const code of [
      "no_text",
      "file_locked",
      "file_too_large",
      "took_too_long",
      "could_not_read",
      null,
    ]) {
      expect(readingProblem(code), String(code)).toMatch(/[Pp]aste the text/);
    }
    expect(readingProblem("no_text")).toMatch(/scan/);
  });

  it("puts API refusals in plain words", () => {
    expect(opportunityProblem(new NetworkError())).toMatch(/offline/);
    expect(opportunityProblem(apiError("ai_busy", 503))).toMatch(/Nothing was used.*later/);
    expect(opportunityProblem(apiError("ai_daily_limit", 429))).toBe("The message from the API.");
    expect(opportunityProblem(apiError("ai_not_configured", 503))).toMatch(/form/);
    expect(opportunityProblem(apiError("not_found", 404))).toMatch(/no longer available/);
    expect(opportunityProblem(new Error("boom"))).toMatch(/did not go through/);
  });
});

describe("ProfileEditor", () => {
  it("turns pasted text into a draft to check, unticked, and saves only when asked", async () => {
    mocks.post.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/readings") ? reading() : reading({ status: "done", draft })),
    );
    mocks.put.mockResolvedValue(state({ profile: profile() }));
    render(<ProfileEditor initial={state()} pollMs={0} />);

    const read = screen.getByRole("button", { name: "Read this text" });
    expect(read).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/paste the text of your resume/i), {
      target: { value: "Final year B.Com student. ".repeat(12) },
    });
    fireEvent.click(read);

    expect(await screen.findByText("Check this draft")).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(mocks.put).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Roles I am looking for/)).toHaveValue("Business analyst");
    const tick = screen.getByRole("checkbox", { name: /Use my resume to suggest opportunities/ });
    expect(tick).not.toBeChecked();

    fireEvent.click(tick);
    fireEvent.click(screen.getByRole("button", { name: "Save my profile" }));
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1));
    const sent = (mocks.put.mock.calls[0] as [string, { body: Schemas["SaveCareerProfile"] }])[1]
      .body;
    expect(sent).toMatchObject({ source: "text", use_for_matching: true, wants: "jobs" });
    expect(await screen.findByText(/Saved\./)).toBeInTheDocument();
  });

  it("uploads a file, waits for it to be read, and says so when it has no text", async () => {
    mocks.upload.mockResolvedValue({
      uploadId: "u-1",
      contentType: "application/pdf",
      sizeBytes: 9,
    });
    mocks.post.mockResolvedValue(reading({ source: "upload", status: "pending" }));
    mocks.get.mockResolvedValue(
      state({ reading: reading({ source: "upload", status: "failed", error: "no_text" }) }),
    );
    render(<ProfileEditor initial={state()} pollMs={0} />);
    const file = new File(["%PDF"], "cv.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Upload a PDF or Word file/), {
      target: { files: [file] },
    });

    expect(await screen.findByText(/has no text we can read/)).toBeInTheDocument();
    expect(mocks.upload).toHaveBeenCalledWith(file, { purpose: "resume" });
    expect((mocks.post.mock.calls[0] as [string, { body: unknown }])[1].body).toEqual({
      upload_id: "u-1",
    });
    // no draft was asked for
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("refuses the wrong kind of file in the browser, before any upload", () => {
    render(<ProfileEditor initial={state()} pollMs={0} />);
    fireEvent.change(screen.getByLabelText(/Upload a PDF or Word file/), {
      target: { files: [new File(["x"], "me.png", { type: "image/png" })] },
    });
    expect(screen.getByText("Choose a PDF or a Word (.docx) file.")).toBeInTheDocument();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("offers only the form while AI is off, and paste without upload when storage is off", () => {
    const { unmount } = render(<ProfileEditor initial={state({ ai_available: false })} />);
    expect(screen.getByText("Reading a resume is coming soon")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Upload a PDF/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Read this text" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Roles I am looking for/)).toBeInTheDocument();
    unmount();
    render(<ProfileEditor initial={state({ upload_available: false })} />);
    expect(screen.queryByLabelText(/Upload a PDF/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Paste the text of your resume")).toBeInTheDocument();
  });

  it("marks what is wrong instead of sending a form with no target role", async () => {
    render(<ProfileEditor initial={state()} />);
    fireEvent.click(screen.getByRole("button", { name: "Save my profile" }));
    expect(
      await screen.findByText("Enter at least one role you are looking for."),
    ).toBeInTheDocument();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("shows the API's words when the daily limit is reached", async () => {
    mocks.post.mockRejectedValue(
      apiError("ai_daily_limit", 429, "You have used today's 2 readings."),
    );
    render(<ProfileEditor initial={state({ reading: reading() })} pollMs={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with the resume I sent" }));
    expect(await screen.findByText("You have used today's 2 readings.")).toBeInTheDocument();
  });

  it("deletes the profile after a confirmation and empties the form", async () => {
    mocks.del.mockResolvedValue(undefined);
    render(<ProfileEditor initial={state({ profile: profile() })} />);
    expect(screen.getByLabelText("Skills", { exact: false })).toHaveValue("python, sql");
    fireEvent.click(screen.getByRole("button", { name: "Delete my career profile" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));
    await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/api/v1/opportunities/profile"));
    await waitFor(() => expect(screen.getByLabelText("Skills", { exact: false })).toHaveValue(""));
    expect(
      screen.queryByRole("button", { name: "Delete my career profile" }),
    ).not.toBeInTheDocument();
  });
});

describe("FitExplanation", () => {
  const told: Schemas["JobExplanation"] = {
    summary: "A reasonable fit.",
    why_it_fits: ["You list Python and SQL."],
    gaps: ["Tableau is asked for."],
    next_steps: ["Build one Tableau dashboard."],
  };

  it("asks only when pressed and shows what came back as plain text", async () => {
    mocks.post.mockResolvedValue({ ...told, summary: "<b>A fit</b>" });
    render(<FitExplanation jobId="j-1" initial={null} canExplain available />);
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Explain this match" }));
    expect(await screen.findByText("<b>A fit</b>")).toBeInTheDocument();
    expect(screen.getByText("Tableau is asked for.")).toBeInTheDocument();
    expect(screen.getByText(/Written by AI/)).toBeInTheDocument();
  });

  it("says try later when the AI is down, and nothing else breaks", async () => {
    mocks.post.mockRejectedValue(apiError("ai_busy", 503));
    render(<FitExplanation jobId="j-1" initial={null} canExplain available />);
    fireEvent.click(screen.getByRole("button", { name: "Explain this match" }));
    expect(await screen.findByText(/Try again later/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explain this match" })).toBeEnabled();
  });

  it("shows a stored explanation, a pointer to the profile, or coming soon", () => {
    const { rerender } = render(<FitExplanation jobId="j" initial={told} canExplain available />);
    expect(screen.getByText("A reasonable fit.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<FitExplanation jobId="k" key="k" initial={null} canExplain={false} available />);
    expect(screen.getByRole("link", { name: "Open my career profile" })).toBeInTheDocument();
    rerender(<FitExplanation jobId="l" key="l" initial={null} canExplain available={false} />);
    expect(screen.getByText(/coming soon/)).toBeInTheDocument();
  });
});

describe("opening form", () => {
  const good = {
    title: "Sales Intern",
    company: "Acme",
    kind: "internship",
    level: "intern",
    location: "Lucknow",
    is_remote: false,
    salary_text: "",
    skills: "Excel, Communication",
    description: "Help the sales team.",
    apply_url: "https://acme.example/apply",
    apply_email: "",
    closes_on: "2099-01-15",
  };
  const messages = (input: unknown) =>
    openingSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

  it("accepts a complete opening and builds the request body", () => {
    const parsed = openingSchema.parse(good);
    expect(bodyOf(parsed)).toMatchObject({
      seniority: ["intern"],
      skills: ["excel", "communication"],
      apply_url: "https://acme.example/apply",
      apply_email: null,
      closes_at: "2099-01-15T23:59:59+05:30",
    });
  });

  it("needs one way to apply, an https link, one email, and a date that has not passed", () => {
    expect(messages({ ...good, apply_url: "" })).toContain(
      "Enter a link or an email address to apply to.",
    );
    expect(messages({ ...good, apply_url: "http://acme.example" })).toContain(
      "Enter a full https:// link.",
    );
    expect(messages({ ...good, apply_email: "a@b.example, c@d.example" })).toContain(
      "Enter one email address.",
    );
    expect(messages({ ...good, closes_on: "2020-01-01" })).toContain(
      "Choose today or a later date.",
    );
    expect(messages({ ...good, closes_on: "" })).toContain("Choose the closing date.");
    expect(messages({ ...good, apply_url: "", apply_email: "jobs@acme.example" })).toEqual([]);
  });

  it("reads an opening's closing day back in India time", () => {
    expect(dayInIndia(closesAt("2027-02-01"))).toBe("2027-02-01");
    expect(valuesOf().closes_on).toBe("");
  });

  it("puts a failed sync in words", () => {
    expect(syncProblem(null)).toBeNull();
    expect(syncProblem("source_unavailable")).toMatch(/stay as they are/);
    expect(syncProblem("rate_limited")).toMatch(/slow down/);
    expect(syncProblem("key_refused")).toMatch(/HIMALAYAS_API_KEY/);
    expect(syncProblem("something_new")).toMatch(/something_new/);
  });
});

describe("OpportunitiesScreen", () => {
  const opening: Schemas["StaffOpening"] = {
    id: "o-1",
    title: "Sales Intern",
    company: "Acme",
    kind: "internship",
    location: "Lucknow",
    is_remote: false,
    salary_text: "Rs 8,000 a month",
    skills: ["excel"],
    seniority: ["intern"],
    description: "Help the sales team.",
    apply_url: "https://acme.example/apply",
    apply_email: null,
    posted_at: "2026-12-20T10:00:00Z",
    closes_at: "2027-01-20T18:29:59Z",
    is_published: true,
    is_hidden: false,
    status: "open",
    is_live: true,
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
  };
  const overview: Schemas["OpportunitiesOverview"] = {
    sources: [
      {
        key: "himalayas",
        name: "Himalayas",
        is_enabled: true,
        last_started_at: "2026-12-28T06:00:00Z",
        last_finished_at: "2026-12-28T06:00:20Z",
        last_ok_at: "2026-12-27T06:00:20Z",
        last_error: "source_unavailable",
        last_added: 12,
        last_updated: 30,
        last_closed: 2,
        last_rejected: 1,
        open: 140,
        hidden: 1,
      },
      {
        key: "adzuna",
        name: "Adzuna",
        is_enabled: false,
        last_started_at: null,
        last_finished_at: null,
        last_ok_at: null,
        last_error: null,
        last_added: 0,
        last_updated: 0,
        last_closed: 0,
        last_rejected: 0,
        open: 0,
        hidden: 0,
      },
    ],
    runs: [],
    open: 141,
    live: 139,
    max_open: 5000,
    waiting_for_index: 0,
    profiles: 4,
    profiles_in_use: 3,
    readings_waiting: 0,
    worker_configured: false,
  };
  const page = { items: [opening], page: { total: 1, limit: 25, offset: 0 } };

  it("gives trainers the academy openings only, without delete", async () => {
    mocks.get.mockResolvedValue(page);
    render(wrap(<OpportunitiesScreen isAdmin={false} />));
    expect(await screen.findByText("Sales Intern")).toBeInTheDocument();
    expect(screen.getByText("Students can see it")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sources and sync" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();
    mocks.patch.mockResolvedValue({ ...opening, status: "closed", is_live: false });
    fireEvent.click(screen.getByRole("button", { name: "Close Sales Intern" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect((mocks.patch.mock.calls[0] as [string, { body: unknown }])[1].body).toEqual({
      closed: true,
    });
  });

  it("shows admins each source, the warning when one is down, and no switch for the empty slot", async () => {
    mocks.get.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/overview") ? overview : page),
    );
    render(wrap(<OpportunitiesScreen isAdmin />));
    expect(await screen.findByRole("button", { name: "Delete Sales Intern" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sources and sync" }));
    expect(await screen.findByText("Himalayas")).toBeInTheDocument();
    expect(screen.getByText(/The source did not answer/)).toBeInTheDocument();
    expect(screen.getByText(/12 added, 30 updated, 2 closed, 1 rejected/)).toBeInTheDocument();
    expect(screen.getByText("The scheduled sync is not set up")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch off Himalayas" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Adzuna/ })).not.toBeInTheDocument();

    mocks.post.mockResolvedValue({
      results: [
        {
          source: "himalayas",
          status: "ok",
          added: 3,
          updated: 4,
          closed: 0,
          rejected: 0,
          capped: 0,
          checked: 0,
          gone: 0,
          pages: 1,
          error: null,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("Synced: 3 added, 4 updated.")).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/opportunities/sync");
  });
});

describe("wiring", () => {
  it("shows the section to students only when the API lists it, and to both staff roles", () => {
    const feature = {
      key: "opportunities",
      title: "Internships and jobs",
      mode: "enrolled",
      allowed: true,
    };
    const nav = studentNav([feature] as never);
    expect(nav.map((item) => item.href)).toContain("/opportunities");
    expect(studentNav([]).map((item) => item.href)).not.toContain("/opportunities");
    expect(ADMIN_NAV.map((item) => item.href)).toContain("/admin/opportunities");
    expect(TRAINER_NAV.map((item) => item.href)).toContain("/admin/opportunities");
  });

  it("names the new settings, actions and things in plain words", () => {
    for (const key of [
      "jobs_sync_page_budget",
      "jobs_reconfirm_per_run",
      "jobs_max_open",
      "ai_cap_career_profile_student",
      "ai_cap_career_profile_academy",
      "ai_cap_job_explain_student",
      "ai_cap_job_explain_academy",
      "jobs_match_low",
      "jobs_match_medium",
      "jobs_match_high",
    ]) {
      expect(SETTING_TITLES[key], key).toBeTruthy();
      expect(SETTING_TITLES[key], key).not.toMatch(/_/);
    }
    expect(actionLabel("job_listing.hidden")).toBe("Hid a job listing from students");
    expect(actionLabel("job_sync.run_requested")).toBe("Ran a job sync by hand");
    expect(entityLabel("job_opening")).toBe("Academy opening");
  });
});
