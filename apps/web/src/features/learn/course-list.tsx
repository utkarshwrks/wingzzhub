import { ChevronRight, GraduationCap, Lock } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { EmptyState } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";

import { plural } from "../home/format";

type CourseCard = components["schemas"]["CourseCard"];

function CourseProgress({ course }: { course: CourseCard }) {
  if (course.total_lessons === null || course.progress_percent === null) return null;
  if (course.total_lessons === 0) {
    return <span className="text-muted mt-3 block text-sm">Lessons are being added.</span>;
  }
  return (
    <span className="mt-3 block">
      <Progress value={course.progress_percent} label={`${course.title}: lessons completed`} />
      <span className="text-muted mt-1.5 block text-sm">
        {course.completed_lessons ?? 0} of {plural(course.total_lessons, "lesson")} done ·{" "}
        {course.progress_percent}%
      </span>
    </span>
  );
}

/** Course cards. Open courses are links with progress; the rest say how to get in. */
export function CourseList({ courses }: { courses: CourseCard[] }) {
  if (courses.length === 0) {
    return (
      <EmptyState
        icon={<GraduationCap aria-hidden="true" />}
        title="No courses yet"
        description="Courses will appear here when WINGZ Academy publishes them."
      />
    );
  }
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
              <span className="mt-2 flex flex-wrap items-center gap-2">
                <Badge>{plural(course.module_count, "topic")}</Badge>
                {course.has_access ? (
                  <Badge tone="success">Enrolled</Badge>
                ) : (
                  <Badge>
                    <Lock aria-hidden="true" />
                    Ask the academy to enrol
                  </Badge>
                )}
              </span>
              {course.has_access ? <CourseProgress course={course} /> : null}
            </span>
            {course.has_access ? (
              <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
            ) : null}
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
              <div className={`${classes} bg-transparent`}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
