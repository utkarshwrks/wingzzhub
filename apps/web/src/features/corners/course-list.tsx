import { GraduationCap } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";

import { plural } from "../home/format";

interface CornerCourse {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon?: string | null;
  has_access: boolean;
  lesson_count: number;
}

/** The courses an admin has put in a corner. Only enrolment opens one. */
export function CornerCourses({ courses, heading }: { courses: CornerCourse[]; heading: string }) {
  if (courses.length === 0) return null;
  return (
    <section aria-labelledby="corner-courses">
      <h2 id="corner-courses" className="mb-2 text-lg font-semibold">
        {heading}
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {courses.map((course) => {
          const body = (
            <>
              <span className="flex items-center gap-2 font-semibold">
                <span aria-hidden="true">
                  {course.icon ?? <GraduationCap className="text-muted size-5" />}
                </span>
                <span className="min-w-0 break-words">{course.title}</span>
              </span>
              {course.description ? (
                <span className="text-muted mt-1 line-clamp-2 block text-sm break-words">
                  {course.description}
                </span>
              ) : null}
              <span className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted">{plural(course.lesson_count, "lesson")}</span>
                {course.has_access ? (
                  <Badge tone="success">Your course</Badge>
                ) : (
                  <Badge>Contact WINGZ Academy to enrol</Badge>
                )}
              </span>
            </>
          );
          return (
            <li key={course.id}>
              {course.has_access ? (
                <Link
                  href={`/courses/${course.slug}`}
                  className="border-border bg-surface hover:border-border-strong block rounded-lg border p-4"
                >
                  {body}
                </Link>
              ) : (
                <div className="border-border bg-surface rounded-lg border p-4">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
