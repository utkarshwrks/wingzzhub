import { ArrowRight, CalendarClock, ChevronRight, Lock } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { featureHref, featureIcon, featureNavState } from "@/components/shell/nav";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { WingMark } from "@/components/brand/art";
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
      className="bg-accent-soft ring-accent/15 flex size-12 shrink-0 items-center justify-center rounded-2xl text-2xl ring-1"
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

const sectionTitle = "mb-3 text-xl font-semibold";
const hasCourse = (me: Me) => me.enrollments.some((e) => e.has_access);

/** The greeting. Needs only the signed-in person, so it is on screen first. */
export function HomeHeader({ me }: { me: Me }) {
  const ended = me.enrollments.filter((e) => !e.has_access);
  return (
    <>
      <header>
        <p className="eyebrow text-accent flex items-center gap-2">
          <WingMark className="size-5" />
          WINGZ Academy
        </p>
        <h1 className="mt-2 text-3xl font-semibold sm:text-4xl">Hi {firstName(me.full_name)}</h1>
        <p className="text-muted mt-1.5 text-lg">
          {hasCourse(me)
            ? "Pick up where you left off."
            : "Welcome to WINGZHub. Here is what you can use right now."}
        </p>
      </header>

      {ended.length > 0 ? (
        <Alert tone="warning" title="Some of your access has ended" live={false}>
          {ended.map((e) => e.course_title).join(", ")}. Contact WINGZ Academy to renew.
        </Alert>
      ) : null}
    </>
  );
}

/**
 * The person's own courses, or an invitation when they have none. The list
 * comes from "who is signed in"; `courses` only adds each course's size, so
 * the cards can be drawn (without it) even if the catalogue is late or failed.
 */
export function MyCourses({ me, courses }: { me: Me; courses?: CourseCard[] }) {
  const byId = new Map((courses ?? []).map((c) => [c.id, c]));
  const mine = me.enrollments.filter((e) => e.has_access);

  if (mine.length === 0) {
    return (
      <Card className="border-accent/40 bg-accent-soft relative overflow-hidden p-5 shadow-none sm:p-6">
        <h2 className="text-text text-xl font-semibold">Want the full courses?</h2>
        <p className="text-text mt-1.5 max-w-xl text-sm">
          Your free account opens the library. Courses, quizzes and reviews open when WINGZ Academy
          enrols you.
        </p>
        <Link
          href="/courses"
          className="text-on-accent-soft mt-3 inline-flex min-h-11 items-center gap-1.5 font-semibold underline underline-offset-4"
        >
          See all courses <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </Card>
    );
  }

  return (
    <section aria-labelledby="my-courses">
      <h2 id="my-courses" className={sectionTitle}>
        Your courses
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {mine.map((e) => {
          const course = byId.get(e.course_id);
          return (
            <li key={e.course_id}>
              <Link
                href={`/courses/${e.course_slug}`}
                className="group border-border bg-surface shadow-card hover:border-border-strong hover:shadow-lift flex items-center gap-4 rounded-xl border p-4 transition-[border-color,box-shadow] sm:p-5"
              >
                <CourseIcon icon={e.course_icon} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg leading-snug font-bold">
                    {e.course_title}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {course ? (
                      <span className="text-muted text-sm">
                        {plural(course.module_count, "topic")}
                      </span>
                    ) : null}
                    <AccessNote until={e.access_until} />
                  </span>
                </span>
                <ChevronRight
                  className="text-muted group-hover:text-accent size-5 shrink-0 transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A placeholder with the outline of `MyCourses` for exactly this person. */
export function MyCoursesSkeleton({ me }: { me: Me }) {
  const count = me.enrollments.filter((e) => e.has_access).length;
  if (count === 0) return <div aria-hidden="true" className="skeleton h-40 rounded-xl" />;
  return (
    <div role="status" aria-label="Loading your courses">
      <div aria-hidden="true" className="skeleton mb-3 h-7 w-36 rounded-md" />
      <div aria-hidden="true" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            className="border-border bg-surface shadow-card flex items-center gap-4 rounded-xl border p-4 sm:p-5"
          >
            <div className="skeleton size-12 shrink-0 rounded-2xl" />
            <div className="flex flex-1 flex-col gap-2.5">
              <div className="skeleton h-4.5 w-2/3 rounded-md" />
              <div className="skeleton h-3.5 w-1/2 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Every section the person has, open or not. Needs only the signed-in person. */
export function Explore({ me, compact = false }: { me: Me; compact?: boolean }) {
  const isEnrolled = hasCourse(me);
  return (
    <section aria-labelledby="explore">
      <h2 id="explore" className={sectionTitle}>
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
                  <span
                    className={cn(
                      "flex size-10 shrink-0 items-center justify-center rounded-full",
                      state === "open" ? "bg-data-soft text-data" : "bg-surface-2 text-muted",
                    )}
                  >
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  {state === "soon" ? <Badge>Soon</Badge> : null}
                </span>
                <span
                  className={cn(
                    "block leading-snug font-bold",
                    compact ? "min-w-0 flex-1" : "mt-auto pt-4",
                    state !== "open" && "text-muted",
                  )}
                >
                  {feature.title}
                </span>
                {state === "locked" ? (
                  <Badge className={cn("max-w-full self-start", !compact && "mt-2")}>
                    <Lock aria-hidden="true" />
                    {lockedCopy(feature, isEnrolled).notInCourse
                      ? "Not in your course"
                      : "Enrolled only"}
                  </Badge>
                ) : null}
              </>
            );
            const classes = cn(
              "border-border bg-surface flex h-full flex-col rounded-xl border p-4",
              // Under the dashboard the tiles are a shortcut list, not the page.
              compact ? "flex-row flex-wrap items-center gap-x-3 gap-y-2 p-3" : "min-h-30",
            );
            return (
              <li key={feature.key}>
                {state === "open" ? (
                  // A dozen tiles are on screen at once: each fetches its page
                  // ahead only when someone reaches for it.
                  <IntentLink
                    href={featureHref(feature.key)}
                    className={cn(
                      classes,
                      "shadow-card hover:border-border-strong hover:shadow-lift transition-[border-color,box-shadow]",
                    )}
                  >
                    {tile}
                  </IntentLink>
                ) : (
                  <div className={cn(classes, "border-dashed bg-transparent")}>{tile}</div>
                )}
              </li>
            );
          })}
      </ul>
    </section>
  );
}

/** The courses the person is not in. Renders nothing when there are none. */
export function MoreCourses({ me, courses }: { me: Me; courses: CourseCard[] }) {
  const others = courses.filter((c) => !me.enrollments.some((e) => e.course_id === c.id));
  if (others.length === 0) return null;
  return (
    <section aria-labelledby="more-courses">
      <h2 id="more-courses" className={sectionTitle}>
        {hasCourse(me) ? "More courses" : "Courses at WINGZ Academy"}
      </h2>
      <ul className="divide-border border-border bg-surface shadow-card divide-y rounded-xl border">
        {others.map((course) => (
          <li key={course.id} className="flex items-center gap-4 p-4 sm:px-5">
            <CourseIcon icon={course.icon} />
            <span className="min-w-0 flex-1">
              <span className="block font-bold">{course.title}</span>
              <span className="text-muted block text-sm">{course.description}</span>
            </span>
            <Lock className="text-muted size-5 shrink-0" aria-label="Not enrolled" />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The vertical rhythm of the home page, shared by the page and its previews. */
export function HomeStack({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-8 sm:gap-10">{children}</div>;
}

/**
 * Student home, with everything already loaded. Receives everything as props
 * (already checked and filtered by the API), so it holds no access rules of
 * its own. The live page (`app/(student)/page.tsx`) shows the same parts but
 * lets the slower ones arrive after the greeting.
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
  return (
    <HomeStack>
      <HomeHeader me={me} />
      <MyCourses me={me} courses={courses} />
      <Toppers quizzes={toppers} />
      <Explore me={me} />
      <MoreCourses me={me} courses={courses} />
    </HomeStack>
  );
}
