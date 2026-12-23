import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/app/providers";
import { ExtemporeScreen, MIC_HINT_MS } from "@/features/ai-practice/extempore";
import { ExtemporeFeedbackView, InterviewFeedbackView } from "@/features/ai-practice/feedback";
import { InterviewSessionScreen } from "@/features/ai-practice/interview-session";
import { InterviewSetupScreen } from "@/features/ai-practice/interview-setup";
import { LandingScreen, visibleSessions } from "@/features/ai-practice/landing";
import { PRIVACY_NOTICE, VOICE_NOTICE } from "@/features/ai-practice/parts";
import { SessionDetailScreen } from "@/features/ai-practice/session-detail";
import type { RecognitionLike } from "@/features/ai-practice/speech/types";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
// The real client talks to the network. Here every call goes to `routes`,
// and answers in the client's own shape: data or error, plus the response.
vi.mock("@/lib/api/client", () => ({
  api: {
    GET: (...args: unknown[]) => mocks.get(...args),
    POST: (...args: unknown[]) => mocks.post(...args),
  },
}));

interface Reply {
  data?: unknown;
  error?: unknown;
  response: { ok: boolean; status: number; headers: Headers };
}
type Handler = (init: { body?: unknown; params?: unknown }) => Reply | Promise<Reply>;

const ok = (data: unknown): Reply => ({
  data,
  response: { ok: true, status: 200, headers: new Headers() },
});
const fail = (
  status: number,
  code: string,
  extra: { retryAfter?: number; details?: { field?: string; message: string }[] } = {},
): Reply => ({
  error: { error: { code, message: `server says ${code}`, details: extra.details ?? [] } },
  response: {
    ok: false,
    status,
    headers: new Headers(extra.retryAfter ? { "Retry-After": String(extra.retryAfter) } : {}),
  },
});

let routes: Record<string, Handler>;
const route =
  (method: string) =>
  (path: string, init: Parameters<Handler>[0] = {}) => {
    const handler = routes[`${method} ${path}`];
    if (!handler) return Promise.reject(new Error(`no route for ${method} ${path}`));
    return Promise.resolve(handler(init));
  };
const posts = (ending: string) =>
  mocks.post.mock.calls.filter(([path]) => String(path).endsWith(ending));
const gets = (ending: string) =>
  mocks.get.mock.calls.filter(([path]) => String(path).endsWith(ending));

const STATUS = "GET /api/v1/ai/status";
const SESSIONS = "GET /api/v1/ai/sessions";
const SESSION = "GET /api/v1/ai/sessions/{session_id}";
const OPTIONS = "GET /api/v1/ai/interview/options";
const START = "POST /api/v1/ai/interview/sessions";
const ANSWERS = "POST /api/v1/ai/interview/sessions/{session_id}/answers";
const FINISH = "POST /api/v1/ai/interview/sessions/{session_id}/finish";
const EXTEMPORE = "POST /api/v1/ai/extempore/sessions";
const SPEECH = "POST /api/v1/ai/extempore/sessions/{session_id}/speech";
const ABANDON = "POST /api/v1/ai/sessions/{session_id}/abandon";

const HOSTILE =
  '<img src=x onerror="alert(1)"> [click me](https://evil.example/steal) <script>alert(2)</script> **bold**';

const status = (over: Partial<Schemas["AiStatus"]> = {}): Schemas["AiStatus"] => ({
  available: true,
  feature_allowed: true,
  configured: true,
  providers: ["groq"],
  usage_today: [
    { kind: "mock_interview", used: 0, daily_limit: 1, remaining: 1 },
    { kind: "extempore", used: 1, daily_limit: 3, remaining: 2 },
  ],
  limits: {
    interview_max_questions: 6,
    answer_max_chars: 4000,
    extempore_prep_seconds: 60,
    extempore_speak_seconds: 120,
    speech_min_seconds: 5,
    speech_max_seconds: 600,
    speech_min_words: 10,
  },
  ...over,
});

const turn = (
  position: number,
  speaker: Schemas["Turn"]["speaker"],
  content: string,
): Schemas["Turn"] => ({ position, speaker, content, duration_seconds: null, word_count: null });

const session = (over: Partial<Schemas["SessionDetail"]> = {}): Schemas["SessionDetail"] => ({
  id: "s1",
  kind: "mock_interview",
  status: "active",
  role: "Software developer",
  company_name: null,
  topic: null,
  turn_count: 1,
  student_turns: 0,
  started_at: "2026-12-23T10:00:00Z",
  finished_at: null,
  interview_feedback: null,
  extempore_feedback: null,
  turns: [turn(1, "interviewer", "Tell me about yourself.")],
  max_turns: 6,
  next_turn: 1,
  ...over,
});

/** A session with one answer given and question 2 waiting. */
const secondQuestion = () =>
  session({
    turn_count: 3,
    student_turns: 1,
    next_turn: 2,
    turns: [
      turn(1, "interviewer", "Tell me about yourself."),
      turn(2, "student", "I am a final-year student."),
      turn(3, "interviewer", "Why this role?"),
    ],
  });

const answerOut = (over: Partial<Schemas["AnswerOut"]> = {}): Schemas["AnswerOut"] => ({
  session_id: "s1",
  turn: 1,
  done: false,
  question: "Why this role?",
  next_turn: 2,
  max_turns: 6,
  replayed: false,
  ...over,
});

const interviewFeedback = (
  over: Partial<Schemas["InterviewFeedback"]> = {},
): Schemas["InterviewFeedback"] => ({
  content: { score: 4, comment: "Relevant examples." },
  structure: { score: 2, comment: "Answers wandered." },
  clarity: { score: 5, comment: "Easy to follow." },
  strengths: ["Confident opening"],
  improvements: ["Give numbers"],
  better_answer: { question_number: 1, sample_answer: "I am a developer who..." },
  summary: "A solid first attempt.",
  ...over,
});

const extemporeFeedback = (
  over: Partial<Schemas["ExtemporeFeedback"]> = {},
  metrics: Partial<Schemas["SpeechMetrics"]> = {},
): Schemas["ExtemporeFeedback"] => ({
  metrics: {
    word_count: 92,
    duration_seconds: 42,
    typed: false,
    words_per_minute: 131,
    pace: "good",
    too_short: false,
    filler_total: 3,
    fillers_per_100_words: 3.3,
    fillers: [{ word: "um", count: 3 }],
    repeated_words: [{ word: "basically", times: 4 }],
    ...metrics,
  },
  content: { score: 3, comment: "Stayed on topic." },
  structure: {
    score: 3,
    comment: "No clear ending.",
    has_opening: true,
    has_points: true,
    has_closing: false,
  },
  clarity: { score: 4, comment: "Clear." },
  corrections: [{ original: "He go to school", corrected: "He goes to school" }],
  strengths: ["Good energy"],
  improvements: ["Add a conclusion"],
  summary: "Keep practising.",
  ...over,
});

const started = (): Schemas["ExtemporeStarted"] => ({
  session_id: "e1",
  topic: "Is social media good for students?",
  difficulty: "medium",
  prep_seconds: 60,
  speak_seconds: 120,
  remaining_today: 1,
});

/** A stand-in for the browser's SpeechRecognition that tests drive by hand. */
class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onstart: RecognitionLike["onstart"] = null;
  onresult: RecognitionLike["onresult"] = null;
  onerror: RecognitionLike["onerror"] = null;
  onend: RecognitionLike["onend"] = null;
  started = 0;
  aborted = 0;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started += 1;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.aborted += 1;
  }
  final(text: string) {
    this.onresult?.({
      resultIndex: 0,
      results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: text } } },
    });
  }
  static get last(): FakeRecognition {
    const last = FakeRecognition.instances.at(-1);
    if (!last) throw new Error("no recognition was created");
    return last;
  }
}
const withMicrophone = () => vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Lets requests answer and the screens that follow them draw. */
const settle = async () => {
  for (let round = 0; round < 4; round += 1) await tick(1);
};

async function show(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  await settle();
  return view;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const answerBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
const type = (value: string) => fireEvent.change(answerBox(), { target: { value } });
const timerText = () => screen.getByRole("timer").textContent;

function expectNoMarkup(container: HTMLElement) {
  expect(container.querySelector("img, script, strong, a[href*='evil']")).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
  FakeRecognition.instances = [];
  routes = { [STATUS]: () => ok(status()) };
  mocks.get.mockReset().mockImplementation(route("GET"));
  mocks.post.mockReset().mockImplementation(route("POST"));
  mocks.router.push.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("coming soon", () => {
  const expectComingSoon = () => {
    expect(screen.getByRole("heading", { name: "AI practice is coming soon" })).toBeInTheDocument();
    expect(screen.queryByText(/mock interview/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/extempore/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  };

  it("shows only coming soon when the feature is not open to this person", async () => {
    routes[STATUS] = () => ok(status({ available: false, feature_allowed: false }));
    await show(<LandingScreen />);
    expectComingSoon();
    // Nothing else of the tool was even asked for.
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("shows only coming soon when no AI provider is set up", async () => {
    routes[STATUS] = () => ok(status({ available: false, configured: false, providers: [] }));
    await show(<ExtemporeScreen />);
    expectComingSoon();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, "feature_not_available"],
    [503, "ai_not_configured"],
  ])("treats %i %s from the status call the same way", async (code, name) => {
    routes[STATUS] = () => fail(code, name);
    await show(<InterviewSetupScreen />);
    expectComingSoon();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("replaces the landing page when the history call answers 403 feature_not_available", async () => {
    routes[SESSIONS] = () => fail(403, "feature_not_available");
    await show(<LandingScreen />);
    expectComingSoon();
  });

  it("replaces a running interview when sending an answer answers 503 ai_not_configured", async () => {
    routes[SESSION] = () => ok(session());
    routes[ANSWERS] = () => fail(503, "ai_not_configured");
    await show(<InterviewSessionScreen sessionId="s1" />);
    expect(screen.getByText("Tell me about yourself.")).toBeInTheDocument();
    type("I am a student.");
    fireEvent.click(button("Send answer"));
    await settle();
    expectComingSoon();
    expect(screen.queryByText("Tell me about yourself.")).not.toBeInTheDocument();
  });

  it("replaces extempore when starting answers 503 ai_not_configured", async () => {
    routes[EXTEMPORE] = () => fail(503, "ai_not_configured");
    await show(<ExtemporeScreen />);
    fireEvent.click(button("Get my topic"));
    await settle();
    expectComingSoon();
  });
});

describe("landing", () => {
  const item = (over: Partial<Schemas["SessionItem"]>): Schemas["SessionItem"] => {
    const base: Partial<Schemas["SessionDetail"]> = session();
    delete base.turns;
    delete base.max_turns;
    delete base.next_turn;
    return { ...(base as Schemas["SessionItem"]), ...over };
  };
  const items = [
    item({
      id: "a",
      status: "finished",
      student_turns: 3,
      interview_feedback: interviewFeedback(),
    }),
    item({ id: "b", status: "abandoned", student_turns: 0, role: "Left at once" }),
    item({ id: "c", status: "abandoned", student_turns: 2, role: "Left half way" }),
    item({
      id: "d",
      status: "active",
      student_turns: 1,
      role: "Still going",
      company_name: "Acme",
    }),
    item({ id: "e", kind: "extempore", status: "finished", role: null, topic: HOSTILE }),
  ];

  it("hides abandoned sessions in which nothing was said, and only those", () => {
    expect(visibleSessions(items).map((s) => s.id)).toEqual(["a", "c", "d", "e"]);
  });

  it("shows both tools with today's remaining uses and the history", async () => {
    routes[SESSIONS] = () => ok({ items, page: { total: 5, limit: 20, offset: 0 } });
    const { container } = await show(<LandingScreen />);

    expect(screen.getByText("1 of 1 left today")).toBeInTheDocument();
    expect(screen.getByText("2 of 3 left today")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start a mock interview" })).toHaveAttribute(
      "href",
      "/ai-practice/interview",
    );
    expect(screen.getByRole("link", { name: "Start extempore practice" })).toHaveAttribute(
      "href",
      "/ai-practice/extempore",
    );

    const history = within(screen.getByRole("region", { name: "Your practice history" }));
    expect(history.queryByText("Left at once")).not.toBeInTheDocument();
    expect(history.getByText("Left half way")).toBeInTheDocument();
    expect(history.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/ai-practice/sessions/a",
      "/ai-practice/sessions/c",
      // An interview that is still open is continued, not just read.
      "/ai-practice/interview/d",
      "/ai-practice/sessions/e",
    ]);
    expect(history.getByText("Still going · Acme")).toBeInTheDocument();
    expect(history.getByText("In progress")).toBeInTheDocument();
    // A topic is text, whatever it contains.
    expect(history.getByText(HOSTILE)).toBeInTheDocument();
    expectNoMarkup(container);
  });

  it("says unlimited for staff and offers no start when today's uses are gone", async () => {
    routes[STATUS] = () =>
      ok(
        status({
          usage_today: [
            { kind: "mock_interview", used: 9, daily_limit: 1, remaining: null },
            { kind: "extempore", used: 3, daily_limit: 3, remaining: 0 },
          ],
        }),
      );
    routes[SESSIONS] = () => ok({ items: [], page: { total: 0, limit: 20, offset: 0 } });
    await show(<LandingScreen />);
    expect(screen.getByText("No daily limit")).toBeInTheDocument();
    expect(screen.getByText("None left today (3 of 3 used)")).toBeInTheDocument();
    expect(
      screen.getByText("You have used today's practice sessions. Come back tomorrow."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Start extempore practice" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("No practice sessions yet")).toBeInTheDocument();
  });

  it("offers a retry when the history cannot be loaded, keeping the tools on screen", async () => {
    routes[SESSIONS] = () => fail(404, "not_found");
    await show(<LandingScreen />);
    expect(screen.getByRole("link", { name: "Start a mock interview" })).toBeInTheDocument();
    expect(screen.getByText(/could not find that practice history/i)).toBeInTheDocument();
  });
});

describe("model output is plain text", () => {
  it("renders hostile interview feedback as text, never as markup or links", () => {
    const { container } = render(
      <InterviewFeedbackView
        questions={[HOSTILE]}
        feedback={interviewFeedback({
          content: { score: 4, comment: HOSTILE },
          strengths: [HOSTILE],
          improvements: [HOSTILE],
          better_answer: { question_number: 1, sample_answer: HOSTILE },
          summary: HOSTILE,
        })}
      />,
    );
    expectNoMarkup(container);
    expect(container.querySelector("a")).toBeNull();
    // comment, strength, improvement, the question, the sample answer, the summary
    expect(screen.getAllByText(HOSTILE, { exact: false })).toHaveLength(6);
  });

  it("renders hostile extempore feedback as text", () => {
    const { container } = render(
      <ExtemporeFeedbackView
        feedback={extemporeFeedback(
          {
            clarity: { score: 1, comment: HOSTILE },
            corrections: [{ original: HOSTILE, corrected: HOSTILE }],
            summary: HOSTILE,
          },
          { fillers: [{ word: "<b>um</b>", count: 2 }] },
        )}
      />,
    );
    expectNoMarkup(container);
    expect(container.querySelector("a, b")).toBeNull();
    expect(screen.getAllByText(HOSTILE)).toHaveLength(4);
    expect(screen.getByText("<b>um</b>: 2 times")).toBeInTheDocument();
  });

  it("renders a hostile question in the conversation as text", async () => {
    routes[SESSION] = () => ok(session({ turns: [turn(1, "interviewer", HOSTILE)] }));
    const { container } = await show(<InterviewSessionScreen sessionId="s1" />);
    expect(screen.getByText(HOSTILE)).toBeInTheDocument();
    expectNoMarkup(container);
  });

  it("renders a stored transcript and its feedback as text, read-only", async () => {
    routes[SESSION] = () =>
      ok(
        session({
          status: "finished",
          next_turn: null,
          student_turns: 1,
          turn_count: 2,
          turns: [
            turn(1, "interviewer", HOSTILE),
            turn(2, "student", `My number is [number] ${HOSTILE}`),
          ],
          interview_feedback: interviewFeedback({ summary: HOSTILE }),
        }),
      );
    const { container } = await show(<SessionDetailScreen sessionId="s1" />);
    expect(screen.getByText("Interviewer · Question 1")).toBeInTheDocument();
    expect(screen.getByText(`My number is [number] ${HOSTILE}`)).toBeInTheDocument();
    expect(screen.getByText("Question 1:")).toBeInTheDocument();
    expectNoMarkup(container);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Practise again" })).toHaveAttribute(
      "href",
      "/ai-practice/interview",
    );
  });

  it("gives each score a number and a word, not only a colour", () => {
    render(<InterviewFeedbackView feedback={interviewFeedback()} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("4 out of 5");
    expect(text).toContain("Good");
    expect(text).toContain("2 out of 5");
    expect(text).toContain("Needs work");
    expect(text).toContain("5 out of 5");
    expect(text).toContain("Excellent");
    expect(screen.getByText("A stronger answer to question 1")).toBeInTheDocument();
  });
});

describe("mock interview setup", () => {
  const options: Schemas["InterviewOptions"] = {
    roles: [
      { key: "software_developer", title: "Software developer" },
      { key: "other", title: "Other" },
    ],
    other_role_key: "other",
    other_max_chars: 60,
    companies: [{ id: "c1", name: "Acme" }],
    company_name_max_chars: 60,
  };
  beforeEach(() => {
    routes[OPTIONS] = () => ok(options);
  });
  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const submit = async () => {
    fireEvent.click(button("Start interview"));
    await settle();
  };

  it("tells the student about personal details and the browser's speech service", async () => {
    await show(<InterviewSetupScreen />);
    expect(screen.getByText(PRIVACY_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(VOICE_NOTICE)).toBeInTheDocument();
    expect(PRIVACY_NOTICE).toBe(
      "Do not share personal details such as your phone number or address. Personal details are removed before your answer is sent to the AI coach, so you may see [name] or [number] in your history.",
    );
    expect(VOICE_NOTICE).toBe(
      "Your voice is turned into text by your browser. Depending on your browser, that may use its speech service.",
    );
    expect(screen.getByText(/never uploaded to WINGZHub/)).toBeInTheDocument();
  });

  it("starts with a listed role and company and opens the session by its id", async () => {
    routes[START] = () => ok({ session_id: "new-1", turn: 1, max_turns: 6, question: "Hi" });
    await show(<InterviewSetupScreen />);
    choose("Job role", "software_developer");
    choose("Company", "c1");
    await submit();
    expect(posts("/interview/sessions")[0]![1]).toEqual({
      body: { role: "software_developer", role_other: null, company_id: "c1", company_name: null },
    });
    expect(mocks.router.push).toHaveBeenCalledWith("/ai-practice/interview/new-1");
  });

  it("asks for the other role and a typed company, with their limits, before sending", async () => {
    routes[START] = () => ok({ session_id: "new-2" });
    await show(<InterviewSetupScreen />);
    await submit();
    expect(screen.getByText("Choose a job role.")).toBeInTheDocument();

    choose("Job role", "other");
    choose("Company", "custom");
    await submit();
    expect(screen.getByText("Enter the job role (at least 2 characters).")).toBeInTheDocument();
    expect(screen.getByText("Enter the company name (at least 2 characters).")).toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Which role?")).toHaveAttribute("maxlength", "60");
    expect(screen.getByLabelText("Company name")).toHaveAttribute("maxlength", "60");

    choose("Which role?", "  Pastry chef ");
    choose("Company name", "Sweet Tooth");
    await submit();
    expect(posts("/interview/sessions")[0]![1]).toEqual({
      body: {
        role: "other",
        role_other: "Pastry chef",
        company_id: null,
        company_name: "Sweet Tooth",
      },
    });
  });

  it("shows the API's field problem on the field", async () => {
    routes[START] = () =>
      fail(422, "validation_error", {
        details: [
          { field: "role_other", message: "Use a job title only, without names or numbers." },
        ],
      });
    await show(<InterviewSetupScreen />);
    choose("Job role", "other");
    // Plain enough to pass the check on the page; the API still refuses it
    // (here: it holds the student's own name, which only the API knows).
    choose("Which role?", "Assistant to Asha");
    await submit();
    expect(posts("/interview/sessions")).toHaveLength(1);
    expect(screen.getByText("Use a job title only, without names or numbers.")).toBeInTheDocument();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it("daily_limit: says to come back tomorrow, with today's use", async () => {
    routes[STATUS] = () =>
      ok(
        status({
          usage_today: [{ kind: "mock_interview", used: 1, daily_limit: 1, remaining: 1 }],
        }),
      );
    routes[START] = () => fail(429, "daily_limit");
    await show(<InterviewSetupScreen />);
    choose("Job role", "software_developer");
    await submit();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("You have used today's practice sessions. Come back tomorrow.");
    expect(alert).toHaveTextContent("You have used 1 of 1 today.");
    expect(within(alert).queryByRole("button")).not.toBeInTheDocument();
  });

  it("ai_busy on start: waits for Retry-After, then the same choice can be sent again", async () => {
    let busy = true;
    routes[START] = () =>
      busy ? fail(503, "ai_busy", { retryAfter: 8 }) : ok({ session_id: "n3" });
    await show(<InterviewSetupScreen />);
    choose("Job role", "software_developer");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The AI coach is busy right now. Please try again in a little while.",
    );
    expect(button("Start interview")).toBeDisabled();
    expect(button(/Try again/)).toBeDisabled();
    await tick(8_000);
    busy = false;
    fireEvent.click(button("Try again"));
    await settle();
    expect(posts("/interview/sessions")).toHaveLength(2);
    expect(mocks.router.push).toHaveBeenCalledWith("/ai-practice/interview/n3");
  });

  it("offers no start when today's interviews are used up", async () => {
    routes[STATUS] = () =>
      ok(
        status({
          usage_today: [{ kind: "mock_interview", used: 1, daily_limit: 1, remaining: 0 }],
        }),
      );
    await show(<InterviewSetupScreen />);
    expect(button("Start interview")).toBeDisabled();
    expect(
      screen.getByText(/Come back tomorrow\. You have used 1 of 1 today\./),
    ).toBeInTheDocument();
  });
});

describe("mock interview conversation", () => {
  beforeEach(() => {
    routes[SESSION] = () => ok(session());
  });
  const open = () => show(<InterviewSessionScreen sessionId="s1" />);
  const send = async () => {
    fireEvent.click(button("Send answer"));
    await settle();
  };

  it("without speech recognition, answers are typed, and the reason is explained", async () => {
    routes[ANSWERS] = () => ok(answerOut());
    await open();
    expect(screen.getByText("Question 1 of 6")).toBeInTheDocument();
    expect(screen.getByText(/Voice input is not available in this browser/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start speaking" })).not.toBeInTheDocument();
    expect(screen.getByText("0 / 4000 characters")).toBeInTheDocument();
    expect(answerBox()).toHaveAttribute("maxlength", "4000");
    // No feedback before the first answer.
    expect(
      screen.queryByRole("button", { name: "Finish and get feedback" }),
    ).not.toBeInTheDocument();

    type("  I am a final-year student.  ");
    expect(screen.getByText("30 / 4000 characters")).toBeInTheDocument();
    await send();
    expect(posts("/answers")[0]![1]).toEqual({
      params: { path: { session_id: "s1" } },
      body: {
        turn: 1,
        answer: "I am a final-year student.",
        duration_seconds: null,
        finish: false,
      },
    });
    expect(screen.getByText("Question 2 of 6")).toBeInTheDocument();
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
    expect(answerBox()).toHaveValue("");
    expect(button("Finish and get feedback")).toBeEnabled();
  });

  it("does not send an empty answer", async () => {
    await open();
    type("   ");
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Type or speak your answer first.");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("a double tap sends one request", async () => {
    let release: (reply: Reply) => void = () => {};
    routes[ANSWERS] = () => new Promise<Reply>((resolve) => (release = resolve));
    await open();
    type("My answer");
    const sendButton = button("Send answer");
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);
    await settle();
    fireEvent.click(sendButton);
    expect(sendButton).toBeDisabled();
    expect(posts("/answers")).toHaveLength(1);
    expect(screen.getByText("Sending your answer…")).toBeInTheDocument();
    release(ok(answerOut()));
    await settle();
    expect(posts("/answers")).toHaveLength(1);
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
  });

  it("reload: carries on from the server's next_turn, not from anything stored in the browser", async () => {
    routes[SESSION] = () => ok(secondQuestion());
    routes[ANSWERS] = () =>
      ok(answerOut({ turn: 2, next_turn: 3, question: "What are your strengths?" }));
    await open();
    expect(screen.getByText("Question 2 of 6")).toBeInTheDocument();
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
    type("Because I like building things.");
    await send();
    expect(posts("/answers")[0]![1]).toMatchObject({ body: { turn: 2 } });
    expect(screen.getByText("Question 3 of 6")).toBeInTheDocument();
  });

  it("ai_busy: keeps the answer, counts down Retry-After, then sends the same turn again", async () => {
    let busy = true;
    routes[ANSWERS] = () => (busy ? fail(503, "ai_busy", { retryAfter: 20 }) : ok(answerOut()));
    await open();
    type("An answer I do not want to lose");
    await send();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The AI coach is busy right now. Please try again in a little while.",
    );
    expect(answerBox()).toHaveValue("An answer I do not want to lose");
    expect(screen.getByText(/Your answer is saved/)).toBeInTheDocument();
    const retry = button(/Try again/);
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Try again in 20 s");
    expect(button("Send answer")).toBeDisabled();

    await tick(12_000);
    expect(button(/Try again/)).toHaveTextContent("Try again in 8 s");
    expect(button(/Try again/)).toBeDisabled();
    expect(answerBox()).toHaveValue("An answer I do not want to lose");
    await tick(8_000);
    expect(button("Try again")).toBeEnabled();

    busy = false;
    fireEvent.click(button("Try again"));
    await settle();
    expect(posts("/answers")).toHaveLength(2);
    expect(posts("/answers")[1]![1]).toMatchObject({
      body: { turn: 1, answer: "An answer I do not want to lose" },
    });
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rate_limited: waits for Retry-After with the answer intact", async () => {
    routes[ANSWERS] = () => fail(429, "rate_limited", { retryAfter: 5 });
    await open();
    type("Kept");
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Too many requests. Please wait a moment and try again.",
    );
    expect(button(/Try again/)).toHaveTextContent("Try again in 5 s");
    expect(answerBox()).toHaveValue("Kept");
    await tick(5_000);
    expect(button("Try again")).toBeEnabled();
    expect(button("Send answer")).toBeEnabled();
  });

  it("ai_rephrase: asks to rephrase and leaves the text editable", async () => {
    routes[ANSWERS] = () => fail(422, "ai_rephrase");
    await open();
    type("Something the coach would not take");
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("Please rephrase your answer.");
    expect(answerBox()).toHaveValue("Something the coach would not take");
    expect(answerBox()).not.toHaveAttribute("readonly");
    expect(answerBox()).toBeEnabled();
    expect(button("Send answer")).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Try again/ })).not.toBeInTheDocument();
    type("Said another way");
    expect(answerBox()).toHaveValue("Said another way");
  });

  it("session_not_active: offers a new session", async () => {
    routes[ANSWERS] = () => fail(409, "session_not_active");
    await open();
    type("Too late");
    await send();
    expect(
      screen.getByRole("heading", { name: "This practice session has ended" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start a new session" })).toHaveAttribute(
      "href",
      "/ai-practice/interview",
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("turn_limit: goes to the feedback", async () => {
    routes[SESSION] = () => ok(secondQuestion());
    routes[ANSWERS] = () => fail(409, "turn_limit");
    routes[FINISH] = () =>
      ok({ session_id: "s1", status: "finished", feedback: interviewFeedback() });
    await open();
    type("One more");
    await send();
    expect(posts("/finish")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Practise again" })).toBeInTheDocument();
  });

  it("turn_out_of_order: loads the session again and continues from next_turn, draft kept", async () => {
    routes[ANSWERS] = () => fail(409, "turn_out_of_order");
    await open();
    type("Answered in another tab already");
    routes[SESSION] = () => ok(secondQuestion());
    await send();
    expect(gets("/sessions/{session_id}")).toHaveLength(2);
    expect(screen.getByText("Question 2 of 6")).toBeInTheDocument();
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
    expect(answerBox()).toHaveValue("Answered in another tab already");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    routes[ANSWERS] = () => ok(answerOut({ turn: 2, next_turn: 3, question: "Third?" }));
    await send();
    expect(posts("/answers")[1]![1]).toMatchObject({ body: { turn: 2 } });
  });

  it("ai_in_progress: keeps the buttons disabled, waits, and sends the same turn again by itself", async () => {
    let inProgress = true;
    routes[ANSWERS] = () => (inProgress ? fail(409, "ai_in_progress") : ok(answerOut()));
    await open();
    type("Patience");
    await send();
    expect(
      screen.getByText("Your last request is still being processed. Please wait a moment."),
    ).toBeInTheDocument();
    expect(button("Send answer")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Try again/ })).not.toBeInTheDocument();
    await tick(2_000);
    expect(button("Send answer")).toBeDisabled();
    expect(posts("/answers")).toHaveLength(1);
    inProgress = false;
    await tick(1_500);
    await settle();
    expect(posts("/answers")).toHaveLength(2);
    expect(posts("/answers")[1]![1]).toMatchObject({ body: { turn: 1, answer: "Patience" } });
    expect(screen.getByText("Why this role?")).toBeInTheDocument();
  });

  it("validation errors appear on the answer field", async () => {
    routes[ANSWERS] = () =>
      fail(422, "validation_error", {
        details: [{ field: "answer", message: "The answer is empty." }],
      });
    await open();
    type("[number]");
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent("The answer is empty.");
    expect(answerBox()).toHaveAttribute("aria-invalid", "true");
    expect(answerBox()).toHaveValue("[number]");
  });

  it("a lost connection keeps the answer and can be retried at once", async () => {
    routes[ANSWERS] = () => Promise.reject(new TypeError("Failed to fetch"));
    await open();
    type("Offline answer");
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(/could not reach WINGZHub/);
    expect(answerBox()).toHaveValue("Offline answer");
    expect(button("Try again")).toBeEnabled();
  });

  it("finish: sends what is written as the last answer, then shows the feedback", async () => {
    routes[SESSION] = () => ok(secondQuestion());
    routes[ANSWERS] = () => ok(answerOut({ turn: 2, done: true, question: null, next_turn: null }));
    routes[FINISH] = () =>
      ok({ session_id: "s1", status: "finished", feedback: interviewFeedback() });
    await open();
    type("My last answer");
    fireEvent.click(button("Finish and get feedback"));
    await settle();
    expect(posts("/answers")[0]![1]).toMatchObject({
      body: { turn: 2, answer: "My last answer", finish: true },
    });
    expect(posts("/finish")[0]![1]).toEqual({ params: { path: { session_id: "s1" } }, body: {} });
    expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
    expect(screen.getByText("A solid first attempt.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("finish with nothing written skips the answer; nothing_to_review and ai_busy are explained", async () => {
    routes[SESSION] = () => ok(secondQuestion());
    routes[FINISH] = () => fail(409, "nothing_to_review");
    await open();
    fireEvent.click(button("Finish and get feedback"));
    await settle();
    expect(posts("/answers")).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Answer at least one question to get feedback.",
    );

    routes[FINISH] = () => fail(503, "ai_busy", { retryAfter: 4 });
    fireEvent.click(button("Finish and get feedback"));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("The AI coach is busy right now.");
    expect(button("Finish and get feedback")).toBeDisabled();
    await tick(4_000);
    routes[FINISH] = () =>
      ok({ session_id: "s1", status: "finished", feedback: interviewFeedback() });
    fireEvent.click(button("Try again"));
    await settle();
    expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
  });

  it("the last question leads straight to feedback", async () => {
    routes[SESSION] = () => ok({ ...secondQuestion(), max_turns: 2 });
    routes[ANSWERS] = () =>
      ok(answerOut({ turn: 2, done: true, question: null, next_turn: null, max_turns: 2 }));
    routes[FINISH] = () =>
      ok({ session_id: "s1", status: "finished", feedback: interviewFeedback() });
    await open();
    expect(screen.getByText("Question 2 of 2")).toBeInTheDocument();
    type("Final");
    await send();
    expect(posts("/finish")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
  });

  it("an answer stored without a next question can ask for it again or finish", async () => {
    routes[SESSION] = () =>
      ok(
        session({
          turn_count: 2,
          student_turns: 1,
          next_turn: null,
          turns: [
            turn(1, "interviewer", "Tell me about yourself."),
            turn(2, "student", "Stored answer"),
          ],
        }),
      );
    routes[ANSWERS] = () => ok(answerOut({ replayed: true }));
    await open();
    expect(screen.getByText("1 of 6 questions answered")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(button("Get the next question"));
    await settle();
    expect(posts("/answers")[0]![1]).toMatchObject({
      body: { turn: 1, answer: "Stored answer", finish: false },
    });
    expect(screen.getByText("Question 2 of 6")).toBeInTheDocument();
  });

  it("a finished session opens on its feedback; a closed one offers a new session", async () => {
    routes[SESSION] = () =>
      ok(session({ status: "finished", next_turn: null, interview_feedback: interviewFeedback() }));
    const first = await open();
    expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
    first.unmount();

    routes[SESSION] = () => ok(session({ status: "abandoned", next_turn: null }));
    await open();
    expect(screen.getByRole("link", { name: "Start a new session" })).toBeInTheDocument();
  });

  it("a session that does not exist is 'not found', not an error to retry", async () => {
    routes[SESSION] = () => fail(404, "not_found");
    await open();
    expect(screen.getByText("We could not find that interview")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("asks before leaving while the interview is running, and not after it", async () => {
    routes[FINISH] = () =>
      ok({ session_id: "s1", status: "finished", feedback: interviewFeedback() });
    routes[SESSION] = () => ok(secondQuestion());
    await open();
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(true);
    fireEvent.click(button("Finish and get feedback"));
    await settle();
    expect(leaving()).toBe(false);
  });

  describe("with a microphone", () => {
    beforeEach(withMicrophone);

    it("adds spoken words to the answer, which can be corrected before sending", async () => {
      routes[ANSWERS] = () => ok(answerOut());
      await open();
      fireEvent.click(button("Start speaking"));
      const mic = FakeRecognition.last;
      expect(mic.started).toBe(1);
      act(() => mic.onstart?.());
      expect(button("Stop speaking")).toBeInTheDocument();
      // No sending while still speaking: the student checks the text first.
      expect(button("Send answer")).toBeDisabled();
      expect(answerBox()).toHaveAttribute("readonly");

      act(() => mic.final("I have two years of experiance"));
      expect(answerBox()).toHaveValue("I have two years of experiance");
      await tick(7_000);
      fireEvent.click(button("Stop speaking"));
      await settle();
      expect(answerBox()).not.toHaveAttribute("readonly");

      type("I have two years of experience");
      await send();
      expect(posts("/answers")[0]![1]).toMatchObject({
        body: { turn: 1, answer: "I have two years of experience", duration_seconds: 7 },
      });
    });

    it("permission denied: explains, removes the microphone button, and typing still works", async () => {
      routes[ANSWERS] = () => ok(answerOut());
      await open();
      fireEvent.click(button("Start speaking"));
      act(() => {
        FakeRecognition.last.onerror?.({ error: "not-allowed" });
        FakeRecognition.last.onend?.();
      });
      expect(
        screen.getByText(/The microphone is blocked for this site, so type your answer/),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Start speaking" })).not.toBeInTheDocument();
      expect(answerBox()).not.toHaveAttribute("readonly");
      type("Typed instead");
      await send();
      expect(posts("/answers")[0]![1]).toMatchObject({
        body: { answer: "Typed instead", duration_seconds: null },
      });
    });

    it("stops listening when the page is left", async () => {
      const view = await open();
      fireEvent.click(button("Start speaking"));
      act(() => FakeRecognition.last.onstart?.());
      view.unmount();
      expect(FakeRecognition.last.aborted).toBe(1);
    });
  });

  describe("with text to speech", () => {
    const synth = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] };
    class Utterance {
      lang = "";
      voice = null;
      rate = 1;
      onend = null;
      onerror = null;
      constructor(public text: string) {}
    }
    const said = () => synth.speak.mock.calls.map(([u]) => (u as Utterance).text);
    beforeEach(() => {
      synth.speak.mockReset();
      synth.cancel.mockReset();
      vi.stubGlobal("speechSynthesis", synth);
      vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    });

    it("reads each new question aloud until muted, and respects the mute afterwards", async () => {
      routes[ANSWERS] = () => ok(answerOut());
      const view = await open();
      expect(said()).toEqual(["Tell me about yourself."]);

      const mute = button("Mute interviewer voice");
      expect(mute).toHaveAttribute("aria-pressed", "false");
      synth.cancel.mockClear();
      fireEvent.click(mute);
      expect(synth.cancel).toHaveBeenCalledTimes(1);
      expect(button("Interviewer voice is off")).toHaveAttribute("aria-pressed", "true");

      type("An answer");
      await send();
      expect(screen.getByText("Why this role?")).toBeInTheDocument();
      expect(said()).toEqual(["Tell me about yourself."]);

      // Asked for by hand, it is still read.
      fireEvent.click(button("Hear the question"));
      expect(said()).toEqual(["Tell me about yourself.", "Why this role?"]);

      synth.cancel.mockClear();
      view.unmount();
      expect(synth.cancel).toHaveBeenCalled();
    });
  });
});

describe("extempore", () => {
  beforeEach(() => {
    routes[EXTEMPORE] = () => ok(started());
  });
  const open = () => show(<ExtemporeScreen />);
  const begin = async () => {
    fireEvent.click(button("Get my topic"));
    await settle();
  };
  const speechBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your speech" });
  const SPEECH_TEXT =
    "Social media helps students learn from each other but it also takes away their time";

  it("without speech recognition the speech is typed, the timers still run, and typed: true is sent", async () => {
    routes[SPEECH] = () =>
      ok({
        session_id: "e1",
        status: "finished",
        topic: started().topic,
        feedback: extemporeFeedback(
          {},
          { typed: true, duration_seconds: null, words_per_minute: null, pace: null },
        ),
      });
    await open();
    expect(screen.getByText(PRIVACY_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(/Voice input is not available in this browser/)).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Speak/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Hard" }));
    await begin();
    expect(posts("/extempore/sessions")[0]![1]).toEqual({ body: { difficulty: "hard" } });
    expect(screen.getByText("Is social media good for students?")).toBeInTheDocument();
    expect(timerText()).toBe("1:00");
    await tick(20_000);
    expect(timerText()).toBe("0:40");

    // The preparation time runs out: typing time starts by itself.
    await tick(40_000);
    expect(screen.getByText("Time to type")).toBeInTheDocument();
    expect(timerText()).toBe("2:00");
    fireEvent.change(speechBox(), { target: { value: SPEECH_TEXT } });
    await tick(30_000);
    expect(timerText()).toBe("1:30");

    // The typing time runs out: it stops by itself and the text is locked.
    await tick(90_000);
    await settle();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText(SPEECH_TEXT)).toBeInTheDocument();
    expect(screen.getByText(/Time taken: 2 min/)).toBeInTheDocument();

    fireEvent.click(button("Get feedback"));
    await settle();
    expect(posts("/speech")[0]![1]).toEqual({
      params: { path: { session_id: "e1" } },
      body: { transcript: SPEECH_TEXT, duration_seconds: 120, typed: true },
    });
    // Pace is not shown for a typed speech.
    expect(screen.getByText("Words")).toBeInTheDocument();
    expect(screen.queryByText("Pace")).not.toBeInTheDocument();
    expect(screen.queryByText("Speaking time")).not.toBeInTheDocument();
    expect(screen.getByText("Pace is not measured for a typed speech.")).toBeInTheDocument();
  });

  it("sends no difficulty when none is chosen", async () => {
    await open();
    await begin();
    expect(posts("/extempore/sessions")[0]![1]).toEqual({ body: { difficulty: null } });
  });

  describe("with a microphone", () => {
    beforeEach(withMicrophone);

    /** Start, skip the preparation, and begin listening. */
    const speak = async () => {
      await open();
      await begin();
      await tick(20_000);
      fireEvent.click(button("Start speaking now"));
      const mic = FakeRecognition.last;
      act(() => mic.onstart?.());
      return mic;
    };

    it("spoken round: live transcript, measured duration, and no editing afterwards", async () => {
      routes[SPEECH] = () =>
        ok({
          session_id: "e1",
          status: "finished",
          topic: started().topic,
          feedback: extemporeFeedback(),
        });
      await open();
      expect(screen.getByRole("radio", { name: /Speak/ })).toBeChecked();
      await begin();
      await tick(20_000);
      fireEvent.click(button("Start speaking now"));

      // The speaking clock waits for the microphone (the permission prompt can take a while).
      const mic = FakeRecognition.last;
      expect(mic.started).toBe(1);
      expect(mic.lang).toBe("en-IN");
      expect(screen.getByText(/Waiting for your microphone\. Allow it/)).toBeInTheDocument();
      await tick(9_000);
      expect(timerText()).toBe("2:00");
      act(() => mic.onstart?.());
      await tick(1_000);
      expect(timerText()).toBe("1:59");

      act(() => mic.final("Social media helps students learn from each other"));
      act(() => mic.final("but it also takes away their time"));
      expect(screen.getByText(SPEECH_TEXT)).toBeInTheDocument();
      // While speaking there is nothing to type into.
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

      await tick(41_000);
      fireEvent.click(button("Stop speaking"));
      await settle();

      // Review: the transcript is text, not a field. Only two things can be done.
      expect(screen.getByRole("heading", { name: "What you said" })).toBeInTheDocument();
      expect(screen.getByText(SPEECH_TEXT)).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(document.querySelector("[contenteditable]")).toBeNull();
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
        "Get feedback",
        "Discard and try again",
      ]);
      expect(screen.getByText(/Speaking time: 42 sec/)).toBeInTheDocument();

      fireEvent.click(button("Get feedback"));
      fireEvent.click(button("Get feedback"));
      await settle();
      expect(posts("/speech")).toHaveLength(1);
      expect(posts("/speech")[0]![1]).toEqual({
        params: { path: { session_id: "e1" } },
        body: { transcript: SPEECH_TEXT, duration_seconds: 42, typed: false },
      });

      expect(screen.getByText("131 words per minute · Good pace")).toBeInTheDocument();
      expect(screen.getByText("3 (3.3 per 100 words)")).toBeInTheDocument();
      expect(screen.getByText("um: 3 times")).toBeInTheDocument();
      expect(screen.getByText("basically: 4 times")).toBeInTheDocument();
      expect(screen.getByText("He go to school")).toBeInTheDocument();
      expect(screen.getByText("He goes to school")).toBeInTheDocument();
      expect(screen.getByText("You said")).toBeInTheDocument();
      expect(screen.getByText("Better")).toBeInTheDocument();
      const structure = document.body.textContent ?? "";
      expect(structure).toContain("Opening: yes");
      expect(structure).toContain("Main points: yes");
      expect(structure).toContain("Closing: missing");
      expect(button("Practise again")).toBeInTheDocument();
    });

    it("stops by itself when the speaking time is over", async () => {
      const mic = await speak();
      act(() => mic.final(SPEECH_TEXT));
      await tick(119_000);
      expect(timerText()).toBe("0:01");
      expect(screen.queryByRole("heading", { name: "What you said" })).not.toBeInTheDocument();
      await tick(1_000);
      await settle();
      expect(screen.getByRole("heading", { name: "What you said" })).toBeInTheDocument();
      expect(screen.getByText(/Speaking time: 2 min/)).toBeInTheDocument();
    });

    it("permission denied: carries on typed, with an explanation and the timer running", async () => {
      routes[SPEECH] = () =>
        ok({ session_id: "e1", status: "finished", topic: "t", feedback: extemporeFeedback() });
      await open();
      await begin();
      fireEvent.click(button("Start speaking now"));
      act(() => {
        FakeRecognition.last.onerror?.({ error: "not-allowed" });
        FakeRecognition.last.onend?.();
      });
      expect(screen.getByText(/The microphone is blocked for this site/)).toBeInTheDocument();
      expect(screen.getByText(/The timer is still running/)).toBeInTheDocument();
      expect(timerText()).toBe("2:00");
      await tick(10_000);
      expect(timerText()).toBe("1:50");
      fireEvent.change(speechBox(), { target: { value: SPEECH_TEXT } });
      fireEvent.click(button("Stop and review"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();
      expect(posts("/speech")[0]![1]).toMatchObject({
        body: { transcript: SPEECH_TEXT, duration_seconds: 10, typed: true },
      });
    });

    it("ai_busy: keeps the speech, counts down, and sends the same speech again", async () => {
      let busy = true;
      routes[SPEECH] = () =>
        busy
          ? fail(503, "ai_busy", { retryAfter: 12 })
          : ok({ session_id: "e1", status: "finished", topic: "t", feedback: extemporeFeedback() });
      const mic = await speak();
      act(() => mic.final(SPEECH_TEXT));
      await tick(30_000);
      fireEvent.click(button("Stop speaking"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();

      expect(screen.getByRole("alert")).toHaveTextContent("The AI coach is busy right now.");
      // No refund is promised: whether the use is given back is the API's decision.
      expect(screen.getByRole("alert")).not.toHaveTextContent(/given back|refund/i);
      expect(screen.getByRole("alert")).toHaveTextContent("Your speech is kept on this page.");
      expect(screen.getByText(SPEECH_TEXT)).toBeInTheDocument();
      expect(button("Get feedback")).toBeDisabled();
      expect(button(/Try again/)).toHaveTextContent("Try again in 12 s");
      expect(button("Discard and try again")).toBeEnabled();
      await tick(12_000);
      busy = false;
      fireEvent.click(button("Try again"));
      await settle();
      expect(posts("/speech")).toHaveLength(2);
      expect(posts("/speech")[1]![1]).toEqual(posts("/speech")[0]![1]);
      expect(screen.getByRole("heading", { name: "Your feedback" })).toBeInTheDocument();
    });

    it("speech_too_short: explains, and the only way on is to discard and try again", async () => {
      routes[SPEECH] = () => fail(422, "speech_too_short");
      routes[ABANDON] = () => ok({ session_id: "e1", status: "abandoned", refunded: false });
      const mic = await speak();
      act(() => mic.final("Only a few words"));
      await tick(8_000);
      fireEvent.click(button("Stop speaking"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "That was very short. Please say a little more so there is something to review.",
      );
      expect(button("Get feedback")).toBeDisabled();

      fireEvent.click(button("Discard and try again"));
      await settle();
      expect(posts("/abandon")[0]![1]).toEqual({
        params: { path: { session_id: "e1" } },
        body: {},
      });
      expect(button("Get my topic")).toBeInTheDocument();
      expect(screen.queryByText("Only a few words")).not.toBeInTheDocument();
    });

    it("nothing heard: no request is made for a speech that cannot be reviewed", async () => {
      await speak();
      await tick(3_000);
      fireEvent.click(button("Stop speaking"));
      await settle();
      expect(screen.getByText("Nothing was heard.")).toBeInTheDocument();
      expect(button("Get feedback")).toBeDisabled();
      expect(posts("/speech")).toHaveLength(0);
    });

    it("session_not_active: offers a new session", async () => {
      routes[SPEECH] = () => fail(409, "session_not_active");
      const mic = await speak();
      act(() => mic.final(SPEECH_TEXT));
      await tick(20_000);
      fireEvent.click(button("Stop speaking"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();
      expect(
        screen.getByRole("heading", { name: "This practice session has ended" }),
      ).toBeInTheDocument();
      fireEvent.click(button("Start a new session"));
      expect(button("Get my topic")).toBeInTheDocument();
    });

    it("a typed round can be chosen even when the microphone works", async () => {
      await open();
      fireEvent.click(screen.getByRole("radio", { name: /Type/ }));
      await begin();
      fireEvent.click(button("Start typing now"));
      expect(FakeRecognition.instances).toHaveLength(0);
      expect(speechBox()).toBeInTheDocument();
      await tick(1_000);
      expect(timerText()).toBe("1:59");
    });
  });

  it("daily_limit and ai_busy on start are explained with today's use", async () => {
    routes[EXTEMPORE] = () => fail(429, "daily_limit");
    await open();
    await begin();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You have used today's practice sessions. Come back tomorrow.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("You have used 1 of 3 today.");

    routes[EXTEMPORE] = () => fail(503, "ai_busy", { retryAfter: 6 });
    await begin();
    expect(screen.getByRole("alert")).toHaveTextContent("The AI coach is busy right now.");
    expect(button("Get my topic")).toBeDisabled();
    await tick(6_000);
    expect(button("Get my topic")).toBeEnabled();
  });

  it("announces the countdown to screen readers at a few moments only", async () => {
    await open();
    await begin();
    const announced = () =>
      screen
        .getAllByRole("status")
        .map((el) => el.textContent)
        .join("");
    expect(announced()).toBe("");
    await tick(29_000);
    expect(announced()).toBe("");
    await tick(1_000);
    expect(announced()).toBe("30 seconds of preparation time left.");
    await tick(15_000);
    expect(announced()).toBe("30 seconds of preparation time left.");
    await tick(5_000);
    expect(announced()).toBe("10 seconds of preparation time left.");
  });
});

describe("fixes after the Phase 3 review", () => {
  const options: Schemas["InterviewOptions"] = {
    roles: [
      { key: "software_developer", title: "Software developer" },
      { key: "other", title: "Other" },
    ],
    other_role_key: "other",
    other_max_chars: 60,
    companies: [{ id: "c1", name: "Acme" }],
    company_name_max_chars: 60,
  };
  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  describe("a typed job role or company name", () => {
    beforeEach(() => {
      routes[OPTIONS] = () => ok(options);
      routes[START] = () => ok({ session_id: "n1" });
    });
    const start = async () => {
      fireEvent.click(button("Start interview"));
      await settle();
    };

    it.each([
      "call 9876543210",
      "Developer 2026",
      "Manager at 12 34 56",
      "Développeur",
      "डेवलपर",
      "Engineer (backend)",
      "sales@example.com",
      "one two three four five six seven",
    ])("refuses the role %j on the page, with the API's own words", async (value) => {
      await show(<InterviewSetupScreen />);
      choose("Job role", "other");
      choose("Which role?", value);
      await start();
      expect(
        screen.getByText("Use a job title only, without names or numbers."),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Which role?")).toHaveAttribute("aria-invalid", "true");
      expect(posts("/interview/sessions")).toHaveLength(0);
    });

    it("refuses a company name with a phone number in it", async () => {
      await show(<InterviewSetupScreen />);
      choose("Job role", "software_developer");
      choose("Company", "custom");
      choose("Company name", "Acme 9876543210");
      await start();
      expect(
        screen.getByText("Use a company name only, without personal names or numbers."),
      ).toBeInTheDocument();
      expect(posts("/interview/sessions")).toHaveLength(0);
    });

    it.each([
      "Customer support executive",
      "L2 support",
      "R&D engineer",
      "UI/UX designer",
      "C++ developer",
      "Sr. analyst",
    ])("lets the plain title %j through to the API", async (value) => {
      await show(<InterviewSetupScreen />);
      choose("Job role", "other");
      choose("Which role?", value);
      await start();
      expect(posts("/interview/sessions")[0]![1]).toMatchObject({
        body: { role: "other", role_other: value },
      });
    });

    it("shows the API's message for the company name on that field", async () => {
      routes[START] = () =>
        fail(422, "validation_error", {
          details: [
            {
              field: "company_name",
              message: "Use a company name only, without personal names or numbers.",
            },
          ],
        });
      await show(<InterviewSetupScreen />);
      choose("Job role", "software_developer");
      choose("Company", "custom");
      choose("Company name", "Ravi Traders");
      await start();
      expect(posts("/interview/sessions")).toHaveLength(1);
      expect(
        screen.getByText("Use a company name only, without personal names or numbers."),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Company name")).toHaveAttribute("aria-invalid", "true");
    });

    it("does not promise that a busy start used nothing up", async () => {
      routes[START] = () => fail(503, "ai_busy", { retryAfter: 5 });
      await show(<InterviewSetupScreen />);
      choose("Job role", "software_developer");
      await start();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("The AI coach is busy right now.");
      expect(alert).not.toHaveTextContent(/used up|unchanged|given back|refund/i);
    });
  });

  describe("in the middle of an interview", () => {
    beforeEach(() => {
      routes[SESSION] = () => ok(session());
    });
    const open = () => show(<InterviewSessionScreen sessionId="s1" />);
    const send = async () => {
      fireEvent.click(button("Send answer"));
      await settle();
    };

    it("daily_limit on an answer: says today's limit is reached, with nothing to retry", async () => {
      routes[ANSWERS] = () => fail(429, "daily_limit");
      await open();
      type("My answer");
      await send();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(
        "You have reached today's limit for AI practice. Come back tomorrow.",
      );
      expect(alert).not.toHaveTextContent("You have used today's practice sessions");
      expect(within(alert).queryByRole("button")).not.toBeInTheDocument();
      expect(answerBox()).toHaveValue("My answer");
    });

    it("daily_limit on finish: the same words", async () => {
      routes[SESSION] = () =>
        ok(
          session({
            student_turns: 1,
            turn_count: 3,
            next_turn: 2,
            turns: [
              turn(1, "interviewer", "Tell me about yourself."),
              turn(2, "student", "I am a student."),
              turn(3, "interviewer", "Why this role?"),
            ],
          }),
        );
      routes[FINISH] = () => fail(429, "daily_limit");
      await open();
      fireEvent.click(button("Finish and get feedback"));
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "You have reached today's limit for AI practice. Come back tomorrow.",
      );
    });

    it("service_busy: a wait and a retry of the same answer, like any busy answer", async () => {
      let busy = true;
      routes[ANSWERS] = () =>
        busy ? fail(503, "service_busy", { retryAfter: 4 }) : ok(answerOut());
      await open();
      type("Kept while busy");
      await send();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "WINGZHub is busy right now. Please wait a moment and try again.",
      );
      expect(button(/Try again/)).toBeDisabled();
      expect(button(/Try again/)).toHaveTextContent("Try again in 4 s");
      expect(answerBox()).toHaveValue("Kept while busy");
      await tick(4_000);
      busy = false;
      fireEvent.click(button("Try again"));
      await settle();
      expect(posts("/answers")).toHaveLength(2);
      expect(posts("/answers")[1]![1]).toMatchObject({
        body: { turn: 1, answer: "Kept while busy" },
      });
      expect(screen.getByText("Why this role?")).toBeInTheDocument();
    });

    it("puts the keyboard focus back in the answer box for the next question", async () => {
      routes[ANSWERS] = () => ok(answerOut());
      await open();
      type("A typed answer");
      const sendButton = button("Send answer");
      sendButton.focus();
      expect(sendButton).toHaveFocus();
      await send();
      expect(screen.getByText("Why this role?")).toBeInTheDocument();
      expect(answerBox()).toHaveFocus();
      expect(answerBox()).toHaveValue("");
    });

    it("sends one answer when Send is pressed twice in the same moment", async () => {
      routes[ANSWERS] = () => ok(answerOut());
      await open();
      type("Once only");
      const sendButton = button("Send answer");
      fireEvent.click(sendButton);
      fireEvent.click(sendButton);
      await settle();
      expect(posts("/answers")).toHaveLength(1);
    });
  });

  describe("extempore", () => {
    beforeEach(() => {
      routes[EXTEMPORE] = () => ok(started());
    });
    const open = () => show(<ExtemporeScreen />);
    const begin = async () => {
      fireEvent.click(button("Get my topic"));
      await settle();
    };
    const speechBox = () =>
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your speech" });

    it("a typed speech that is too short is asked to write more, not to say more", async () => {
      routes[SPEECH] = () => fail(422, "speech_too_short");
      await open();
      await begin();
      fireEvent.click(button("Start typing now"));
      fireEvent.change(speechBox(), { target: { value: "Too few words" } });
      await tick(8_000);
      fireEvent.click(button("Stop and review"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(
        "That was very short. Please write a little more so there is something to review.",
      );
      expect(alert).not.toHaveTextContent("say a little more");
    });

    it("a typed speech stopped at once is told to write more before anything is sent", async () => {
      await open();
      await begin();
      fireEvent.click(button("Start typing now"));
      fireEvent.click(button("Stop and review"));
      await settle();
      expect(
        screen.getByText(
          "That was very short. Please write a little more so there is something to review.",
        ),
      ).toBeInTheDocument();
      expect(button("Get feedback")).toBeDisabled();
    });

    it("daily_limit on the speech: says today's limit is reached", async () => {
      routes[SPEECH] = () => fail(429, "daily_limit");
      await open();
      await begin();
      fireEvent.click(button("Start typing now"));
      fireEvent.change(speechBox(), { target: { value: "Enough words to be sent for review" } });
      await tick(8_000);
      fireEvent.click(button("Stop and review"));
      await settle();
      fireEvent.click(button("Get feedback"));
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "You have reached today's limit for AI practice. Come back tomorrow.",
      );
    });

    describe("when the microphone never starts", () => {
      beforeEach(withMicrophone);
      const HINT = "No microphone yet? You can type instead.";

      const waitForMicrophone = async () => {
        await open();
        await begin();
        await tick(20_000);
        fireEvent.click(button("Start speaking now"));
        return FakeRecognition.last;
      };

      it("says nothing for the first seconds, then offers typing", async () => {
        await waitForMicrophone();
        expect(screen.getAllByText(/Waiting for your microphone/).length).toBeGreaterThan(0);
        await tick(MIC_HINT_MS - 500);
        expect(screen.queryByText(HINT)).not.toBeInTheDocument();
        await tick(500);
        expect(screen.getByText(HINT)).toBeInTheDocument();
        expect(button("Type instead")).toBeEnabled();
        // The speaking time has not started: nothing was lost by waiting.
        expect(timerText()).toBe("2:00");
      });

      it("Type instead starts the timer and a typed speech is sent as typed", async () => {
        routes[SPEECH] = () =>
          ok({
            session_id: "e1",
            status: "finished",
            topic: started().topic,
            feedback: extemporeFeedback(
              {},
              { typed: true, duration_seconds: null, words_per_minute: null, pace: null },
            ),
          });
        await waitForMicrophone();
        await tick(MIC_HINT_MS);
        fireEvent.click(button("Type instead"));
        await settle();
        expect(screen.queryByText(HINT)).not.toBeInTheDocument();
        expect(screen.getByText("Time to type")).toBeInTheDocument();
        fireEvent.change(speechBox(), {
          target: { value: "I could not use my microphone so I am typing this speech" },
        });
        await tick(10_000);
        fireEvent.click(button("Stop and review"));
        await settle();
        fireEvent.click(button("Get feedback"));
        await settle();
        expect(posts("/speech")[0]![1]).toMatchObject({
          body: {
            transcript: "I could not use my microphone so I am typing this speech",
            typed: true,
          },
        });
      });

      it("the hint never appears once the microphone has started", async () => {
        const mic = await waitForMicrophone();
        await tick(3_000);
        act(() => mic.onstart?.());
        await tick(MIC_HINT_MS * 2);
        expect(screen.queryByText(HINT)).not.toBeInTheDocument();
        expect(screen.getByText(/Listening\. What you say appears here\./)).toBeInTheDocument();
      });
    });
  });
});

describe("the landing page arrives with its first data from the server", () => {
  const history = {
    items: [
      {
        id: "s9",
        kind: "extempore",
        status: "finished",
        role: null,
        company_name: null,
        topic: "Remote work",
        turn_count: 2,
        student_turns: 1,
        started_at: "2026-12-22T10:00:00Z",
        finished_at: "2026-12-22T10:05:00Z",
      } as Schemas["SessionItem"],
    ],
    page: { total: 1, limit: 20, offset: 0 },
  };

  it("draws the tools and the history at once; only the status is asked again", async () => {
    let asked = 0;
    routes[STATUS] = () => {
      asked += 1;
      return ok(status());
    };
    // The app's own client: its "how long is data fresh" decides what is asked again.
    const client = makeQueryClient(() => undefined);
    render(
      <QueryClientProvider client={client}>
        <LandingScreen initial={{ status: status(), sessions: history }} />
      </QueryClientProvider>,
    );
    // In the first drawing, before any answer from the API.
    expect(screen.queryByRole("status", { name: "Loading AI practice" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start a mock interview" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Remote work/ })).toBeInTheDocument();
    await settle();
    // The API still has the last word on whether the tool is open.
    expect(asked).toBe(1);
    expect(gets("/ai/sessions")).toHaveLength(0);
  });

  it("the API's own answer replaces what the server sent: closed means coming soon", async () => {
    routes[STATUS] = () => ok(status({ available: false, feature_allowed: false }));
    await show(<LandingScreen initial={{ status: status(), sessions: history }} />);
    expect(screen.getByRole("heading", { name: "AI practice is coming soon" })).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("with nothing from the server the screen asks for both, as before", async () => {
    routes[SESSIONS] = () => ok(history);
    await show(<LandingScreen initial={{}} />);
    expect(gets("/ai/status")).toHaveLength(1);
    expect(gets("/ai/sessions")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Remote work/ })).toBeInTheDocument();
  });
});
