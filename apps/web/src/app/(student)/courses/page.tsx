import { ChevronRight, Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Courses" };

export default async function CoursesPage() {
  const api = await serverApi();
  const courses = await call(() => api.GET("/api/v1/courses"));

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">Courses</h1>
        <p className="text-muted mt-1">Courses open when WINGZ Academy enrols you.</p>
      </header>
      <ul className="grid gap-3 sm:grid-cols-2">
        {courses.map((course) => {
          const inner = (
            <>
              <span
                aria-hidden="true"
                className="bg-surface-2 flex size-12 shrink-0 items-center justify-center rounded-md text-2xl"
              >
                {course.icon ?? "📘"}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{course.title}</span>
                <span className="text-muted block text-sm">{course.description}</span>
                <span className="mt-2 flex items-center gap-2">
                  <Badge>{course.module_count} topics</Badge>
                  {course.has_access ? <Badge tone="success">Enrolled</Badge> : null}
                </span>
              </span>
              {course.has_access ? (
                <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
              ) : (
                <Lock className="text-muted size-5 shrink-0" aria-label="Not enrolled" />
              )}
            </>
          );
          const classes =
            "flex h-full items-start gap-4 rounded-lg border border-border bg-surface p-4";
          return (
            <li key={course.id}>
              {course.has_access ? (
                <Link
                  href={`/courses/${course.slug}`}
                  className={`${classes} shadow-card hover:border-border-strong`}
                >
                  {inner}
                </Link>
              ) : (
                <div className={classes}>{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
