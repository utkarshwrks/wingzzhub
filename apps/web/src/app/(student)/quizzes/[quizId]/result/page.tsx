import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { QueryProvider } from "@/app/providers";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { LEVEL_LABEL } from "@/features/home/format";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { findQuiz } from "@/features/quiz/find-quiz";
import { QuizResult } from "@/features/quiz/quiz-result";
import { serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Quiz result" };

export default async function QuizResultPage({ params }: { params: Promise<{ quizId: string }> }) {
  const [me, { quizId }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "quiz");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => findQuiz(api, quizId));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="quiz"
        lockedTitle="Quizzes are for enrolled students"
        action={<BackButton href="/quizzes" label="All quizzes" />}
      />
    );
  }

  const quiz = loaded.data;
  // No attempt, or one still running: the quiz page knows what to show.
  if (!quiz.attempt_id || quiz.status === "in_progress") redirect(`/quizzes/${quiz.id}`);

  const leaderboard = me.features.find((f) => f.key === "leaderboard");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={quiz.title}
        description={`${quiz.course_title}${quiz.level ? ` · ${LEVEL_LABEL[quiz.level]}` : ""}`}
        back={{ href: "/quizzes", label: "All quizzes" }}
        actions={
          leaderboard?.allowed && leaderboard.mode !== "coming_soon" ? (
            <Button asChild variant="secondary">
              <Link href={`/leaderboard?quiz=${quiz.id}`}>Leaderboard</Link>
            </Button>
          ) : undefined
        }
      />
      <QueryProvider>
        <QuizResult attemptId={quiz.attempt_id} />
      </QueryProvider>
    </div>
  );
}
