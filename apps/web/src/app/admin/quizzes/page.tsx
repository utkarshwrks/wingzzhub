import type { Metadata } from "next";

import { isUuid } from "@/features/admin/content/shared/format";
import { isQuizState } from "@/features/admin/quizzes/data";
import { QuizzesScreen } from "@/features/admin/quizzes/quizzes-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Quizzes" };

export default async function QuizzesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; state?: string; course?: string; page?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) || undefined : undefined;
  const state =
    typeof params.state === "string" && isQuizState(params.state) ? params.state : undefined;
  const courseId =
    typeof params.course === "string" && isUuid(params.course) ? params.course : undefined;
  const page = Math.max(1, Math.min(4000, Number.parseInt(String(params.page ?? "1"), 10) || 1));
  // Keyed by the filters: a new search starts from a clean form.
  return (
    <QuizzesScreen
      key={`${q ?? ""}|${state ?? ""}|${courseId ?? ""}`}
      filters={{ q, state, courseId, page }}
    />
  );
}
