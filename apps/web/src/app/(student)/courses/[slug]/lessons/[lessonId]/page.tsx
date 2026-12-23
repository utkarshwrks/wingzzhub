import type { Metadata } from "next";

import { isUuid } from "@/features/home/access";
import { BackButton, PageProblem } from "@/features/home/locked";
import { early, load, notFoundError } from "@/features/home/server-load";
import { LessonView } from "@/features/learn/lesson-view";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Lesson" };

export default async function LessonPage({
  params,
}: {
  params: Promise<{ slug: string; lessonId: string }>;
}) {
  const { slug, lessonId } = await params;

  // Asked at the same time as "who is signed in", not after it. The lesson
  // says which course it belongs to, so the course is asked for by its id
  // straight away: no list of all courses is needed to find it.
  const loading = early(() =>
    load(async () => {
      if (!isUuid(lessonId)) throw notFoundError("Lesson not found.");
      const api = await serverApi();
      const lesson = await call(() =>
        api.GET("/api/v1/lessons/{lesson_id}", { params: { path: { lesson_id: lessonId } } }),
      );
      const course = await call(() =>
        api.GET("/api/v1/courses/{course_id}", {
          params: { path: { course_id: lesson.course_id } },
        }),
      );
      // A lesson opened under another course's address is a wrong link.
      if (course.slug !== slug) throw notFoundError("Lesson not found.");
      return { course, lesson };
    }),
  );
  const me = await requireMe();
  const loaded = await loading;

  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="lesson"
        lockedTitle="This lesson opens when WINGZ Academy enrols you"
        action={<BackButton href={`/courses/${slug}`} label="Back to the course" />}
      />
    );
  }

  return (
    <LessonView
      course={loaded.data.course}
      lesson={loaded.data.lesson}
      viewer={{ name: me.full_name, phone: me.phone }}
    />
  );
}
