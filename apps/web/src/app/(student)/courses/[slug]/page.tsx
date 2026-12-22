import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";
import { ApiError } from "@/lib/api/errors";
import { call, serverApi } from "@/lib/api/server";

export default async function CoursePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const api = await serverApi();

  const back = (
    <Button asChild variant="secondary">
      <Link href="/courses">
        <ArrowLeft aria-hidden="true" />
        All courses
      </Link>
    </Button>
  );

  let course;
  try {
    const courses = await call(() => api.GET("/api/v1/courses"));
    const match = courses.find((c) => c.slug === slug);
    if (!match) throw new ApiError(404, { code: "not_found", message: "Course not found." });
    course = await call(() =>
      api.GET("/api/v1/courses/{course_id}", { params: { path: { course_id: match.id } } }),
    );
  } catch (error) {
    // "Not found" and "not allowed" get their own screens; a failed load is
    // re-thrown to the error screen, which offers a retry.
    if (error instanceof ApiError && (error.kind === "forbidden" || error.kind === "not_found")) {
      return <LoadProblem kind={error.kind} what="course" action={back} />;
    }
    throw error;
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">
          <span aria-hidden="true">{course.icon} </span>
          {course.title}
        </h1>
        <p className="text-muted mt-1">{course.description}</p>
      </header>
      <ul className="grid gap-3 sm:grid-cols-2">
        {course.modules.map((module) => (
          <li
            key={module.id}
            className="border-border bg-surface shadow-card rounded-lg border p-4"
          >
            <p className="font-semibold">
              <span aria-hidden="true">{module.icon} </span>
              {module.title}
            </p>
            <p className="text-muted mt-1 text-sm">{module.description}</p>
            <p className="text-muted mt-2 text-sm">
              {module.lessons.length === 0
                ? "Lessons are being added."
                : `${module.lessons.length} lesson${module.lessons.length === 1 ? "" : "s"}`}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
