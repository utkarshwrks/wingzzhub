import { CircleCheck, CircleDashed, CircleDot } from "lucide-react";
import Link from "next/link";

import { Progress } from "@/components/ui/progress";
import { LinkTabs } from "@/components/ui/tabs";
import type { components } from "@/lib/api/schema";

import { LEVELS, LEVEL_LABEL, formatDuration, plural, type Level } from "../home/format";

type CourseOutline = components["schemas"]["CourseOutline"];
type ModuleOutline = components["schemas"]["ModuleOutline"];
type LessonLink = components["schemas"]["LessonLink"];

export function isLevel(value: string | undefined): value is Level {
  return LEVELS.includes(value as Level);
}

function levelTotal(course: CourseOutline, level: Level): number {
  return course.modules.reduce(
    (sum, m) => sum + (m.levels.find((l) => l.level === level)?.total_lessons ?? 0),
    0,
  );
}

/** The level to open first: the one asked for, else the first that has lessons. */
export function chooseLevel(course: CourseOutline, asked: string | undefined): Level {
  if (isLevel(asked)) return asked;
  return LEVELS.find((level) => levelTotal(course, level) > 0) ?? "basic";
}

export function lessonHref(slug: string, lessonId: string): string {
  return `/courses/${slug}/lessons/${lessonId}`;
}

function LessonRow({ slug, lesson }: { slug: string; lesson: LessonLink }) {
  const Icon = lesson.completed ? CircleCheck : lesson.started ? CircleDot : CircleDashed;
  const state = lesson.completed ? "Completed" : lesson.started ? "Started" : "Not started";
  return (
    <li>
      <Link
        href={lessonHref(slug, lesson.id)}
        className="hover:bg-surface-2 flex min-h-14 items-start gap-3 px-4 py-3"
      >
        <Icon
          className={`mt-0.5 size-5 shrink-0 ${lesson.completed ? "text-success" : "text-muted"}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words">{lesson.title}</span>
          {lesson.summary ? (
            <span className="text-muted block text-sm break-words">{lesson.summary}</span>
          ) : null}
        </span>
        <span className="text-muted shrink-0 text-sm">
          {lesson.duration_seconds ? formatDuration(lesson.duration_seconds) : null}
          <span className="sr-only"> {state}</span>
        </span>
      </Link>
    </li>
  );
}

function ModuleSection({
  slug,
  module,
  level,
}: {
  slug: string;
  module: ModuleOutline;
  level: Level;
}) {
  const lessons = module.lessons.filter((l) => l.level === level);
  const counts = module.levels.find((l) => l.level === level);
  const headingId = `module-${module.id}`;
  return (
    <section
      aria-labelledby={headingId}
      className="border-border bg-surface shadow-card overflow-hidden rounded-lg border"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 p-4">
        <div className="min-w-0">
          <h2 id={headingId} className="font-semibold">
            <span aria-hidden="true">{module.icon} </span>
            {module.title}
          </h2>
          {module.description ? (
            <p className="text-muted mt-0.5 text-sm">{module.description}</p>
          ) : null}
        </div>
        {counts && counts.total_lessons > 0 ? (
          <p className="text-muted shrink-0 text-sm">
            {counts.completed_lessons} of {counts.total_lessons} done
          </p>
        ) : null}
      </div>
      {lessons.length === 0 ? (
        <p className="text-muted border-border border-t px-4 py-3 text-sm">
          No {LEVEL_LABEL[level].toLowerCase()} lessons here yet.
        </p>
      ) : (
        <ol className="divide-border border-border divide-y border-t">
          {lessons.map((lesson) => (
            <LessonRow key={lesson.id} slug={slug} lesson={lesson} />
          ))}
        </ol>
      )}
    </section>
  );
}

/** A course's topics and lessons for one level, with the student's ticks. */
export function CourseOutlineView({ course, level }: { course: CourseOutline; level: Level }) {
  const base = `/courses/${course.slug}`;
  const { progress } = course;
  return (
    <div className="flex flex-col gap-5">
      {progress.total_lessons > 0 ? (
        <div>
          <Progress value={progress.percent} label="Course completed" />
          <p className="text-muted mt-1.5 text-sm">
            {progress.completed_lessons} of {plural(progress.total_lessons, "lesson")} done ·{" "}
            {progress.percent}% complete
          </p>
        </div>
      ) : null}

      <LinkTabs
        label="Levels"
        current={`${base}?level=${level}`}
        tabs={LEVELS.map((l) => ({
          href: `${base}?level=${l}`,
          label: LEVEL_LABEL[l],
          count: levelTotal(course, l),
        }))}
      />

      {course.modules.length === 0 ? (
        <p className="text-muted py-6 text-center">Topics are being added to this course.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {course.modules.map((module) => (
            <ModuleSection key={module.id} slug={course.slug} module={module} level={level} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The lessons before and after one lesson, in course order, within its level. */
export function lessonNeighbours(
  course: CourseOutline,
  lessonId: string,
): { previous: LessonLink | null; next: LessonLink | null; moduleTitle: string | null } {
  const current = course.modules.flatMap((m) => m.lessons).find((l) => l.id === lessonId);
  if (!current) return { previous: null, next: null, moduleTitle: null };
  const ordered = course.modules.flatMap((m) => m.lessons.filter((l) => l.level === current.level));
  const index = ordered.findIndex((l) => l.id === lessonId);
  const owner = course.modules.find((m) => m.lessons.some((l) => l.id === lessonId));
  return {
    previous: ordered[index - 1] ?? null,
    next: ordered[index + 1] ?? null,
    moduleTitle: owner?.title ?? null,
  };
}
