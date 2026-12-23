import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/app/providers";
import { ToastProvider } from "@/components/ui/toast";
import {
  bankQuery,
  NO_FILTERS,
  parseBankFilters,
  serializeBankFilters,
} from "@/features/question-bank/filters";
import type {
  QuestionBankSummary,
  QuestionFilterOptions,
  QuestionItem,
} from "@/features/question-bank/format";
import { QuestionBankScreen, uniqueQuestions } from "@/features/question-bank/question-bank-screen";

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
  nav: {
    search: "",
    pushes: [] as string[],
    listeners: new Set<() => void>(),
    /** True: the address has not caught up with a change yet (a slow navigation). */
    lag: false,
    /** Brings the address up to the last change. */
    catchUp() {
      this.search = (this.pushes.at(-1) ?? "").split("?")[1] ?? "";
      this.listeners.forEach((listener) => listener());
    },
  },
}));

vi.mock("@/lib/api/client", async () => {
  const { ApiError } = await import("@/lib/api/errors");
  const make = (method: string) => async (path: string, init: unknown) => {
    const call = { method, path, init };
    h.calls.push(call);
    const { status = 200, body } = await h.handler(call);
    return status < 400
      ? { data: body, response: { ok: true, status } }
      : { error: { error: body }, response: { ok: false, status } };
  };
  return {
    api: { GET: make("GET"), POST: make("POST"), PUT: make("PUT") },
    unwrap: async (
      request: Promise<{
        data?: unknown;
        error?: { error?: object };
        response: { ok: boolean; status: number };
      }>,
    ) => {
      const result = await request;
      if (!result.response.ok)
        throw new ApiError(result.response.status, result.error?.error ?? null);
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
    usePathname: () => "/question-bank",
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => h.nav.search)),
  };
});

const LABEL = "Reported by candidates and preparation sites — not official";
const ROUND = "0b6f4c1e-0000-4000-8000-0000000000a1";
const id = (n: number) => `0b6f4c1e-0000-4000-8000-00000000000${n}`;

const question = (n: number, extra: Partial<QuestionItem> = {}): QuestionItem => ({
  id: id(n),
  company_slug: "tcs",
  company_name: "TCS",
  round_id: ROUND,
  round_name: "Aptitude test",
  topic: "Percentages",
  kind: "aptitude",
  difficulty: "medium",
  year_reported: 2024,
  source_url: "https://www.example.com/tcs-questions",
  source_name: "Example prep site",
  prompt: `Question number ${n}: what is 20% of 50?`,
  options: ["5", "10", "15", "20"],
  has_answer: true,
  verified: true,
  known: false,
  bookmarked: false,
  revealed: false,
  ...extra,
});

const options: QuestionFilterOptions = {
  label: LABEL,
  total: 3,
  general_count: 1,
  companies: [
    {
      slug: "tcs",
      name: "TCS",
      question_count: 2,
      rounds: [{ id: ROUND, name: "Aptitude test", question_count: 2 }],
    },
  ],
  topics: [{ topic: "Percentages", question_count: 3 }],
  kinds: [{ kind: "aptitude", question_count: 3 }],
  difficulties: [
    { difficulty: "medium", question_count: 2 },
    { difficulty: "hard", question_count: 1 },
  ],
};

const summary: QuestionBankSummary = {
  label: LABEL,
  total: 3,
  general_count: 1,
  companies: [{ slug: "tcs", name: "TCS", question_count: 2 }],
  revealed: 0,
  known: 0,
  bookmarked: 0,
};

const ANSWER = {
  question_id: id(1),
  label: LABEL,
  correct_index: 1,
  model_answer: "Ten, because a fifth of fifty is ten.",
  working: "20/100 x 50\n= 10",
  verified: true,
};

/** Answers the API calls the screen makes. `pages` is what the question list returns, by `after`. */
function serve(
  pages: Record<string, { items: QuestionItem[]; next_after: string | null }>,
  other: (call: Call) => Answer | Promise<Answer> | undefined = () => undefined,
) {
  h.handler = (call) => {
    const answered = other(call);
    if (answered) return answered;
    if (call.path === "/api/v1/question-bank/summary") return { body: summary };
    if (call.path === "/api/v1/question-bank/questions") {
      const page = pages[call.init.params.query.after ?? "first"] ?? {
        items: [],
        next_after: null,
      };
      return { body: { label: LABEL, ...page } };
    }
    if (call.path.endsWith("/reveal")) return { body: ANSWER };
    return { status: 500, body: { code: "unexpected", message: "Not mocked." } };
  };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  return render(<QuestionBankScreen options={options} initialSummary={summary} />, { wrapper });
}

const cards = () => screen.findAllByRole("article");
const listCalls = () =>
  h.calls.filter((c) => c.path === "/api/v1/question-bank/questions") as Call[];

beforeEach(() => {
  h.calls.length = 0;
  h.nav.search = "";
  h.nav.pushes.length = 0;
  h.nav.listeners.clear();
  h.nav.lag = false;
});

// The screens change the address with history.pushState/replaceState, which
// Next.js follows without a trip to the server. Here it feeds the same store
// the mocked `useSearchParams` reads.
const historySpies: { mockRestore: () => void }[] = [];
beforeEach(() => {
  const go = (_state: unknown, _unused: string, url?: string | URL | null) => {
    const href = String(url ?? "");
    h.nav.pushes.push(href);
    if (h.nav.lag) return;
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

describe("question bank: the label", () => {
  it("shows the API's wording, unchanged, on the list and on every card", async () => {
    serve({ first: { items: [question(1), question(2)], next_after: null } });
    const { container } = renderScreen();
    expect(await cards()).toHaveLength(2);
    const labels = [...container.querySelectorAll("[data-question-label]")];
    expect(labels).toHaveLength(3);
    for (const label of labels) expect(label.textContent).toBe(LABEL);
    for (const card of await cards()) expect(within(card).getByText(LABEL)).toBeInTheDocument();
  });

  it("is on the page even when there are no questions", async () => {
    serve({});
    renderScreen();
    expect(
      await screen.findByText("Questions appear here after a trainer has approved them."),
    ).toBeInTheDocument();
    expect(screen.getByText(LABEL)).toBeInTheDocument();
  });

  it("is the only place the word appears: none of these screens writes it", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const mine = [
      "src/features/question-bank",
      "src/features/admin/question-bank",
      "src/app/(student)/companies",
      "src/app/(student)/question-bank",
      "src/app/admin/question-bank",
    ].flatMap((dir) => files(join(process.cwd(), dir)));
    expect(mine.length).toBeGreaterThan(20);
    const text = (path: string) => readFileSync(path, "utf8");
    expect(mine.filter((path) => /official/i.test(text(path)))).toEqual([]);
    expect(
      mine.filter((path) =>
        /dangerouslySetInnerHTML|innerHTML|localStorage|sessionStorage/.test(text(path)),
      ),
    ).toEqual([]);
    // Student pages never pull in the staff screens.
    const student = mine.filter((path) => !path.includes("/admin/"));
    expect(student.filter((path) => /features\/admin|\.\.\/admin/.test(text(path)))).toEqual([]);
  });
});

describe("question bank: answers", () => {
  it("has no answer on the page until the student asks, then shows it with the working", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    const [card] = await cards();
    expect(within(card!).queryByText(/Ten, because/)).not.toBeInTheDocument();
    expect(within(card!).queryByText("Checked by calculation")).not.toBeInTheDocument();
    expect(within(card!).queryByText("Correct answer")).not.toBeInTheDocument();
    expect(h.calls.some((c) => c.path.endsWith("/reveal"))).toBe(false);

    fireEvent.click(within(card!).getByRole("radio", { name: /^A\./ }));
    fireEvent.click(within(card!).getByRole("button", { name: /^Show answer/ }));

    expect(await within(card!).findByText(/Ten, because/)).toBeInTheDocument();
    const working = within(card!).getByText(/20\/100 x 50/);
    expect(working.textContent).toBe("20/100 x 50\n= 10");
    expect(working.className).toContain("whitespace-pre-wrap");
    expect(within(card!).getByText("Checked by calculation")).toBeInTheDocument();
    expect(within(card!).getByText("Correct answer")).toBeInTheDocument();
    expect(within(card!).getByText("Your pick")).toBeInTheDocument();
    expect(within(card!).getByText("Not this time. The right answer is B.")).toBeInTheDocument();
    expect(within(card!).queryByRole("button", { name: /^Show answer/ })).not.toBeInTheDocument();

    const reveal = h.calls.filter((c) => c.path.endsWith("/reveal")) as Call[];
    expect(reveal).toHaveLength(1);
    expect(reveal[0]!.method).toBe("POST");
    expect(reveal[0]!.init.params.path.question_id).toBe(id(1));
    // The pick is the student's own business: it was sent nowhere.
    expect(h.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("takes the card away when the question is no longer available", async () => {
    serve({ first: { items: [question(1), question(2)], next_after: null } }, (call) =>
      call.path.endsWith("/reveal")
        ? { status: 404, body: { code: "not_found", message: "Not found." } }
        : undefined,
    );
    renderScreen();
    const [first] = await cards();
    fireEvent.click(within(first!).getByRole("button", { name: /^Show answer/ }));
    expect(await screen.findByText(/no longer available/)).toBeInTheDocument();
    expect(await cards()).toHaveLength(1);
    expect(screen.queryByText(/Question number 1/)).not.toBeInTheDocument();
  });
});

describe("question bank: text is only ever text", () => {
  it("shows markup in a prompt, an option and an answer as characters", async () => {
    const prompt = '<script>alert("x")</script>\n<img src=x onerror=alert(1)>\n  if (a > b) then';
    serve(
      {
        first: {
          items: [question(1, { prompt, options: ["<b>bold</b>", "plain"] })],
          next_after: null,
        },
      },
      (call) =>
        call.path.endsWith("/reveal")
          ? { body: { ...ANSWER, model_answer: "<iframe src=//evil.example></iframe>" } }
          : undefined,
    );
    const { container } = renderScreen();
    const [card] = await cards();
    fireEvent.click(within(card!).getByRole("button", { name: /^Show answer/ }));
    await within(card!).findByText("<iframe src=//evil.example></iframe>");
    expect(container.querySelector("script, img, b, iframe")).toBeNull();
    const shown = within(card!).getByText(/alert\("x"\)/, { selector: "p" });
    expect(shown.textContent).toBe(prompt);
    expect(shown.className).toContain("whitespace-pre-wrap");
    expect(within(card!).getAllByText("<b>bold</b>").length).toBeGreaterThan(0);
  });

  it.each([
    "http://www.example.com/tcs",
    "javascript:alert(document.cookie)",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example/x",
    "www.example.com/tcs",
  ])("shows the source %s as text, never as a link", async (source_url) => {
    serve({ first: { items: [question(1, { source_url })], next_after: null } });
    renderScreen();
    const [card] = await cards();
    expect(within(card!).queryByRole("link")).not.toBeInTheDocument();
    expect(within(card!).getByText("Example prep site")).toBeInTheDocument();
  });

  it("links an https source in a new tab without handing over a reference", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    const [card] = await cards();
    const link = within(card!).getByRole("link", { name: /Example prep site/ });
    expect(link).toHaveAttribute("href", "https://www.example.com/tcs-questions");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});

describe("question bank: filters and the address", () => {
  it("reads only values it understands", () => {
    const read = (query: string) => parseBankFilters(new URLSearchParams(query));
    expect(read("")).toEqual(NO_FILTERS);
    expect(
      read(
        `company=tcs&round=${ROUND}&topic=Percentages&kind=aptitude&difficulty=hard&bookmarked=1`,
      ),
    ).toEqual({
      company: "tcs",
      general: false,
      round: ROUND,
      topic: "Percentages",
      kind: "aptitude",
      difficulty: "hard",
      bookmarked: true,
    });
    expect(
      read("company=TCS%20Ltd&kind=magic&difficulty=extreme&bookmarked=yes&round=abc"),
    ).toEqual(NO_FILTERS);
    // A round means nothing without its company; "general" gives way to a company.
    expect(read(`round=${ROUND}`).round).toBeNull();
    expect(read("general=1").general).toBe(true);
    expect(read("company=tcs&general=1").general).toBe(false);
    expect(read(`topic=${"x".repeat(121)}`).topic).toBeNull();
  });

  it("writes them back the same, and leaves defaults out", () => {
    const query = `company=tcs&round=${ROUND}&topic=Time+and+work&kind=aptitude&difficulty=hard&bookmarked=1`;
    expect(serializeBankFilters(parseBankFilters(new URLSearchParams(query))).toString()).toBe(
      query,
    );
    expect(serializeBankFilters(NO_FILTERS).toString()).toBe("");
    expect(serializeBankFilters({ ...NO_FILTERS, general: true }).toString()).toBe("general=1");
  });

  it("asks the API for exactly what the address says", () => {
    const filters = parseBankFilters(
      new URLSearchParams(`company=tcs&round=${ROUND}&bookmarked=1`),
    );
    expect(bankQuery(filters, id(2))).toEqual({
      company: "tcs",
      round_id: ROUND,
      bookmarked_only: true,
      after: id(2),
      limit: 20,
      general_only: undefined,
      topic: undefined,
      kind: undefined,
      difficulty: undefined,
    });
    expect(bankQuery({ ...NO_FILTERS, general: true }, null).general_only).toBe(true);
  });

  it("opens on the filters in the address and puts every change back into it", async () => {
    h.nav.search = `company=tcs&round=${ROUND}&kind=aptitude`;
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    await cards();
    expect(screen.getByLabelText("Company")).toHaveValue("tcs");
    expect(screen.getByLabelText("Round")).toHaveValue(ROUND);
    expect(screen.getByLabelText("Type")).toHaveValue("aptitude");
    expect(listCalls()[0]!.init.params.query).toMatchObject({
      company: "tcs",
      round_id: ROUND,
      kind: "aptitude",
    });

    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "hard" } });
    expect(h.nav.pushes.at(-1)).toBe(
      `/question-bank?company=tcs&round=${ROUND}&kind=aptitude&difficulty=hard`,
    );
    await waitFor(() => expect(listCalls().at(-1)!.init.params.query.difficulty).toBe("hard"));

    // Another company: the round of the old one is dropped.
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "~general" } });
    expect(h.nav.pushes.at(-1)).toBe("/question-bank?general=1&kind=aptitude&difficulty=hard");
    expect(screen.getByLabelText("Round")).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Bookmarked only"));
    expect(h.nav.pushes.at(-1)).toContain("bookmarked=1");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(h.nav.pushes.at(-1)).toBe("/question-bank");
    await waitFor(() => expect(screen.getByLabelText("Company")).toHaveValue(""));
  });

  it("says when nothing matches, with a way back", async () => {
    h.nav.search = "kind=aptitude";
    serve({});
    renderScreen();
    expect(await screen.findByText("No questions match these filters")).toBeInTheDocument();
    const clear = screen.getAllByRole("button", { name: "Clear filters" });
    fireEvent.click(clear.at(-1)!);
    expect(h.nav.pushes.at(-1)).toBe("/question-bank");
  });
});

describe("question bank: load more", () => {
  it("keeps each question once, in order", () => {
    const pages = [
      { label: LABEL, items: [question(1), question(2)], next_after: id(2) },
      { label: LABEL, items: [question(2), question(3)], next_after: null },
    ];
    expect(uniqueQuestions(pages).map((q) => q.id)).toEqual([id(1), id(2), id(3)]);
  });

  it("adds the next page after the last one, without repeating a question, and announces it", async () => {
    serve({
      first: { items: [question(1), question(2)], next_after: id(2) },
      [id(2)]: { items: [question(2), question(3)], next_after: null },
    });
    renderScreen();
    expect(await cards()).toHaveLength(2);
    expect(screen.queryByRole("navigation", { name: "Pages" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(async () => expect(await cards()).toHaveLength(3));
    expect(screen.getAllByText(/Question number 2/, { selector: "p" })).toHaveLength(1);
    expect(listCalls().map((c) => c.init.params.query.after)).toEqual([undefined, id(2)]);

    const live = await screen.findByText("1 more question loaded. 3 shown.");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.getByText(/That is all of them/)).toBeInTheDocument();
  });
});

describe("question bank: marks", () => {
  it("shows a mark at once and puts it back when saving fails", async () => {
    let fail: (answer: Answer) => void = () => undefined;
    serve({ first: { items: [question(1)], next_after: null } }, (call) =>
      call.method === "PUT" ? new Promise<Answer>((resolve) => (fail = resolve)) : undefined,
    );
    renderScreen();
    const [card] = await cards();
    const bookmark = () => within(card!).getByRole("button", { name: /^Bookmark/ });
    expect(bookmark()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(bookmark());
    await waitFor(() => expect(bookmark()).toHaveAttribute("aria-pressed", "true"));
    const put = h.calls.find((c) => c.method === "PUT") as Call;
    expect(put.path).toBe("/api/v1/question-bank/questions/{question_id}/progress");
    expect(put.init.params.path.question_id).toBe(id(1));
    expect(put.init.body).toEqual({ bookmarked: true });

    fail({ status: 503, body: { code: "unavailable", message: "Try later." } });
    await waitFor(() => expect(bookmark()).toHaveAttribute("aria-pressed", "false"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not save/);
  });

  it("keeps a mark the API accepted", async () => {
    serve({ first: { items: [question(1)], next_after: null } }, (call) =>
      call.method === "PUT"
        ? { body: { question_id: id(1), known: true, bookmarked: false, revealed: false } }
        : undefined,
    );
    renderScreen();
    const [card] = await cards();
    const known = () => within(card!).getByRole("button", { name: /^I know this/ });
    fireEvent.click(known());
    await waitFor(() => expect(known()).toHaveAttribute("aria-pressed", "true"));
    expect((h.calls.find((c) => c.method === "PUT") as Call).init.body).toEqual({ known: true });
    await waitFor(() =>
      expect(h.calls.filter((c) => c.path.endsWith("/summary")).length).toBeGreaterThan(0),
    );
    expect(known()).toHaveAttribute("aria-pressed", "true");
  });

  it("takes the card away when the question is gone", async () => {
    serve({ first: { items: [question(1)], next_after: null } }, (call) =>
      call.method === "PUT"
        ? { status: 404, body: { code: "not_found", message: "Not found." } }
        : undefined,
    );
    renderScreen();
    const [card] = await cards();
    fireEvent.click(within(card!).getByRole("button", { name: /^I know this/ }));
    expect(await screen.findByText(/no longer available/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
  });
});

describe("question bank: a filter answers at once (A2)", () => {
  /** A list request the test answers when it chooses to. */
  function heldList(items: QuestionItem[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      release,
      answer: async (): Promise<Answer> => {
        await gate;
        return { body: { label: LABEL, items, next_after: null } };
      },
    };
  }

  it("shows the choice and asks the API before the address has caught up", async () => {
    serve({ first: { items: [question(1), question(2)], next_after: null } });
    renderScreen();
    await cards();
    const before = listCalls().length;

    h.nav.lag = true;
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "aptitude" } });
    // The control keeps the new value: it does not snap back to the address.
    expect(screen.getByLabelText("Type")).toHaveValue("aptitude");
    expect(h.nav.search).toBe("");
    await waitFor(() => expect(listCalls().length).toBe(before + 1));
    expect(listCalls().at(-1)!.init.params.query.kind).toBe("aptitude");

    // A second choice before the first has reached the address: both hold.
    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "hard" } });
    expect(screen.getByLabelText("Type")).toHaveValue("aptitude");
    expect(screen.getByLabelText("Difficulty")).toHaveValue("hard");
    expect(h.nav.pushes.at(-1)).toBe("/question-bank?kind=aptitude&difficulty=hard");

    h.nav.catchUp();
    expect(screen.getByLabelText("Type")).toHaveValue("aptitude");
    expect(screen.getByLabelText("Difficulty")).toHaveValue("hard");
  });

  it("changes the address without asking the server for the page", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    await cards();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "aptitude" } });
    // history.pushState, which Next.js follows on the client. (router.push
    // would run the server page again: that was the 3.5 second wait.)
    expect(window.history.pushState).toHaveBeenCalledWith(null, "", "/question-bank?kind=aptitude");
    const source = readFileSync(join(process.cwd(), "src/lib/use-url-state.ts"), "utf8");
    expect(source).not.toMatch(/useRouter|router\.(push|replace)/);
  });

  it("follows the back button", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    await cards();
    h.nav.lag = true;
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "aptitude" } });
    expect(screen.getByLabelText("Type")).toHaveValue("aptitude");
    // Back: the address stays as it was, and the control follows it.
    fireEvent(window, new PopStateEvent("popstate"));
    await waitFor(() => expect(screen.getByLabelText("Type")).toHaveValue(""));
  });

  it("says it is loading, and holds the old cards' buttons until the new list is in", async () => {
    const next = heldList([question(3, { prompt: "A hard one" })]);
    serve({ first: { items: [question(1), question(2)], next_after: "x" } }, (call) =>
      call.path === "/api/v1/question-bank/questions" &&
      call.init.params.query.difficulty === "hard"
        ? next.answer()
        : undefined,
    );
    renderScreen();
    await cards();
    expect(screen.queryByText("Loading questions…")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Show answer/ })[0]).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "hard" } });

    const status = await screen.findByText("Loading questions…");
    expect(status).toHaveAttribute("role", "status");
    expect(status.closest("[aria-busy='true']")).not.toBeNull();
    // The old questions are still shown, subdued, and cannot be acted on.
    const old = await cards();
    expect(old).toHaveLength(2);
    expect(old[0]!.closest(".opacity-50")).not.toBeNull();
    for (const name of [/^Show answer/, /^I know this/, /^Bookmark/]) {
      for (const button of screen.getAllByRole("button", { name })) expect(button).toBeDisabled();
    }
    // More of the old list cannot be asked for, and nothing claims it is complete.
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.queryByText(/That is all of them/)).not.toBeInTheDocument();
    const posts = h.calls.filter((c) => c.method !== "GET").length;
    fireEvent.click(screen.getAllByRole("button", { name: /^Show answer/ })[0]!);
    expect(h.calls.filter((c) => c.method !== "GET")).toHaveLength(posts);
    // The filter itself is not held: another choice can be made straight away.
    expect(screen.getByLabelText("Difficulty")).toBeEnabled();
    expect(screen.getByLabelText("Difficulty")).toHaveValue("hard");

    next.release();
    expect(await screen.findByText("A hard one")).toBeInTheDocument();
    expect(screen.queryByText("Loading questions…")).not.toBeInTheDocument();
    expect(document.querySelector("[aria-busy='true']")).toBeNull();
    expect(screen.getByRole("button", { name: /^Show answer/ })).toBeEnabled();
  });
});

describe("question bank: two taps send one request (A1)", () => {
  const writes = (ending: string) =>
    h.calls.filter((c) => c.method !== "GET" && c.path.endsWith(ending));

  it("Show answer", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    const [card] = await cards();
    const show = within(card!).getByRole("button", { name: /^Show answer/ });
    fireEvent.click(show);
    fireEvent.click(show);
    fireEvent.click(show);
    expect(await within(card!).findByText(/Ten, because/)).toBeInTheDocument();
    expect(writes("/reveal")).toHaveLength(1);
  });

  it("I know this and Bookmark: one save for each, however fast the taps", async () => {
    serve({ first: { items: [question(1)], next_after: null } }, (call) =>
      call.path.endsWith("/progress")
        ? { body: { question_id: id(1), known: true, bookmarked: false } }
        : undefined,
    );
    renderScreen();
    const [card] = await cards();
    const know = within(card!).getByRole("button", { name: /^I know this/ });
    fireEvent.click(know);
    fireEvent.click(know);
    await waitFor(() => expect(writes("/progress")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes("/progress")).toHaveLength(1);
  });

  it("names each card's buttons in one piece, starting with the words on them", async () => {
    serve({ first: { items: [question(1)], next_after: null } });
    renderScreen();
    const [card] = await cards();
    for (const button of within(card!).getAllByRole("button")) {
      const name = button.getAttribute("aria-label")!;
      expect(name).not.toMatch(/ : |\s{2,}/);
      expect(name.startsWith(button.textContent!.trim())).toBe(true);
    }
    expect(
      within(card!).getByRole("button", {
        name: "Show answer, question: Question number 1: what is 20% of 50?",
      }),
    ).toBeInTheDocument();
  });
});

describe("the page arrives with the first questions from the server", () => {
  // The app's own client: its "how long is data fresh" decides what is asked again.
  const client = () => makeQueryClient(() => undefined);
  const show = (initialList: Parameters<typeof QuestionBankScreen>[0]["initialList"]) => {
    const queryClient = client();
    return render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <QuestionBankScreen
            options={options}
            initialSummary={summary}
            initialList={initialList}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
  };
  const firstPage = { label: LABEL, items: [question(1), question(2)], next_after: "cursor-2" };

  it("shows them at once and does not ask for the same page again", async () => {
    serve({ "cursor-2": { items: [question(3)], next_after: null } });
    show({ filters: parseBankFilters(new URLSearchParams("")), page: firstPage });
    // In the first drawing, before any answer from the API.
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getByText("2 questions shown")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled());
    expect(listCalls()).toHaveLength(0);

    // "Load more" carries on from where the server's page ended.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(3));
    expect(listCalls()).toHaveLength(1);
    expect(listCalls()[0]!.init.params.query.after).toBe("cursor-2");
  });

  it("a page sent for other filters is not used: the list in the address is asked for", async () => {
    h.nav.search = "kind=aptitude";
    serve({ first: { items: [question(3)], next_after: null } });
    show({ filters: parseBankFilters(new URLSearchParams("")), page: firstPage });
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(listCalls()).toHaveLength(1);
    expect(listCalls()[0]!.init.params.query.kind).toBe("aptitude");
  });
});
