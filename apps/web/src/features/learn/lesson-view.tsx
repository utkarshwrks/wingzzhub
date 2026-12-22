import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import type { components } from "@/lib/api/schema";

import { LEVEL_LABEL } from "../home/format";

import { lessonHref, lessonNeighbours } from "./course-outline";
import { LessonAssets } from "./lesson-assets";
import { LessonProgress } from "./lesson-progress";
import type { Viewer } from "./media-player";

type CourseOutline = components["schemas"]["CourseOutline"];
type LessonDetail = components["schemas"]["LessonDetail"];
type LessonLink = components["schemas"]["LessonLink"];

function NeighbourLink({
  slug,
  lesson,
  direction,
}: {
  slug: string;
  lesson: LessonLink | null;
  direction: "previous" | "next";
}) {
  if (!lesson) return <span className="hidden sm:block" />;
  const next = direction === "next";
  return (
    <Link
      href={lessonHref(slug, lesson.id)}
      rel={next ? "next" : "prev"}
      className={`border-border bg-surface hover:border-border-strong flex min-h-14 min-w-0 items-center gap-3 rounded-lg border p-3 ${next ? "justify-end text-right" : ""}`}
    >
      {next ? null : <ArrowLeft className="text-muted size-5 shrink-0" aria-hidden="true" />}
      <span className="min-w-0">
        <span className="text-muted block text-xs font-semibold">
          {next ? "Next lesson" : "Previous lesson"}
        </span>
        <span className="block truncate font-medium">{lesson.title}</span>
      </span>
      {next ? <ArrowRight className="text-muted size-5 shrink-0" aria-hidden="true" /> : null}
    </Link>
  );
}

/**
 * One lesson: notes, files, "mark as complete" and the way on. Notes are
 * shown as plain text with their line breaks; nothing in them is run as HTML.
 */
export function LessonView({
  course,
  lesson,
  viewer,
}: {
  course: CourseOutline;
  lesson: LessonDetail;
  viewer: Viewer;
}) {
  const { previous, next, moduleTitle } = lessonNeighbours(course, lesson.id);
  return (
    <article className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeader
          title={lesson.title}
          description={lesson.summary || undefined}
          back={{ href: `/courses/${course.slug}?level=${lesson.level}`, label: course.title }}
        />
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{LEVEL_LABEL[lesson.level]}</Badge>
          {moduleTitle ? <span className="text-muted text-sm">{moduleTitle}</span> : null}
        </p>
      </div>

      {lesson.body.trim() ? (
        <section aria-labelledby="lesson-notes">
          <h2 id="lesson-notes" className="mb-2 text-lg font-semibold">
            Notes
          </h2>
          <div className="border-border bg-surface rounded-lg border p-4 leading-relaxed break-words whitespace-pre-wrap">
            {lesson.body}
          </div>
        </section>
      ) : null}

      <LessonAssets assets={lesson.assets} viewer={viewer} />

      {!lesson.body.trim() && lesson.assets.length === 0 ? (
        <p className="text-muted">The material for this lesson is being added.</p>
      ) : null}

      <LessonProgress
        key={lesson.id}
        lessonId={lesson.id}
        started={lesson.started}
        completed={lesson.completed}
      />

      {previous || next ? (
        <nav aria-label="Lessons" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NeighbourLink slug={course.slug} lesson={previous} direction="previous" />
          <NeighbourLink slug={course.slug} lesson={next} direction="next" />
        </nav>
      ) : null}
    </article>
  );
}
