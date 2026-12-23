import { ArrowRight, CalendarClock, ChevronRight, Lock } from "lucide-react";
import Link from "next/link";

import { featureHref, featureIcon, featureNavState } from "@/components/shell/nav";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { IntentLink } from "@/components/ui/intent-link";
import type { components } from "@/lib/api/schema";
import type { CourseCard, Me } from "@/lib/api/server";
import { cn, daysUntil, firstName, formatDate } from "@/lib/utils";

import { lockedCopy } from "./access";
import { plural } from "./format";
import { Toppers } from "./toppers";

type QuizToppers = components["schemas"]["QuizToppers"];

function CourseIcon({ icon }: { icon: string | null }) {
  return (
    <span
      aria-hidden="true"
      className="bg-surface-2 flex size-12 shrink-0 items-center justify-center rounded-md text-2xl"
    >
      {icon ?? "📘"}
    </span>
  );
}

function AccessNote({ until }: { until: string | null }) {
  const days = daysUntil(until);
  if (days === null) return <span className="text-muted text-sm">Full access</span>;
  if (days <= 14) {
    return (
      <Badge tone="warning">
        <CalendarClock aria-hidden="true" />
        {days <= 0 ? "Ends today" : `${plural(days, "day")} left`}
      </Badge>
    );
  }
  return <span className="text-muted text-sm">Access until {formatDate(until)}</span>;
}

/**
 * Student home. Receives everything as props (already checked and filtered by
 * the API), so it holds no access rules of its own.
 */
export function StudentHome({
  me,
  courses,
  toppers = [],
}: {
  me: Me;
  courses: CourseCard[];
  /** Last week's quiz toppers. Optional: home works without them. */
  toppers?: QuizToppers[];
}) {
  const bySlug = new Map(courses.map((c) => [c.id, c]));
  const mine = me.enrollments.filter((e) => e.has_access);
  const ended = me.enrollments.filter((e) => !e.has_access);
  const others = courses.filter((c) => !me.enrollments.some((e) => e.course_id === c.id));
  const isEnrolled = mine.length > 0;

  return (
    <div className="flex flex-col gap-8">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">Hi {firstName(me.full_name)}</h1>
        <p className="text-muted mt-1">
          {isEnrolled
            ? "Pick up where you left off."
            : "Welcome to WINGZHub. Here is what you can use right now."}
        </p>
      </header>

      {ended.length > 0 ? (
        <Alert tone="warning" title="Some of your access has ended" live={false}>
          {ended.map((e) => e.course_title).join(", ")}. Contact WINGZ Academy to renew.
        </Alert>
      ) : null}

      {isEnrolled ? (
        <section aria-labelledby="my-courses">
          <h2 id="my-courses" className="mb-3 text-lg font-semibold">
            Your courses
          </h2>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {mine.map((e) => (
              <li key={e.course_id}>
                <Link
                  href={`/courses/${e.course_slug}`}
                  className="group border-border bg-surface shadow-card hover:border-border-strong flex items-center gap-4 rounded-lg border p-4"
                >
                  <CourseIcon icon={e.course_icon} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.course_title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-muted text-sm">
                        {plural(bySlug.get(e.course_id)?.module_count ?? 0, "topic")}
                      </span>
                      <AccessNote until={e.access_until} />
                    </span>
                  </span>
                  <ChevronRight
                    className="text-muted group-hover:text-accent size-5 shrink-0"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Card className="border-accent bg-accent-soft p-5 shadow-none">
          <h2 className="text-text text-lg font-semibold">Want the full courses?</h2>
          <p className="text-text mt-1 text-sm">
            Your free account opens the library. Courses, quizzes and reviews open when WINGZ
            Academy enrols you.
          </p>
          <Link
            href="/courses"
            className="text-on-accent-soft mt-3 inline-flex min-h-11 items-center gap-1.5 font-semibold underline underline-offset-4"
          >
            See all courses <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </Card>
      )}

      <Toppers quizzes={toppers} />

      <section aria-labelledby="explore">
        <h2 id="explore" className="mb-3 text-lg font-semibold">
          Explore
        </h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {me.features
            .filter((f) => f.key !== "courses")
            .map((feature) => {
              const state = featureNavState(feature);
              const Icon = featureIcon(feature.key);
              const tile = (
                <>
                  <span className="flex items-start justify-between gap-2">
                    <Icon
                      className={cn("size-6", state === "open" ? "text-accent" : "text-muted")}
                      aria-hidden="true"
                    />
                    {state === "soon" ? <Badge>Soon</Badge> : null}
                    {state === "locked" ? (
                      <Badge>
                        <Lock aria-hidden="true" />
                        {lockedCopy(feature, isEnrolled).notInCourse
                          ? "Not in your course"
                          : "Enrolled only"}
                      </Badge>
                    ) : null}
                  </span>
                  <span
                    className={cn("mt-3 block font-semibold", state !== "open" && "text-muted")}
                  >
                    {feature.title}
                  </span>
                </>
              );
              const classes =
                "flex h-full min-h-28 flex-col rounded-lg border border-border bg-surface p-4";
              return (
                <li key={feature.key}>
                  {state === "open" ? (
                    // A dozen tiles are on screen at once: each fetches its page
                    // ahead only when someone reaches for it.
                    <IntentLink
                      href={featureHref(feature.key)}
                      className={cn(classes, "shadow-card hover:border-border-strong")}
                    >
                      {tile}
                    </IntentLink>
                  ) : (
                    <div className={cn(classes, "bg-transparent")}>{tile}</div>
                  )}
                </li>
              );
            })}
        </ul>
      </section>

      {others.length > 0 ? (
        <section aria-labelledby="more-courses">
          <h2 id="more-courses" className="mb-3 text-lg font-semibold">
            {isEnrolled ? "More courses" : "Courses at WINGZ Academy"}
          </h2>
          <ul className="divide-border border-border bg-surface divide-y rounded-lg border">
            {others.map((course) => (
              <li key={course.id} className="flex items-center gap-4 p-4">
                <CourseIcon icon={course.icon} />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{course.title}</span>
                  <span className="text-muted block text-sm">{course.description}</span>
                </span>
                <Lock className="text-muted size-5 shrink-0" aria-label="Not enrolled" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
