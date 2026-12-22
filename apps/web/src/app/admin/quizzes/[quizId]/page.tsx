import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { isUuid } from "@/features/admin/content/shared/format";
import { QuizScreen, type QuizTab } from "@/features/admin/quizzes/quiz-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Quiz" };

const TABS: QuizTab[] = ["questions", "paste", "results"];

export default async function QuizPage({
  params,
  searchParams,
}: {
  params: Promise<{ quizId: string }>;
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  await requireAdmin();
  const [{ quizId }, query] = await Promise.all([params, searchParams]);
  if (!isUuid(quizId)) notFound();
  const tab = TABS.find((candidate) => candidate === query.tab) ?? "questions";
  const page = Math.max(1, Math.min(2000, Number.parseInt(String(query.page ?? "1"), 10) || 1));
  return <QuizScreen quizId={quizId} tab={tab} page={page} />;
}
