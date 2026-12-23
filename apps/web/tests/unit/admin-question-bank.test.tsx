import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { BankScreen, hiddenCountMessage } from "@/features/admin/question-bank/bank-screen";
import { CompanyDetailScreen } from "@/features/admin/question-bank/company-detail";
import {
  RoundForm,
  tipLines,
  updateCompanyBody,
  updateRoundBody,
  valuesOfCompany,
  valuesOfRound,
} from "@/features/admin/question-bank/company-forms";
import {
  hiddenWarning,
  refreshAfterDelete,
  staffBankKeys,
  type StaffCompany,
  type StaffQuestion,
  type StaffRound,
} from "@/features/admin/question-bank/data";
import {
  DeleteCompanyButton,
  DeleteCompanyControl,
  DeleteQuestionControl,
  DeleteRoundControl,
} from "@/features/admin/question-bank/admin-only/delete-controls";
import { ImportLink } from "@/features/admin/question-bank/admin-only/import-link";
import {
  parseQuestionFilters,
  questionQuery,
  serializeQuestionFilters,
} from "@/features/admin/question-bank/filters";
import { QuestionDetailScreen } from "@/features/admin/question-bank/question-detail";
import {
  BLANK_QUESTION,
  createQuestionBody,
  QuestionForm,
  questionSchema,
  updateQuestionBody,
  valuesOfQuestion,
} from "@/features/admin/question-bank/question-form";
import { QuestionsTab, togglePage } from "@/features/admin/question-bank/questions-tab";
import { ApiError } from "@/lib/api/errors";

interface Call {
  method: string;
  path: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  init: any;
}
type Answer = { status?: number; body?: unknown };

const h = vi.hoisted(() => ({
  calls: [] as { method: string; path: string; init: unknown }[],
  handler: (() => ({ body: {} })) as (call: {
    method: string;
    path: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    init: any;
  }) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>,
  nav: { search: "", pushes: [] as string[], listeners: new Set<() => void>() },
}));

vi.mock("@/lib/api/client", async () => {
  const { ApiError: Failure } = await import("@/lib/api/errors");
  const make = (method: string) => async (path: string, init: unknown) => {
    const call = { method, path, init };
    h.calls.push(call);
    const { status = 200, body } = await h.handler(call);
    return status < 400
      ? { data: body, response: { ok: true, status } }
      : { error: { error: body }, response: { ok: false, status } };
  };
  return {
    api: {
      GET: make("GET"),
      POST: make("POST"),
      PUT: make("PUT"),
      PATCH: make("PATCH"),
      DELETE: make("DELETE"),
    },
    unwrap: async (
      request: Promise<{
        data?: unknown;
        error?: { error?: object };
        response: { ok: boolean; status: number };
      }>,
    ) => {
      const result = await request;
      if (!result.response.ok) {
        throw new Failure(result.response.status, result.error?.error ?? null);
      }
      return result.data;
    },
  };
});

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const go = (href: string) => {
    h.nav.pushes.push(href);
    h.nav.search = href.split("?")[1] ?? "";
    h.nav.listeners.forEach((listener) => listener());
  };
  const router = { push: go, replace: go };
  const subscribe = (listener: () => void) => {
    h.nav.listeners.add(listener);
    return () => h.nav.listeners.delete(listener);
  };
  return {
    useRouter: () => router,
    usePathname: () => "/admin/question-bank",
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => h.nav.search)),
  };
});

const LABEL = "Reported by candidates and preparation sites — not official";
const COMPANY = "0b6f4c1e-0000-4000-8000-0000000000c1";
const ROUND = "0b6f4c1e-0000-4000-8000-0000000000a1";
const id = (n: number) => `0b6f4c1e-0000-4000-8000-00000000000${n}`;

const review = {
  status: "draft" as const,
  visible_to_students: false,
  hidden_reason: "Hidden: waiting for review",
  reviewed_by_name: null,
  reviewed_at: null,
  review_note: null,
  edited: false,
  edited_by_name: null,
  edited_at: null,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};

const question = (n: number, extra: Partial<StaffQuestion> = {}): StaffQuestion => ({
  ...review,
  id: id(n),
  company_id: COMPANY,
  company_slug: "tcs",
  company_name: "TCS",
  company_status: "draft",
  round_id: ROUND,
  round_name: "NQT",
  round_status: "draft",
  topic: "Percentages",
  kind: "aptitude",
  difficulty: "medium",
  year_reported: 2024,
  source_url: "https://prep.example.com/tcs",
  source_name: "Example prep site",
  prompt: `Question number ${n}: what is 20% of 50?`,
  options: ["5", "10", "15"],
  correct_index: 1,
  model_answer: "Ten.",
  working: "20/100 x 50\n= 10",
  verified: true,
  ...extra,
});

const company = (extra: Partial<StaffCompany> = {}): StaffCompany => ({
  ...review,
  id: COMPANY,
  slug: "tcs",
  name: "TCS",
  about: "About TCS.",
  hiring_process: "Test, then interviews.",
  tips: ["First tip.", "Second tip."],
  source_url: "https://www.tcs.com/careers",
  checked_on: "2026-12-23",
  rounds: { draft: 3, approved: 0, rejected: 0 },
  questions: { draft: 10, approved: 2, rejected: 0 },
  ...extra,
});

const round = (extra: Partial<StaffRound> = {}): StaffRound => ({
  ...review,
  id: ROUND,
  company_id: COMPANY,
  company_slug: "tcs",
  company_name: "TCS",
  company_status: "draft",
  position: 1,
  name: "NQT",
  description: "Aptitude.",
  format: "Online test",
  duration_minutes: 75,
  sections: [{ name: "Numerical", questions: 20, minutes: 25 }],
  source_url: "https://prep.example.com/tcs-nqt",
  checked_on: "2026-12-20",
  question_count: 4,
  ...extra,
});

const COUNTS = {
  companies: { draft: 6, approved: 0, rejected: 0 },
  rounds: { draft: 20, approved: 0, rejected: 0 },
  questions: { draft: 190, approved: 9, rejected: 0 },
  questions_hidden_by_company: 9,
};

function serve(other: (call: Call) => Answer | Promise<Answer> | undefined = () => undefined) {
  h.handler = (call) => {
    const answered = other(call);
    if (answered) return answered;
    const page = { total: 2, limit: 25, offset: 0 };
    if (call.method !== "GET") return { status: 500, body: { code: "x", message: "Not mocked." } };
    switch (call.path) {
      case "/api/v1/staff/question-bank/counts":
        return { body: COUNTS };
      case "/api/v1/staff/question-bank/questions":
        return {
          body: {
            label: LABEL,
            items: [
              question(1, { edited: true }),
              question(2, { verified: false, source_name: "Candidate post" }),
            ],
            page,
          },
        };
      case "/api/v1/staff/question-bank/questions/{question_id}":
        return { body: question(1) };
      case "/api/v1/staff/question-bank/companies":
        return { body: { items: [company()], page } };
      case "/api/v1/staff/question-bank/rounds":
        return { body: { items: [round()], page } };
      default:
        return { status: 500, body: { code: "x", message: "Not mocked." } };
    }
  };
}

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}

const posts = (suffix: string) =>
  h.calls.filter((c) => c.method === "POST" && c.path.endsWith(suffix)) as Call[];

beforeEach(() => {
  h.calls.length = 0;
  h.nav.search = "";
  h.nav.pushes.length = 0;
  h.nav.listeners.clear();
});

// The screens change the address with history.pushState/replaceState, which
// Next.js follows without a trip to the server. Here it feeds the same store
// the mocked `useSearchParams` reads.
const historySpies: { mockRestore: () => void }[] = [];
beforeEach(() => {
  const go = (_state: unknown, _unused: string, url?: string | URL | null) => {
    const href = String(url ?? "");
    h.nav.pushes.push(href);
    h.nav.search = href.split("?")[1] ?? "";
    h.nav.listeners.forEach((listener) => listener());
  };
  historySpies.push(
    vi.spyOn(window.history, "pushState").mockImplementation(go),
    vi.spyOn(window.history, "replaceState").mockImplementation(go),
  );
});
afterEach(() => {
  historySpies.splice(0).forEach((spy) => spy.mockRestore());
});

describe("staff question bank: who may open what", () => {
  const page = (path: string) => join(process.cwd(), "src/app/admin/question-bank", path);
  const staffPages = [
    "page.tsx",
    "questions/[id]/page.tsx",
    "questions/new/page.tsx",
    "companies/[id]/page.tsx",
  ];

  it.each(staffPages)("%s checks for a trainer or an admin before anything else", (path) => {
    expect(existsSync(page(path))).toBe(true);
    const text = readFileSync(page(path), "utf8");
    expect(text).toMatch(/await requireStaff\(\)/);
    const body = text.slice(text.indexOf("export default async function"));
    const first = body.slice(body.indexOf("{\n", body.indexOf(")")) + 1).trim();
    expect(first).toMatch(/^(const me = )?await requireStaff\(\);/);
  });

  it("the import page is for admins only", () => {
    const text = readFileSync(page("import/page.tsx"), "utf8");
    expect(text).toMatch(/await requireAdmin\(\);/);
    expect(text).not.toMatch(/requireStaff/);
  });

  it("delete and import controls depend on the role the server read", () => {
    for (const path of ["page.tsx", "questions/[id]/page.tsx", "companies/[id]/page.tsx"]) {
      const text = readFileSync(page(path), "utf8");
      // The server page renders the admin-only control itself, for an admin
      // only, and hands it to the screen: the screen is told no role.
      expect(text).toMatch(/me\.role === "admin"/);
      expect(text).toMatch(/admin-only\//);
      expect(text).toMatch(/[aA]dminActions=\{/);
      expect(text).not.toMatch(/isAdmin/);
    }
  });

  it("shows the import link to an admin and not to a trainer", async () => {
    serve();
    const trainer = wrap(<BankScreen tab="questions" />);
    expect(await screen.findByText("190")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add question" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Import" })).not.toBeInTheDocument();
    trainer.unmount();
    wrap(<BankScreen tab="questions" adminActions={<ImportLink />} />);
    expect(screen.getByRole("link", { name: "Import" })).toHaveAttribute(
      "href",
      "/admin/question-bank/import",
    );
  });

  it("gives the delete button on a question to an admin only", async () => {
    serve();
    const trainer = wrap(<QuestionDetailScreen id={id(1)} />);
    expect(await screen.findByRole("button", { name: /^Approve/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
    trainer.unmount();
    wrap(<QuestionDetailScreen id={id(1)} adminActions={<DeleteQuestionControl id={id(1)} />} />);
    expect(await screen.findByRole("button", { name: /Delete/ })).toBeInTheDocument();
  });
});

describe("staff question bank: counts", () => {
  it("shows the counts in each state and how many approved questions are still hidden", async () => {
    serve();
    wrap(<BankScreen tab="questions" />);
    expect(
      await screen.findByText(
        "9 approved questions are hidden because their company is not approved yet.",
      ),
    ).toBeInTheDocument();
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(within(counts).getByText("190")).toBeInTheDocument();
    expect(within(counts).getByText("20")).toBeInTheDocument();
    expect(within(counts).getByText("6")).toBeInTheDocument();
    expect(hiddenCountMessage(0)).toBeNull();
    expect(hiddenCountMessage(1)).toBe(
      "1 approved question is hidden because its company is not approved yet.",
    );
  });
});

describe("staff question bank: the review queue", () => {
  it("opens on drafts and keeps the filters in the address", async () => {
    expect(parseQuestionFilters(new URLSearchParams("")).status).toBe("draft");
    expect(questionQuery(parseQuestionFilters(new URLSearchParams(""))).status).toBe("draft");
    const query = `status=all&company=${COMPANY}&kind=hr&difficulty=easy&verified=no&q=train&size=100&page=3`;
    const filters = parseQuestionFilters(new URLSearchParams(query));
    expect(serializeQuestionFilters(filters).toString()).toBe(query);
    expect(questionQuery(filters)).toEqual({
      status: undefined,
      company_id: COMPANY,
      general_only: undefined,
      kind: "hr",
      difficulty: "easy",
      verified: false,
      q: "train",
      limit: 100,
      offset: 200,
    });
    expect(
      questionQuery(parseQuestionFilters(new URLSearchParams("company=general"))),
    ).toMatchObject({
      company_id: undefined,
      general_only: true,
    });
    expect(parseQuestionFilters(new URLSearchParams("status=live&company=1&size=7"))).toMatchObject(
      {
        status: "draft",
        company: null,
        size: 25,
      },
    );

    serve();
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    const list = h.calls.find((c) => c.path.endsWith("/questions")) as Call;
    expect(list.init.params.query).toMatchObject({ status: "draft", limit: 25, offset: 0 });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "approved" } });
    expect(h.nav.pushes.at(-1)).toBe("/admin/question-bank?status=approved");
  });

  it("shows what a reviewer needs on each row, and the label", async () => {
    serve();
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    expect(screen.getByText(LABEL)).toBeInTheDocument();
    expect(screen.getAllByText("Example prep site").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Candidate post").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Checked by calculation").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Not checked").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Hidden: waiting for review").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Edited").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /Question number 1/ })[0]).toHaveAttribute(
      "href",
      `/admin/question-bank/questions/${id(1)}`,
    );
  });

  it("selects a page with one box, by keyboard or pointer", () => {
    const none = new Set<string>();
    const page = togglePage(none, ["a", "b"], true);
    expect([...page]).toEqual(["a", "b"]);
    expect([...togglePage(page, ["a"], false)]).toEqual(["b"]);
    expect([...togglePage(page, ["c"], true)]).toEqual(["a", "b", "c"]);
    expect(none.size).toBe(0);
  });

  it("approves the selection in one call and warns when the company keeps it hidden", async () => {
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? { body: { status: "approved", updated: 2, hidden_by_company: 2 } }
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    const approve = screen.getByRole("button", { name: /^Approve/ });
    expect(approve).toBeDisabled();

    const all = screen.getByRole("checkbox", { name: "Select all 2 on this page" });
    all.focus();
    fireEvent.click(all);
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();
    for (const box of screen.getAllByRole("checkbox", { name: /^Select question/ })) {
      expect(box).toBeChecked();
    }
    expect(approve).toBeEnabled();
    fireEvent.click(approve);

    const warning = await screen.findByText(
      /Approved, but 2 are still hidden: their company is not approved yet\./,
    );
    expect(within(warning).getByRole("link", { name: "Go to Companies" })).toHaveAttribute(
      "href",
      "/admin/question-bank?tab=companies",
    );
    const sent = posts("/questions/review");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.init.body).toEqual({ ids: [id(1), id(2)], status: "approved", note: null });
    // The selection is dropped, so the same rows cannot be sent twice by mistake.
    await waitFor(() => expect(screen.queryByText(/2 selected/)).not.toBeInTheDocument());
    expect(await screen.findByText("2 questions approved.")).toBeInTheDocument();
  });

  it("says nothing extra when students can see everything that was approved", () => {
    expect(hiddenWarning({ status: "approved", updated: 3, hidden_by_company: 0 })).toBeNull();
    expect(hiddenWarning({ status: "rejected", updated: 3, hidden_by_company: 3 })).toBeNull();
    expect(hiddenWarning({ status: "approved", updated: 3, hidden_by_company: 1 })).toBe(
      "Approved, but 1 is still hidden: its company is not approved yet.",
    );
  });

  it("asks for an optional note before rejecting, and sends back to draft without one", async () => {
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? { body: { status: call.init.body.status, updated: 1, hidden_by_company: 0 } }
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(
      screen.getAllByRole("checkbox", { name: /^Select question: Question number 2/ })[0]!,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Reject/ }));

    const dialog = await screen.findByRole("dialog", { name: "Reject 1 question?" });
    expect(posts("/questions/review")).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText(/Note/), {
      target: { value: "  The source does not say this.  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(posts("/questions/review")).toHaveLength(1));
    expect(posts("/questions/review")[0]!.init.body).toEqual({
      ids: [id(2)],
      status: "rejected",
      note: "The source does not say this.",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(
      screen.getAllByRole("checkbox", { name: /^Select question: Question number 1/ })[0]!,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Back to draft/ }));
    await waitFor(() => expect(posts("/questions/review")).toHaveLength(2));
    expect(posts("/questions/review")[1]!.init.body).toEqual({
      ids: [id(1)],
      status: "draft",
      note: null,
    });
  });

  it("changes nothing and says so when one of the rows is gone", async () => {
    serve((call) =>
      call.method === "POST"
        ? { status: 404, body: { code: "not_found", message: "Not found." } }
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 2 on this page" }));
    fireEvent.click(screen.getByRole("button", { name: /^Approve/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "One of the selected questions no longer exists, so nothing was changed.",
    );
  });
});

describe("staff question bank: one question", () => {
  it("shows the question as a student sees it after the reveal, beside its source", async () => {
    serve();
    wrap(<QuestionDetailScreen id={id(1)} />);
    const preview = await screen.findByRole("article");
    expect(within(preview).getByText(LABEL)).toBeInTheDocument();
    expect(within(preview).getByText("Correct answer")).toBeInTheDocument();
    expect(within(preview).getByText("Ten.")).toBeInTheDocument();
    expect(within(preview).getByText(/20\/100 x 50/).textContent).toBe("20/100 x 50\n= 10");
    expect(within(preview).getByText("Checked by calculation")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Check against the source" })).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: /Example prep site/ });
    for (const link of links) {
      expect(link).toHaveAttribute("href", "https://prep.example.com/tcs");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("warns after approving a question whose company is not approved", async () => {
    serve((call) =>
      call.method === "POST"
        ? { body: { status: "approved", updated: 1, hidden_by_company: 1 } }
        : undefined,
    );
    wrap(<QuestionDetailScreen id={id(1)} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Approve/ }));
    expect(
      await screen.findByText(/Approved, but 1 is still hidden: its company is not approved yet\./),
    ).toBeInTheDocument();
    expect(posts("/questions/review")[0]!.init.body.ids).toEqual([id(1)]);
  });
});

describe("staff question bank: the question form", () => {
  const messages = (input: object) =>
    questionSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
  const valid = {
    ...BLANK_QUESTION,
    topic: "Percentages",
    prompt: "What is 20% of 50?",
    source_url: "https://prep.example.com/tcs",
  };

  it("needs an https source, a topic and a question", () => {
    expect(messages(valid)).toEqual([]);
    for (const source_url of [
      "",
      "http://prep.example.com/tcs",
      "javascript:alert(1)",
      "prep.example.com",
    ]) {
      expect(messages({ ...valid, source_url })).toEqual([
        "Enter the full link to the source. It must start with https://",
      ]);
    }
    expect(messages({ ...valid, topic: " " })).toEqual(["Enter a topic."]);
    expect(messages({ ...valid, prompt: "  \n " })).toEqual(["Enter the question."]);
    expect(messages({ ...valid, year_reported: "1889" })).toHaveLength(1);
    expect(messages({ ...valid, year_reported: "2024" })).toEqual([]);
  });

  it("takes no options, or two to eight of them", () => {
    const options = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `Option ${i}` }));
    expect(messages({ ...valid, options: options(1) })[0]).toMatch(/at least 2 options/);
    expect(messages({ ...valid, options: options(2), correct: "1" })).toEqual([]);
    expect(messages({ ...valid, options: options(8) })).toEqual([]);
    expect(messages({ ...valid, options: options(9) })[0]).toMatch(/at most 8 options/);
    expect(messages({ ...valid, options: [{ text: "A" }, { text: " " }] })).toEqual([
      "Enter this option, or remove it.",
    ]);
    expect(messages({ ...valid, options: options(2), correct: "2" })).toHaveLength(1);
  });

  it("builds the body for a new question: an open question has no correct option", () => {
    expect(createQuestionBody({ ...valid, correct: "1" })).toMatchObject({
      company_id: null,
      round_id: null,
      options: null,
      correct_index: null,
      year_reported: null,
    });
    expect(
      createQuestionBody({
        ...valid,
        company_id: COMPANY,
        round_id: ROUND,
        year_reported: "2024",
        options: [{ text: "5" }, { text: "10" }],
        correct: "1",
      }),
    ).toMatchObject({
      company_id: COMPANY,
      round_id: ROUND,
      year_reported: 2024,
      options: ["5", "10"],
      correct_index: 1,
    });
    // A status is never sent: a new question is always a draft.
    expect(Object.keys(createQuestionBody(valid))).not.toContain("status");
  });

  it("sends only what changed when editing", () => {
    const original = question(1);
    const same = valuesOfQuestion(original);
    expect(updateQuestionBody(original, same)).toEqual({});
    expect(
      updateQuestionBody(original, { ...same, working: "New working.", verified: false }),
    ).toEqual({
      working: "New working.",
      verified: false,
    });
    expect(updateQuestionBody(original, { ...same, correct: "2" })).toEqual({ correct_index: 2 });
    expect(updateQuestionBody(original, { ...same, round_id: "", year_reported: "" })).toEqual({
      round_id: null,
      year_reported: null,
    });
    // Clearing the options clears the correct option with them.
    expect(updateQuestionBody(original, { ...same, options: [], correct: "" })).toEqual({
      options: null,
      correct_index: null,
    });
  });

  it("clears the correct option when the options are removed", async () => {
    serve();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    wrap(<QuestionForm original={question(1)} submitLabel="Save changes" onSubmit={onSubmit} />);
    expect(screen.getByRole("radio", { name: /^B/ })).toBeChecked();
    expect(screen.getByLabelText("Option B")).toHaveValue("10");

    // Removing the option before the correct one keeps the same option marked.
    fireEvent.click(screen.getByRole("button", { name: "Remove option A" }));
    await waitFor(() => expect(screen.queryByLabelText("Option C")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Option A")).toHaveValue("10");
    expect(screen.getByRole("radio", { name: /^A/ })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Remove all options" }));
    await waitFor(() => expect(screen.queryByLabelText("Option A")).not.toBeInTheDocument());
    expect(screen.getByText(/This is an open question/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ options: [], correct: "" });
  });

  it("says in the form when the same question is already in the bank", async () => {
    serve();
    const onSubmit = vi
      .fn()
      .mockRejectedValue(new ApiError(409, { code: "question_exists", message: "Exists." }));
    wrap(<QuestionForm original={question(1)} submitLabel="Add as a draft" onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Add as a draft" }));
    expect(
      await screen.findByText(/This question is already in the bank for this company\./),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Question")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("staff question bank: companies and rounds", () => {
  it("sends tips one per line and only the fields that changed", () => {
    expect(tipLines("  First   tip. \n\n Second tip.\n")).toEqual(["First tip.", "Second tip."]);
    const original = company();
    const same = valuesOfCompany(original);
    expect(updateCompanyBody(original, same)).toEqual({});
    expect(
      updateCompanyBody(original, {
        ...same,
        tips: "First tip.\nA new tip.",
        checked_on: "2026-12-24",
      }),
    ).toEqual({ tips: ["First tip.", "A new tip."], checked_on: "2026-12-24" });
  });

  it("sends the whole list of sections, and null to clear the minutes", () => {
    const original = round();
    const same = valuesOfRound(original);
    expect(updateRoundBody(original, same)).toEqual({});
    expect(
      updateRoundBody(original, {
        ...same,
        duration_minutes: "",
        sections: [...same.sections, { name: "Verbal", questions: "", minutes: "15" }],
      }),
    ).toEqual({
      duration_minutes: null,
      sections: [
        { name: "Numerical", questions: 20, minutes: 25 },
        { name: "Verbal", questions: null, minutes: 15 },
      ],
    });
  });

  it("says under the name when another round already has it", async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValue(new ApiError(409, { code: "round_name_taken", message: "Taken." }));
    wrap(<RoundForm round={round()} onSubmit={onSubmit} onCancel={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Interview" } });
    fireEvent.click(screen.getByRole("button", { name: "Save round" }));
    expect(
      await screen.findByText(/Another round of this company already has that name\./),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("staff question bank: deleting a company", () => {
  it("asks again, naming the questions, before deleting them with force", async () => {
    const onDeleted = vi.fn();
    serve((call) => {
      if (call.method !== "DELETE") return undefined;
      return call.init.params.query.force
        ? { status: 204 }
        : {
            status: 409,
            body: { code: "company_has_questions", message: "This company still has questions." },
          };
    });
    wrap(<DeleteCompanyButton company={company()} onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete company" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete TCS?" });
    expect(within(dialog).getByText(/its 3 rounds/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete company" }));

    const strong = await screen.findByRole("dialog", { name: "Delete TCS and its questions?" });
    expect(within(strong).getByText("This company still has 12 questions.")).toBeInTheDocument();
    expect(within(strong).getByText(/all 12 questions/)).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
    const deletes = () => h.calls.filter((c) => c.method === "DELETE") as Call[];
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]!.init.params).toEqual({
      path: { company_id: COMPANY },
      query: { force: false },
    });

    fireEvent.click(
      within(strong).getByRole("button", { name: "Delete company and 12 questions" }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deletes()).toHaveLength(2);
    expect(deletes()[1]!.init.params.query).toEqual({ force: true });
  });

  it("deletes a company without questions on the first confirmation", async () => {
    const onDeleted = vi.fn();
    serve((call) => (call.method === "DELETE" ? { status: 204 } : undefined));
    wrap(
      <DeleteCompanyButton
        company={company({ questions: { draft: 0, approved: 0, rejected: 0 } })}
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete company" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete company" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(h.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("closing the stronger question deletes nothing", async () => {
    const onDeleted = vi.fn();
    serve((call) =>
      call.method === "DELETE"
        ? { status: 409, body: { code: "company_has_questions", message: "Has questions." } }
        : undefined,
    );
    wrap(<DeleteCompanyButton company={company()} onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete company" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete company" }),
    );
    const strong = await screen.findByRole("dialog", { name: "Delete TCS and its questions?" });
    fireEvent.click(within(strong).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onDeleted).not.toHaveBeenCalled();
    expect(h.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });
});

describe("staff question bank: fixes after the Phase 3 review", () => {
  /** An answer the test gives when it chooses to. */
  function held(answer: Answer) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, answer: async () => (await gate, answer) };
  }
  const detailCalls = () =>
    h.calls.filter((c) => c.method === "GET" && /\{(question|company)_id\}$/.test(c.path));

  it("m1: the Round box keeps the question's round while and after the rounds load", async () => {
    const rounds = held({ body: { items: [round()], page: { total: 1, limit: 100, offset: 0 } } });
    serve((call) =>
      call.method === "GET" && call.path === "/api/v1/staff/question-bank/rounds"
        ? rounds.answer()
        : undefined,
    );
    wrap(<QuestionForm original={question(1)} submitLabel="Save changes" onSubmit={vi.fn()} />);
    const box = screen.getByLabelText<HTMLSelectElement>(/^Round/);
    const shown = () => box.selectedOptions[0]!.textContent;
    expect(box).toHaveValue(ROUND);
    expect(shown()).toBe("NQT");

    rounds.release();
    await waitFor(() => expect(within(box).getAllByRole("option")).toHaveLength(2));
    expect(box).toHaveValue(ROUND);
    expect(shown()).not.toBe("No round");
    expect(shown()).toMatch(/^NQT/);
  });

  it("m1: a question without a round still says No round", async () => {
    serve();
    wrap(
      <QuestionForm
        original={question(1, { round_id: null, round_name: null })}
        submitLabel="Save changes"
        onSubmit={vi.fn()}
      />,
    );
    const box = screen.getByLabelText<HTMLSelectElement>(/^Round/);
    await waitFor(() => expect(within(box).getAllByRole("option")).toHaveLength(2));
    expect(box).toHaveValue("");
    expect(box.selectedOptions[0]!.textContent).toBe("No round");
  });

  it("A1: Approve pressed twice is one review", async () => {
    const answer = held({ body: { status: "approved", updated: 1, hidden_by_company: 0 } });
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? answer.answer()
        : undefined,
    );
    wrap(<QuestionDetailScreen id={id(1)} />);
    const approve = await screen.findByRole("button", { name: /^Approve/ });
    fireEvent.click(approve);
    fireEvent.click(approve);
    fireEvent.click(approve);
    await waitFor(() => expect(posts("/questions/review")).toHaveLength(1));
    answer.release();
    expect(await screen.findByText("1 question approved.")).toBeInTheDocument();
    expect(posts("/questions/review")).toHaveLength(1);
  });

  it("A1: Save pressed twice on the form is one save", async () => {
    serve();
    let finish!: () => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    wrap(<QuestionForm original={question(1)} submitLabel="Save changes" onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "Ratios" } });
    const save = screen.getByRole("button", { name: "Save changes" });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    finish();
  });

  it("A1: Delete confirmed twice is one delete", async () => {
    const answer = held({ status: 204 });
    serve((call) => (call.method === "DELETE" ? answer.answer() : undefined));
    wrap(<QuestionDetailScreen id={id(1)} adminActions={<DeleteQuestionControl id={id(1)} />} />);
    fireEvent.click(await screen.findByRole("button", { name: /Delete/ }));
    const confirm = within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Delete question",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(h.calls.filter((c) => c.method === "DELETE")).toHaveLength(1));
    answer.release();
    await waitFor(() => expect(h.nav.pushes.at(-1)).toBe("/admin/question-bank"));
    expect(h.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("m8: a deleted question is never asked for again", async () => {
    serve((call) => {
      if (call.method === "DELETE") return { status: 204 };
      return undefined;
    });
    wrap(<QuestionDetailScreen id={id(1)} adminActions={<DeleteQuestionControl id={id(1)} />} />);
    fireEvent.click(await screen.findByRole("button", { name: /Delete/ }));
    expect(detailCalls()).toHaveLength(1);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete question" }),
    );
    await waitFor(() => expect(h.nav.pushes.at(-1)).toBe("/admin/question-bank"));
    expect(await screen.findByText("The question was deleted.")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The page is still mounted for a moment (the navigation is on its way):
    // even so, the record that is gone is not fetched, so no 404 is logged.
    expect(detailCalls()).toHaveLength(1);
    expect(screen.queryByText(/could not be loaded|not found/i)).not.toBeInTheDocument();
  });

  it("m8: a deleted company is never asked for again", async () => {
    const detail = {
      ...company({ questions: { draft: 0, approved: 0, rejected: 0 } }),
      round_list: [],
    };
    serve((call) => {
      if (call.method === "DELETE") return { status: 204 };
      if (call.path === "/api/v1/staff/question-bank/companies/{company_id}") {
        return { body: detail };
      }
      return undefined;
    });
    wrap(<CompanyDetailScreen id={COMPANY} adminActions={<DeleteCompanyControl id={COMPANY} />} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete company" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete company" }),
    );
    await waitFor(() => expect(h.nav.pushes.at(-1)).toBe("/admin/question-bank?tab=companies"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(detailCalls()).toHaveLength(1);
  });

  it("m8: the lists are refreshed, the deleted record's own entry is dropped", async () => {
    const client = new QueryClient();
    const detailKey = staffBankKeys.question(id(1));
    const fetched: string[] = [];
    const fn = (name: string) => () => {
      fetched.push(name);
      return Promise.resolve(name);
    };
    await client.fetchQuery({ queryKey: detailKey, queryFn: fn("detail") });
    await client.fetchQuery({ queryKey: [...staffBankKeys.all, "counts"], queryFn: fn("counts") });
    // Something is still showing the record.
    const observer = client.getQueryCache().find({ queryKey: detailKey })!;
    const { QueryObserver } = await import("@tanstack/react-query");
    const watching = new QueryObserver(client, { queryKey: detailKey, queryFn: fn("detail") });
    const stop = watching.subscribe(() => {});
    fetched.length = 0;

    refreshAfterDelete(client, detailKey);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetched).not.toContain("detail");
    expect(observer.state.isInvalidated).toBe(false);
    expect(client.getQueryState([...staffBankKeys.all, "counts"])!.isInvalidated).toBe(true);

    // The page goes away: the entry goes with it, so coming back cannot show the old record.
    stop();
    expect(client.getQueryCache().find({ queryKey: detailKey })).toBeUndefined();
    expect(fetched).not.toContain("detail");
  });

  it("m5: after a bulk approve the keyboard is on the list, not lost on a button that went away", async () => {
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? { body: { status: "approved", updated: 2, hidden_by_company: 0 } }
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 2 on this page" }));
    const approve = screen.getByRole("button", { name: /^Approve/ });
    approve.focus();
    fireEvent.click(approve);
    const list = screen.getByRole("region", { name: "Questions to review" });
    await waitFor(() => expect(list).toHaveFocus());
    expect(list).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("m5: the same after a bulk reject", async () => {
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? { body: { status: "rejected", updated: 1, hidden_by_company: 0 } }
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(
      screen.getAllByRole("checkbox", { name: /^Select question: Question number 2/ })[0]!,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Reject/ }));
    const dialog = await screen.findByRole("dialog", { name: "Reject 1 question?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Questions to review" })).toHaveFocus(),
    );
  });

  it("the reject dialog opens with the keyboard in the Note box, not on Cancel", async () => {
    serve();
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(
      screen.getAllByRole("checkbox", { name: /^Select question: Question number 1/ })[0]!,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Reject/ }));
    const dialog = await screen.findByRole("dialog", { name: "Reject 1 question?" });
    await waitFor(() => expect(within(dialog).getByLabelText(/Note/)).toHaveFocus());
  });

  it("A2: the staff list says it is loading and keeps the chosen filter while it does", async () => {
    const next = held({
      body: {
        label: LABEL,
        items: [question(3, { status: "approved" })],
        page: { total: 1, limit: 25, offset: 0 },
      },
    });
    serve((call) =>
      call.path === "/api/v1/staff/question-bank/questions" &&
      call.init.params.query.status === "approved"
        ? next.answer()
        : undefined,
    );
    wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    expect(screen.queryByText("Loading questions…")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "approved" } });
    expect(screen.getByLabelText("Status")).toHaveValue("approved");
    const status = await screen.findByText("Loading questions…");
    expect(status).toHaveAttribute("role", "status");
    expect(status.closest("[aria-busy='true']")).not.toBeNull();
    // Rows of the old list cannot be picked for a review meanwhile.
    for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled();

    next.release();
    expect((await screen.findAllByText(/Question number 3/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Loading questions…")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Status")).toHaveValue("approved");
  });

  it("m7: small links and buttons are a full touch target on a phone", async () => {
    serve((call) =>
      call.method === "POST" && call.path.endsWith("/questions/review")
        ? { body: { status: "approved", updated: 2, hidden_by_company: 2 } }
        : undefined,
    );
    const tab = wrap(<QuestionsTab />);
    await screen.findAllByText(/Question number 1/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 2 on this page" }));
    fireEvent.click(screen.getByRole("button", { name: /^Approve/ }));
    expect(await screen.findByRole("link", { name: "Go to Companies" })).toHaveClass(
      "touch-target",
    );
    tab.unmount();

    const form = wrap(
      <QuestionForm original={question(1)} submitLabel="Save changes" onSubmit={vi.fn()} />,
    );
    // An icon button is 44 px square and may not be squeezed by the text box beside it.
    const remove = screen.getByRole("button", { name: "Remove option A" });
    expect(remove).toHaveClass("size-11");
    expect(remove).toHaveClass("shrink-0");
    form.unmount();

    serve((call) =>
      call.path === "/api/v1/staff/question-bank/companies/{company_id}"
        ? { body: { ...company(), round_list: [] } }
        : undefined,
    );
    wrap(<CompanyDetailScreen id={COMPANY} />);
    expect(await screen.findByRole("link", { name: "See this company's questions" })).toHaveClass(
      "touch-target",
    );
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(
      /@utility touch-target \{[\s\S]*?pointer: coarse[\s\S]*?min-height: 2\.75rem;\s*min-width: 2\.75rem;/,
    );
  });

  it("the round delete control finds its round without being told which", async () => {
    serve();
    const { RoundContext } = await import("@/features/admin/question-bank/round-context");
    wrap(
      <RoundContext.Provider value={round()}>
        <DeleteRoundControl />
      </RoundContext.Provider>,
    );
    expect(screen.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    // Outside a round card it draws nothing.
    const alone = wrap(<DeleteRoundControl />);
    expect(within(alone.container).queryByRole("button")).not.toBeInTheDocument();
  });
});
