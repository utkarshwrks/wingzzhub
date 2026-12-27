import { AppShell } from "@/components/shell/app-shell";
import { studentNav } from "@/components/shell/nav";
import { PageHeader } from "@/components/ui/page-header";
import { FunFactGame } from "@/features/fun-fact/fun-fact-game";
import type { FunFactHome } from "@/features/fun-fact/games";
import { NoticeBoardView } from "@/features/notice-board/notice-board-view";
import type { components } from "@/lib/api/schema";

import { STUDENT } from "../fixtures";

/** Made-up data for the design preview. Never used by real pages. */
const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

const BOARD: components["schemas"]["NoticeBoard"] = {
  current_week: "2026-12-21",
  week_start: "2026-12-21",
  weeks: ["2026-12-21", "2026-12-14", "2026-12-07"],
  weeks_total: 3,
  board: {
    gd_topics: [
      {
        id: id(1),
        title: "Is remote work good for people starting their careers?",
        category: "Workplace",
      },
      { id: id(2), title: "Cashless economy: convenience or risk?", category: "Economy" },
    ],
    rc_sets: [
      {
        id: id(3),
        title: "A library that stays open late",
        level: "basic",
        track: "general",
        question_count: 5,
        time_limit_minutes: 10,
        best_percent: 80,
      },
      {
        id: id(4),
        title: "Thinking in a second language",
        level: "intermediate",
        track: "general",
        question_count: 4,
        time_limit_minutes: null,
        best_percent: null,
      },
    ],
    words: [
      ["candid", "adjective", "honest and direct", "She gave a candid answer.", "basic"],
      [
        "concise",
        "adjective",
        "giving a lot of information in few words",
        "A concise summary fits in three lines.",
        "intermediate",
      ],
      [
        "mitigate",
        "verb",
        "to make something less harmful",
        "Backups mitigate the risk of losing data.",
        "advanced",
      ],
    ].map(([word, part_of_speech, meaning, example, level], index) => ({
      id: id(10 + index),
      word: word!,
      part_of_speech: part_of_speech!,
      meaning: meaning!,
      example: example!,
      level: level as "basic" | "intermediate" | "advanced",
    })),
  },
};

const GAMES: FunFactHome = {
  today: "2026-12-22",
  week_start: "2026-12-21",
  has_week_words: true,
  rounds_today: 2,
  rounds_limit: 30,
  rounds_left: 28,
  point_rounds_left: 3,
  points_today: 14,
  points_week: 31,
  points_total: 126,
  streak: 4,
  best: { meaning_match: 9, fill_blank: 7 },
  open_round: null,
  games: [
    { game: "meaning_match", words: 80, week_words: 14, can_play: true, can_play_week: true },
    { game: "fill_blank", words: 80, week_words: 14, can_play: true, can_play_week: true },
    { game: "scramble", words: 3, week_words: 0, can_play: false, can_play_week: false },
  ],
  leaderboard: [
    { rank: 1, display_name: "Rohan M.", points: 44, is_me: false },
    { rank: 2, display_name: "Asha V.", points: 31, is_me: true },
    { rank: 3, display_name: "Neha K.", points: 27, is_me: false },
  ],
};

export default function DesignWeekly() {
  return (
    <AppShell
      nav={studentNav(STUDENT.features)}
      user={{ name: STUDENT.full_name, email: STUDENT.email }}
      homeHref="/design/home"
      navLabel="Sections"
    >
      <div className="flex flex-col gap-8">
        <section className="flex flex-col gap-5">
          <PageHeader title="Notice board" description="Topics of the week from your trainers." />
          <NoticeBoardView data={BOARD} />
        </section>
        <section className="flex flex-col gap-5" aria-labelledby="design-fun-fact">
          <h2 id="design-fun-fact" className="text-xl font-semibold">
            Fun Fact
          </h2>
          <FunFactGame home={GAMES} initialMode="all" />
        </section>
      </div>
    </AppShell>
  );
}
