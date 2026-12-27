import {
  ArrowRight,
  BookOpenCheck,
  CalendarClock,
  ClipboardCheck,
  Flame,
  Target,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card as BareCard } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { SlowNotice } from "@/components/ui/slow-notice";
import { cn, formatDate } from "@/lib/utils";

import { formatDateTime, plural } from "../format";

import {
  accessWarning,
  buildHeatmap,
  continueTarget,
  isUntouched,
  streakWords,
  type CourseProgress,
  type Dashboard as DashboardData,
} from "./grid";
import { Heatmap } from "./heatmap";
import { WeeklyChart } from "./weekly-chart";

const sectionTitle = "text-xl font-semibold";

/** A card with the dashboard's own padding. */
function Card({ className, ...props }: ComponentProps<typeof BareCard>) {
  return <BareCard className={cn("p-4 sm:p-5", className)} {...props} />;
}
const lessonHref = (course: CourseProgress) =>
  course.next_lesson
    ? `/courses/${course.slug}/lessons/${course.next_lesson.id}`
    : `/courses/${course.slug}`;

/** The one thing to do next. */
function Continue({ course, fresh }: { course: CourseProgress | null; fresh: boolean }) {
  const lesson = course?.next_lesson;
  return (
    <Card className="bg-ink text-on-ink relative flex flex-col overflow-hidden border-transparent p-5 sm:p-7 lg:col-span-2">
      <span aria-hidden="true" className="bg-sunrise absolute inset-x-0 top-0 h-1" />
      <p className="eyebrow text-sun-1">{fresh ? "Start here" : "Continue"}</p>
      {course && lesson ? (
        <>
          <h2 className="mt-2 text-2xl leading-tight font-semibold text-balance sm:text-3xl">
            {lesson.title}
          </h2>
          <p className="text-on-ink/75 mt-1.5 text-sm">
            {course.title} · {lesson.module_title}
          </p>
          <Link
            href={lessonHref(course)}
            className={cn(buttonVariants({ variant: "accent" }), "mt-5 self-start")}
          >
            {fresh ? "Open your first lesson" : "Continue lesson"}
            <ArrowRight aria-hidden="true" />
          </Link>
        </>
      ) : (
        <>
          <h2 className="mt-2 text-2xl leading-tight font-semibold sm:text-3xl">
            Every lesson is done
          </h2>
          <p className="text-on-ink/75 mt-1.5 text-sm">
            Keep your skills warm with this week&apos;s quiz.
          </p>
          <Link
            href="/quizzes"
            className={cn(buttonVariants({ variant: "accent" }), "mt-5 self-start")}
          >
            Go to quizzes <ArrowRight aria-hidden="true" />
          </Link>
        </>
      )}
    </Card>
  );
}

function StreakCard({ streak }: { streak: DashboardData["streak"] }) {
  const words = streakWords(streak);
  return (
    <Card className="flex flex-col">
      <p className="text-muted flex items-center gap-2 text-sm font-semibold">
        <span className="bg-accent-soft text-on-accent-soft flex size-8 items-center justify-center rounded-full">
          <Flame className="size-4" aria-hidden="true" />
        </span>
        Streak
      </p>
      <p className="font-display mt-3 text-3xl leading-none font-semibold">{words.title}</p>
      <p className="mt-2 text-sm">{words.note}</p>
      <p className="text-muted mt-auto pt-3 text-sm">{words.longest}</p>
    </Card>
  );
}

function Figure({
  icon: Icon,
  label,
  value,
  note,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  note: string;
}) {
  return (
    <li className="border-border bg-surface shadow-card rounded-xl border p-4">
      <p className="text-muted flex items-center gap-2 text-sm font-semibold">
        <Icon className="text-data size-4 shrink-0" aria-hidden="true" />
        {label}
      </p>
      <p className="font-display mt-2 text-2xl leading-none font-semibold tabular-nums sm:text-3xl">
        {value}
      </p>
      <p className="text-muted mt-1.5 text-xs">{note}</p>
    </li>
  );
}

function Figures({ totals }: { totals: DashboardData["totals"] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Figure
        icon={BookOpenCheck}
        label="Lessons done"
        value={totals.lessons_completed}
        note={`of ${totals.lessons_available} in your courses`}
      />
      <Figure
        icon={ClipboardCheck}
        label="Quizzes taken"
        value={totals.quizzes_taken}
        note={
          totals.best_score_percent === null
            ? "Your first is waiting"
            : `Best score ${totals.best_score_percent}%`
        }
      />
      <Figure
        icon={Target}
        label="Average score"
        value={totals.average_score_percent === null ? "—" : `${totals.average_score_percent}%`}
        note={
          totals.average_score_percent === null ? "After your first quiz" : "Across your quizzes"
        }
      />
      <Figure
        icon={Users}
        label="Sessions attended"
        value={totals.counselling_attended}
        note="One-to-one counselling"
      />
    </ul>
  );
}

function CourseCards({ courses }: { courses: CourseProgress[] }) {
  return (
    <section aria-labelledby="my-courses">
      <h2 id="my-courses" className={cn(sectionTitle, "mb-3")}>
        Your courses
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {courses.map((course) => {
          const warning = accessWarning(course.days_left);
          return (
            <li key={course.course_id}>
              <Card className="flex h-full flex-col gap-3">
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="bg-accent-soft ring-accent/15 flex size-11 shrink-0 items-center justify-center rounded-2xl text-xl ring-1"
                  >
                    {course.icon ?? "📘"}
                  </span>
                  <h3 className="min-w-0 flex-1 truncate text-lg leading-snug font-bold">
                    {course.title}
                  </h3>
                  <span className="font-display text-xl font-semibold tabular-nums">
                    {course.percent}%
                  </span>
                </div>
                <Progress value={course.percent} label={`${course.title}: lessons completed`} />
                <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span>
                    {course.lessons_completed} of {plural(course.lessons_total, "lesson")}
                  </span>
                  {warning ? (
                    <Badge tone="warning">
                      <CalendarClock aria-hidden="true" />
                      {warning}
                    </Badge>
                  ) : (
                    <span>
                      {course.access_until
                        ? `Access until ${formatDate(course.access_until)}`
                        : "Full access"}
                    </span>
                  )}
                </p>
                <Link
                  href={lessonHref(course)}
                  className="text-accent mt-auto inline-flex min-h-11 items-center gap-1.5 self-start font-semibold underline-offset-4 hover:underline"
                >
                  {/* The course is named for screen readers: two cards can say "Open course". */}
                  {course.next_lesson ? (
                    <span className="line-clamp-1">
                      Next: {course.next_lesson.title}
                      <span className="sr-only">, in {course.title}</span>
                    </span>
                  ) : (
                    <span>
                      Open course<span className="sr-only">: {course.title}</span>
                    </span>
                  )}
                  <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                </Link>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const row = "flex items-center justify-between gap-3 py-3";

function RecentQuizzes({ quizzes }: { quizzes: DashboardData["recent_quizzes"] }) {
  return (
    <Card>
      <h2 className={sectionTitle}>Recent quiz results</h2>
      {quizzes.length === 0 ? (
        <p className="text-muted mt-2 text-sm">
          No quizzes yet. Your scores will be listed here after your first one.
        </p>
      ) : (
        <ul className="divide-border mt-1 divide-y">
          {quizzes.map((quiz) => (
            <li key={`${quiz.quiz_id}-${quiz.submitted_at}`} className={row}>
              <span className="min-w-0">
                <Link
                  href={`/quizzes/${quiz.quiz_id}/result`}
                  className="block truncate font-semibold underline-offset-4 hover:underline"
                >
                  {quiz.title}
                </Link>
                <span className="text-muted block truncate text-sm">
                  {quiz.course_title} · {formatDate(quiz.submitted_at)}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-semibold tabular-nums">
                  {quiz.score} / {quiz.total}
                  {quiz.percent === null ? "" : ` · ${quiz.percent}%`}
                </span>
                {quiz.rank === null ? null : <Badge tone="info">Rank {quiz.rank}</Badge>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ComingUp({ upcoming }: { upcoming: DashboardData["upcoming"] }) {
  const { counselling, quizzes } = upcoming;
  return (
    <Card>
      <h2 className={sectionTitle}>Coming up</h2>
      {!counselling && quizzes.length === 0 ? (
        <p className="text-muted mt-2 text-sm">
          Nothing is scheduled. New quizzes and your counselling sessions will appear here.
        </p>
      ) : (
        <ul className="divide-border mt-1 divide-y">
          {counselling ? (
            <li className={row}>
              <span className="min-w-0">
                <Link
                  href="/counselling"
                  className="block truncate font-semibold underline-offset-4 hover:underline"
                >
                  Counselling with {counselling.trainer_name}
                </Link>
                <span className="text-muted block text-sm">
                  {formatDateTime(counselling.starts_at)}, India time
                </span>
              </span>
              <Badge tone="info">Booked</Badge>
            </li>
          ) : null}
          {quizzes.map((quiz) => (
            <li key={quiz.id} className={row}>
              <span className="min-w-0">
                <Link
                  href={`/quizzes/${quiz.id}`}
                  className="block truncate font-semibold underline-offset-4 hover:underline"
                >
                  {quiz.title}
                </Link>
                <span className="text-muted block text-sm">
                  {quiz.course_title} · closes {formatDateTime(quiz.closes_at)}
                </span>
              </span>
              <Badge tone="success">Open now</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function TopicsOfWeek({ topics }: { topics: NonNullable<DashboardData["topics_of_week"]> }) {
  const link = "block truncate font-semibold underline-offset-4 hover:underline";
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className={sectionTitle}>Topics of the week</h2>
        <Link
          href="/notice-board"
          className="text-accent flex min-h-11 shrink-0 items-center text-sm font-semibold underline-offset-4 hover:underline"
        >
          Open the notice board
        </Link>
      </div>
      <ul className="divide-border divide-y">
        {topics.gd_topics.map((topic) => (
          <li key={topic.id} className={row}>
            <span className="min-w-0">
              <Link href={`/notice-board/gd-topics/${topic.id}`} className={link}>
                {topic.title}
              </Link>
              <span className="text-muted block text-sm">GD topic</span>
            </span>
          </li>
        ))}
        {topics.rc_sets.map((set) => (
          <li key={set.id} className={row}>
            <span className="min-w-0">
              <Link href={`/practice/${set.id}?from=notice-board`} className={link}>
                {set.title}
              </Link>
              <span className="text-muted block text-sm">Reading practice</span>
            </span>
          </li>
        ))}
        {topics.word_count > 0 ? (
          <li className={row}>
            <span className="min-w-0">
              <Link href={`/notice-board/words?week=${topics.week_start}`} className={link}>
                {topics.word_count} new words
              </Link>
              <span className="text-muted block text-sm">Vocabulary</span>
            </span>
          </li>
        ) : null}
      </ul>
    </Card>
  );
}

/** The student's progress: what to do next, how it has gone, what is coming. */
export function Dashboard({ data }: { data: DashboardData }) {
  const fresh = isUntouched(data);
  const heatmap = buildHeatmap(data.activity_from, data.today, data.activity);

  return (
    <>
      <section aria-label="Your progress" className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <Continue course={continueTarget(data.courses)} fresh={fresh} />
          {fresh ? (
            <Card className="border-accent/40 bg-accent-soft flex flex-col justify-center shadow-none">
              <h2 className="text-xl font-semibold">Your progress will grow here</h2>
              <p className="mt-1.5 text-sm">
                Finish one lesson and this page starts keeping count: your streak, your scores and
                every day you practised. One small step today is enough.
              </p>
            </Card>
          ) : (
            <StreakCard streak={data.streak} />
          )}
        </div>
        {fresh ? null : <Figures totals={data.totals} />}
      </section>

      {fresh ? null : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <Card className="min-w-0 lg:col-span-2">
            <h2 className={sectionTitle}>Your activity</h2>
            <p className="text-muted mt-0.5 mb-4 text-sm">{heatmap.summary}</p>
            <Heatmap data={heatmap} />
          </Card>
          <Card className="min-w-0">
            <h2 className={sectionTitle}>Last 8 weeks</h2>
            <p className="text-muted mt-0.5 mb-4 text-sm">What you did each week</p>
            <WeeklyChart weekly={data.weekly} />
          </Card>
        </div>
      )}

      {data.topics_of_week ? <TopicsOfWeek topics={data.topics_of_week} /> : null}

      {data.courses.length > 0 ? <CourseCards courses={data.courses} /> : null}

      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        {fresh ? null : <RecentQuizzes quizzes={data.recent_quizzes} />}
        <ComingUp upcoming={data.upcoming} />
      </div>
    </>
  );
}

/** The outline of the dashboard while it loads: same blocks, same heights. */
export function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading your progress" className="flex flex-col gap-3">
      <div aria-hidden="true" className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="skeleton h-48 rounded-xl lg:col-span-2" />
        <div className="skeleton h-48 rounded-xl" />
      </div>
      <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-27 rounded-xl" />
        ))}
      </div>
      <div aria-hidden="true" className="mt-5 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="skeleton h-72 rounded-xl lg:col-span-2" />
        <div className="skeleton h-72 rounded-xl" />
      </div>
      <SlowNotice />
    </div>
  );
}
