import { AppShell } from "@/components/shell/app-shell";
import { studentNav } from "@/components/shell/nav";
import { PageHeader } from "@/components/ui/page-header";
import { GdHome } from "@/features/gd/gd-home";
import { GdSessionView } from "@/features/gd/gd-session";
import { AttemptScreen } from "@/features/writing/attempt-screen";
import { PromptList } from "@/features/writing/prompt-list";
import type { components } from "@/lib/api/schema";

import { STUDENT } from "../fixtures";

type Schemas = components["schemas"];

/** Made-up data for the design preview. Never used by real pages. */
const id = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`;
const NOW = "2026-12-28T10:00:00Z";

const PROMPTS: Schemas["WritingPromptCard"][] = [
  {
    id: id(1),
    kind: "essay",
    title: "Should mobile phones be allowed in classrooms?",
    instructions: "Give your view with reasons and one example from your own school or college.",
    min_words: 150,
    max_words: 300,
    time_limit_minutes: 20,
    level: "intermediate",
    has_picture: false,
    attempt: null,
  },
  {
    id: id(2),
    kind: "essay",
    title: "A skill every graduate should learn",
    instructions: "Choose one skill and explain why it matters at work.",
    min_words: 120,
    max_words: 250,
    time_limit_minutes: null,
    level: "basic",
    has_picture: true,
    attempt: {
      id: id(3),
      status: "submitted",
      submitted_at: NOW,
      has_review: true,
      revision_id: null,
      revision_status: null,
    },
  },
];

const BODY =
  "Mobile phones is useful for students because they can search informations quickly. However many student use it for games during the class. I think phones should be allow only when teacher ask.";

const DETAIL: Schemas["WritingAttemptDetail"] = {
  attempt: {
    id: id(3),
    prompt_id: id(1),
    kind: "essay",
    status: "submitted",
    body: BODY,
    characters: [],
    action: "",
    word_count: 33,
    late: false,
    revision_of: null,
    picture_issued: false,
    clock: null,
    closes_at: null,
    started_at: NOW,
    saved_at: NOW,
    submitted_at: NOW,
    server_now: NOW,
  },
  prompt: {
    id: id(1),
    kind: "essay",
    title: PROMPTS[0]!.title,
    instructions: PROMPTS[0]!.instructions,
    min_words: 150,
    max_words: 300,
    time_limit_minutes: 20,
    level: "intermediate",
    has_picture: false,
  },
  model_answer:
    "Phones can help learning when teachers set clear rules. They also distract. A sensible policy allows them for set tasks only.",
  review: {
    scores: {
      content: { score: 4, comment: "You take a clear stand and give a reason." },
      structure: { score: 3, comment: "Add a short conclusion." },
      grammar: { score: 2, comment: "Watch subject and verb agreement." },
      vocabulary: { score: 3, comment: "Simple and clear; try one or two stronger words." },
    },
    strengths: ["A clear point of view from the first line.", "You consider the other side."],
    improvements: [
      {
        quote: "Mobile phones is useful",
        problem: "The subject is plural, so the verb must be plural.",
        better: "Mobile phones are useful",
      },
    ],
    vocabulary: [
      {
        word: "distraction",
        part_of_speech: "noun",
        meaning: "something that takes attention away from what you should be doing",
        why: "It names the problem with games in class in one word.",
      },
    ],
    summary: "A clear essay with a sensible view. Work on verb agreement next.",
    created_at: NOW,
  },
  revision_id: null,
  ai_review_available: true,
  min_review_words: 20,
};

const TOPICS: Schemas["BrainstormTopicPage"] = {
  items: [
    {
      id: id(10),
      title: "Is the gig economy good for India?",
      category: "Economy",
      background: "Short-term, task-based work found through apps.",
      this_week: true,
    },
    {
      id: id(11),
      title: "Should voting be compulsory?",
      category: "Society",
      background: "",
      this_week: false,
    },
  ],
  page: { total: 2, limit: 20, offset: 0 },
  sessions_this_week: 1,
  weekly_limit: 2,
  bot_available: true,
};

const SESSION: Schemas["GdSession"] = {
  id: id(20),
  topic_id: id(10),
  topic_title: TOPICS.items[0]!.title,
  created_at: NOW,
  max_turns: 3,
  can_continue: true,
  review_pending: false,
  turns: [
    {
      turn_no: 1,
      point:
        "I believe the gig economy is good for India because it gives flexible work to students. Over 50 million Indians already depend on it. However companies must give insurance.",
      created_at: NOW,
      reviewed_at: NOW,
      review: {
        kind: "full",
        validity: { score: 3, reasons: ["The link from flexibility to jobs is logical."] },
        effectiveness: { score: 4, reasons: ["A clear stand first.", "One side dominates."] },
        check_these: ["Over 50 million Indians already depend on it"],
        strengths: ["You take a clear stand.", "You name a safeguard."],
        missed_angles: [
          { side: "against", point: "Earnings can change from week to week." },
          { side: "other", point: "Platforms decide who gets work." },
        ],
        counter_arguments: ["Flexibility often means no guaranteed income."],
        opening_line: "The gig economy offers freedom, but freedom without security is fragile.",
        follow_up_question: "Who should pay for a gig worker's insurance, and why?",
        improved: [],
        still_missing: [],
        next_step: null,
      },
    },
  ],
};

export default function DesignWriting() {
  return (
    <AppShell
      nav={studentNav(STUDENT.features)}
      user={{ name: STUDENT.full_name, email: STUDENT.email }}
      homeHref="/design/home"
      navLabel="Sections"
    >
      <div className="flex flex-col gap-10">
        <section className="flex flex-col gap-5">
          <PageHeader
            title="Writing"
            description="Essays, stories and PPDT practice, with an AI review of what you write."
          />
          <PromptList kind="essay" prompts={PROMPTS} />
          <AttemptScreen detail={DETAIL} />
        </section>
        <section className="flex flex-col gap-5" aria-labelledby="design-gd">
          <h2 id="design-gd" className="text-xl font-semibold">
            GD brainstorming
          </h2>
          <GdHome page={TOPICS} initialTopic={id(10)} />
          <GdSessionView session={SESSION} />
        </section>
      </div>
    </AppShell>
  );
}
