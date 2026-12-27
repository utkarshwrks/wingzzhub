import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_NAV, TRAINER_NAV } from "@/components/shell/nav";
import { ToastProvider } from "@/components/ui/toast";
import { AiHealthScreen, usageShare } from "@/features/admin/ai/ai-health-screen";
import { actionLabel, entityLabel } from "@/features/admin/audit/labels";
import { SETTING_TITLES } from "@/features/admin/settings/validation";
import {
  PICTURE_MAX_BYTES,
  PICTURE_RIGHTS,
  pictureProblem,
  promptBody,
  promptDefaults,
  promptSchema,
} from "@/features/admin/weekly/writing-forms";
import { WritingScreen } from "@/features/admin/weekly/writing-screen";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  api: {
    GET: (...args: unknown[]) => mocks.get(...args),
    POST: (...args: unknown[]) => mocks.post(...args),
    PATCH: (...args: unknown[]) => mocks.patch(...args),
  },
  unwrap: (request: Promise<unknown>) => request,
}));

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.patch.mockReset();
});

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

const messages = (input: unknown) =>
  promptSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

const prompt = (
  over: Partial<Schemas["StaffWritingPrompt"]> = {},
): Schemas["StaffWritingPrompt"] => ({
  id: "p-1",
  kind: "essay",
  title: "Phones in class",
  instructions: "Should phones be allowed?",
  min_words: 150,
  max_words: 300,
  time_limit_minutes: 20,
  level: "basic",
  is_published: false,
  has_picture: false,
  picture_name: null,
  reviewer_notes: "Look for a clear stand.",
  model_answer: "",
  attempts: 4,
  submitted: 3,
  reviews: 2,
  average_score: 3.5,
  created_at: "2026-12-28T10:00:00Z",
  updated_at: "2026-12-28T10:00:00Z",
  ...over,
});

describe("writing prompt form", () => {
  const good = promptDefaults(prompt());

  it("accepts a complete prompt and turns it into the request body", () => {
    expect(messages(good)).toEqual([]);
    expect(promptBody(good)).toEqual({
      kind: "essay",
      title: "Phones in class",
      instructions: "Should phones be allowed?",
      min_words: 150,
      max_words: 300,
      time_limit_minutes: 20,
      level: "basic",
      reviewer_notes: "Look for a clear stand.",
      model_answer: "",
    });
    expect(promptBody({ ...good, time_limit: "" }).time_limit_minutes).toBeNull();
  });

  it("refuses a range the wrong way round, a bad time limit and a missing title", () => {
    expect(messages({ ...good, min_words: "400", max_words: "300" })).toEqual([
      "The most words cannot be fewer than the fewest.",
    ]);
    expect(messages({ ...good, time_limit: "0" })).toHaveLength(1);
    expect(messages({ ...good, time_limit: "ten" })).toHaveLength(1);
    expect(messages({ ...good, title: " " })).toEqual(["Enter a title."]);
    expect(messages({ ...good, min_words: "1.5" })).toHaveLength(1);
  });

  it("makes the reviewer notes compulsory for a PPDT, which carries no time limit", () => {
    const ppdt = { ...good, kind: "ppdt" as const };
    expect(messages({ ...ppdt, reviewer_notes: "" })).toEqual([
      "Describe the picture: the AI never sees it and relies on these notes.",
    ]);
    expect(promptBody(ppdt).time_limit_minutes).toBeNull();
  });

  it("takes JPEG, PNG or WebP up to 1 MB and says the rights line", () => {
    expect(pictureProblem({ type: "image/png", size: 1000 })).toBeNull();
    expect(pictureProblem({ type: "image/webp", size: PICTURE_MAX_BYTES })).toBeNull();
    expect(pictureProblem({ type: "image/png", size: PICTURE_MAX_BYTES + 1 })).toMatch(/1 MB/);
    for (const type of ["image/gif", "image/svg+xml", "application/pdf", ""]) {
      expect(pictureProblem({ type, size: 10 })).toMatch(/JPEG, PNG or WebP/);
    }
    expect(PICTURE_RIGHTS).toBe("Upload only pictures the academy has the right to use.");
  });
});

describe("WritingScreen", () => {
  it("shows counts and averages, never student text, and the rights line by the upload", async () => {
    mocks.get.mockResolvedValue({
      items: [
        prompt(),
        prompt({ id: "p-2", kind: "ppdt", title: "Picture 1", reviewer_notes: "" }),
      ],
      page: { total: 2, limit: 25, offset: 0 },
    });
    render(wrap(<WritingScreen canDelete={false} />));
    expect(await screen.findByText("Phones in class")).toBeTruthy();
    expect(
      screen.getAllByText(/4 started · 3 submitted · 2 AI reviews · average score 3.5 \/ 5/),
    ).toHaveLength(2);
    expect(screen.getAllByText(new RegExp(PICTURE_RIGHTS))).toHaveLength(2);
    expect(screen.getByText("No picture yet. A PPDT needs one.")).toBeTruthy();
    expect(screen.getByText("No reviewer notes")).toBeTruthy();
    // Trainers cannot delete.
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(screen.getByLabelText("Picture for Phones in class").getAttribute("accept")).toBe(
      "image/jpeg,image/png,image/webp",
    );
  });

  it("publishes through the API and offers delete to admins", async () => {
    mocks.get.mockResolvedValue({ items: [prompt()], page: { total: 1, limit: 25, offset: 0 } });
    mocks.patch.mockResolvedValue(prompt({ is_published: true }));
    render(wrap(<WritingScreen canDelete />));
    expect(await screen.findByRole("button", { name: "Delete Phones in class" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Publish/ }));
    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith("/api/v1/staff/writing/prompts/{prompt_id}", {
        params: { path: { prompt_id: "p-1" } },
        body: { is_published: true },
      }),
    );
  });
});

describe("AI health", () => {
  const health = (over: Partial<Schemas["AiHealth"]> = {}): Schemas["AiHealth"] => ({
    today: "2026-12-28",
    text_configured: true,
    text_providers: ["groq"],
    embedding_provider: null,
    worker_configured: false,
    embedding: null,
    queue: { pending: 3, running: 0, failed: 1, oldest_pending_at: "2026-12-28T09:00:00Z" },
    chunks: { total: 40, with_vector: 0, sources: 22 },
    failed_jobs: [
      {
        id: "job-1",
        source_type: "gd_topic",
        source_id: "t-1",
        attempts: 5,
        last_error: "AiRateLimited",
        updated_at: "2026-12-28T09:30:00Z",
      },
    ],
    usage: [
      { feature: "writing_review", used: 30, cap: 30, per_student: 2 },
      { feature: "gd_review", used: 3, cap: 30, per_student: 6 },
      { feature: "embedding", used: 0, cap: 1000, per_student: 20 },
    ],
    providers: [{ provider: "groq", model: "llama", requests: 33 }],
    calls_24h: [{ feature: "writing_review", outcome: "ok", calls: 30, average_ms: 2100 }],
    ...over,
  });

  it("works out the share of a cap without dividing by zero", () => {
    expect(usageShare(3, 30)).toBe(10);
    expect(usageShare(45, 30)).toBe(100);
    expect(usageShare(0, 0)).toBe(0);
    expect(usageShare(1, 0)).toBe(100);
  });

  it("shows the queue, failures with a retry, and today's use against the caps", async () => {
    mocks.get.mockResolvedValue(health());
    mocks.post.mockResolvedValue(undefined);
    render(wrap(<AiHealthScreen />));
    expect(await screen.findByText("Writing reviews")).toBeTruthy();
    expect(screen.getByText("Cap reached for today")).toBeTruthy();
    expect(
      screen
        .getByRole("progressbar", { name: /GD bot replies: 10%/ })
        .getAttribute("aria-valuenow"),
    ).toBe("10");
    expect(screen.getByText(/Search uses matching words only/)).toBeTruthy();
    expect(screen.getByText(/5 tries/)).toBeTruthy();
    expect(screen.getByText(/AiRateLimited/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Retry indexing this GD topic/ }));
    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/ai/index-jobs/{job_id}/retry", {
        params: { path: { job_id: "job-1" } },
      }),
    );
  });

  it("says so when nothing has failed", async () => {
    mocks.get.mockResolvedValue(
      health({
        failed_jobs: [],
        queue: { pending: 0, running: 0, failed: 0, oldest_pending_at: null },
      }),
    );
    render(wrap(<AiHealthScreen />));
    expect(await screen.findByText("Nothing has failed.")).toBeTruthy();
  });
});

describe("wiring", () => {
  it("puts writing prompts in both staff menus and AI health in the admin menu only", () => {
    expect(ADMIN_NAV.map((item) => item.href)).toEqual(
      expect.arrayContaining(["/admin/writing", "/admin/ai"]),
    );
    const trainer = TRAINER_NAV.map((item) => item.href);
    expect(trainer).toContain("/admin/writing");
    expect(trainer).not.toContain("/admin/ai");
  });

  it("names the new settings, actions and things in plain words", () => {
    for (const key of [
      "ai_cap_writing_review_student",
      "ai_cap_writing_review_academy",
      "ai_cap_gd_review_student",
      "ai_cap_gd_review_academy",
      "ai_cap_embedding_student",
      "ai_cap_embedding_academy",
      "ai_index_max_attempts",
      "writing_review_min_words",
      "gd_sessions_per_week",
    ]) {
      expect(SETTING_TITLES[key], key).toBeTruthy();
      expect(SETTING_TITLES[key], key).not.toMatch(/_/);
    }
    expect(actionLabel("writing_prompt.picture_attached")).toBe(
      "Attached a picture to a writing prompt",
    );
    expect(actionLabel("ai_index.job_retried")).toBe("Retried a failed search index job");
    expect(entityLabel("writing_prompt")).toBe("Writing prompt");
    expect(entityLabel("ai_index_job")).toBe("Search index job");
  });
});
