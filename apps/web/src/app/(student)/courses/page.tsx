import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { CourseList } from "@/features/learn/course-list";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Courses" };

export default async function CoursesPage() {
  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/courses")));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="course list"
        lockedTitle="Courses open when WINGZ Academy enrols you"
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Courses" description="Courses open when WINGZ Academy enrols you." />
      <CourseList courses={loaded.data} />
    </div>
  );
}
