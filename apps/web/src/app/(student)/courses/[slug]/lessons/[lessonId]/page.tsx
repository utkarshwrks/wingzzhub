import type { Metadata } from "next";

import { isUuid } from "@/features/home/access";
import { BackButton, PageProblem } from "@/features/home/locked";
import { load, notFoundError } from "@/features/home/server-load";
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
  const [me, api] = await Promise.all([requireMe(), serverApi()]);

  const loaded = await load(async () => {
    if (!isUuid(lessonId)) throw notFoundError("Lesson not found.");
    const courses = await call(() => api.GET("/api/v1/courses"));
    const match = courses.find((c) => c.slug === slug);
    if (!match) throw notFoundError("Course not found.");
    const [course, lesson] = await Promise.all([
      call(() =>
        api.GET("/api/v1/courses/{course_id}", { params: { path: { course_id: match.id } } }),
      ),
      call(() =>
        api.GET("/api/v1/lessons/{lesson_id}", { params: { path: { lesson_id: lessonId } } }),
      ),
    ]);
    // A lesson opened under another course's address is a wrong link.
    if (lesson.course_id !== course.id) throw notFoundError("Lesson not found.");
    return { course, lesson };
  });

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
