import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { BackButton, PageProblem } from "@/features/home/locked";
import { load, notFoundError } from "@/features/home/server-load";
import { chooseLevel, CourseOutlineView } from "@/features/learn/course-outline";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Course" };

export default async function CoursePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ level?: string | string[] }>;
}) {
  const [{ slug }, { level: asked }] = await Promise.all([params, searchParams]);
  const api = await serverApi();

  const loaded = await load(async () => {
    const courses = await call(() => api.GET("/api/v1/courses"));
    const match = courses.find((c) => c.slug === slug);
    if (!match) throw notFoundError("Course not found.");
    return call(() =>
      api.GET("/api/v1/courses/{course_id}", { params: { path: { course_id: match.id } } }),
    );
  });

  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="course"
        lockedTitle="This course opens when WINGZ Academy enrols you"
        action={<BackButton href="/courses" label="All courses" />}
      />
    );
  }

  const course = loaded.data;
  const level = chooseLevel(course, typeof asked === "string" ? asked : undefined);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={course.title}
        description={course.description}
        back={{ href: "/courses", label: "All courses" }}
      />
      <CourseOutlineView course={course} level={level} />
    </div>
  );
}
