import { CalendarClock, Clock } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { QueryProvider } from "@/app/providers";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/state";
import { formatDateTime, LEVEL_LABEL } from "@/features/home/format";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { findQuiz } from "@/features/quiz/find-quiz";
import { QuizSession } from "@/features/quiz/quiz-session";
import { serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Quiz" };

export default async function QuizPage({ params }: { params: Promise<{ quizId: string }> }) {
  const [me, { quizId }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "quiz");
  if (gate) return gate;

  const back = <BackButton href="/quizzes" label="All quizzes" />;
  const api = await serverApi();
  const loaded = await load(() => findQuiz(api, quizId));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="quiz"
        lockedTitle="Quizzes are for enrolled students"
        action={back}
      />
    );
  }

  const quiz = loaded.data;
  if (quiz.status === "submitted" || quiz.status === "time_over") {
    redirect(`/quizzes/${quiz.id}/result`);
  }

  const header = (
    <PageHeader
      title={quiz.title}
      description={`${quiz.course_title}${quiz.level ? ` · ${LEVEL_LABEL[quiz.level]}` : ""}`}
      back={{ href: "/quizzes", label: "All quizzes" }}
    />
  );

  if (quiz.status === "upcoming") {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <EmptyState
          icon={<CalendarClock aria-hidden="true" />}
          title="This quiz has not opened yet"
          description={`It opens on ${formatDateTime(quiz.starts_at)} and closes on ${formatDateTime(quiz.ends_at)}.`}
        />
      </div>
    );
  }
  if (quiz.status === "closed") {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <EmptyState
          icon={<Clock aria-hidden="true" />}
          title="This quiz has closed"
          description={`It closed on ${formatDateTime(quiz.ends_at)}, before you started it.`}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}
      <QueryProvider>
        <QuizSession
          quiz={{
            id: quiz.id,
            title: quiz.title,
            durationMinutes: quiz.duration_minutes,
            questionCount: quiz.question_count,
            endsAt: quiz.ends_at,
            resume: quiz.status === "in_progress",
          }}
        />
      </QueryProvider>
    </div>
  );
}
