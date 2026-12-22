import "server-only";

import type { components } from "@/lib/api/schema";
import { call, type serverApi } from "@/lib/api/server";

import { isUuid } from "../home/access";
import { notFoundError } from "../home/server-load";

type QuizListItem = components["schemas"]["QuizListItem"];
type Api = Awaited<ReturnType<typeof serverApi>>;

/**
 * One quiz as the list describes it (status, attempt id), without starting it.
 * The API has no single-quiz read for students, so this looks through the
 * caller's list, newest first, a page at a time.
 */
export async function findQuiz(api: Api, quizId: string): Promise<QuizListItem> {
  if (!isUuid(quizId)) throw notFoundError("Quiz not found.");
  const limit = 100;
  for (let offset = 0; offset < 500; offset += limit) {
    const page = await call(() =>
      api.GET("/api/v1/quizzes", { params: { query: { limit, offset } } }),
    );
    const match = page.items.find((q) => q.id === quizId);
    if (match) return match;
    if (offset + limit >= page.page.total) break;
  }
  throw notFoundError("Quiz not found.");
}
