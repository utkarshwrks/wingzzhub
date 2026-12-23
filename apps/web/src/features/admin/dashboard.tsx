import {
  CalendarClock,
  ChevronRight,
  FileClock,
  FileSearch,
  IndianRupee,
  ShieldAlert,
  SlidersHorizontal,
  UserPlus,
  UserRound,
  UserRoundX,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { EmptyState } from "@/components/ui/state";
import type { Overview, StudentSummary } from "@/lib/api/server";
import { cn, formatDate } from "@/lib/utils";

import { CourseFeeTable, DaysLeft } from "./fees/course-fee-table";
import { formatInr, isPositiveAmount, plural } from "./format";

function Stat({
  label,
  value,
  note,
  icon: Icon,
  attention,
  href,
}: {
  label: string;
  value: string;
  note?: string;
  icon: LucideIcon;
  attention?: boolean;
  href?: string;
}) {
  const body = (
    <>
      <span className="flex items-start justify-between gap-2">
        <span className="text-muted pt-1 text-sm font-semibold">{label}</span>
        <span
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-full",
            attention ? "bg-danger-soft text-danger" : "bg-data-soft text-data",
          )}
        >
          <Icon className="size-[1.1rem]" aria-hidden="true" />
        </span>
      </span>
      <span className="font-display mt-1 block text-3xl leading-none font-semibold tabular-nums sm:text-4xl">
        {value}
      </span>
      {note ? <span className="text-muted mt-2 block text-sm">{note}</span> : null}
    </>
  );
  const classes =
    "block h-full min-w-0 rounded-xl border border-border bg-surface p-4 shadow-card break-words transition-[border-color,box-shadow] sm:p-5";
  return href ? (
    <Link href={href} className={cn(classes, "hover:border-border-strong hover:shadow-lift")}>
      {body}
    </Link>
  ) : (
    <div className={classes}>{body}</div>
  );
}

function StatusBadge({ student }: { student: StudentSummary }) {
  if (student.status === "blocked") return <Badge tone="danger">Blocked</Badge>;
  if (student.must_change_password) return <Badge tone="info">Not signed in yet</Badge>;
  return <Badge tone="success">Active</Badge>;
}

const seeAll =
  "text-accent inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4";
// Phones: label and amount on one line each, so a long amount is never cut.
const feeFigure = "flex min-w-0 items-baseline justify-between gap-3 sm:block";
const rowLink = "hover:bg-surface-2 flex items-center gap-3 px-4 py-3 sm:px-5";

/**
 * Admin dashboard. Pure presentation: every number comes from the API, and
 * each tile links to the screen that lists what it counts.
 */
export function AdminDashboard({
  overview,
  recent,
}: {
  overview: Overview;
  recent: StudentSummary[];
}) {
  // A ratio for the progress bar only; the amounts themselves are shown as sent.
  const total = Number(overview.fees_total);
  const collectedPct = total > 0 ? (Number(overview.fees_collected) / total) * 100 : 0;
  const active = Math.max(0, overview.students - overview.students_blocked);
  const days = overview.access_expiring_days;
  const toReview = overview.submissions_pending + overview.submissions_in_review;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Dashboard</h1>
          <p className="text-muted mt-1">WINGZ Academy at a glance.</p>
        </div>
        <Button asChild>
          <Link href="/admin/students/new">
            <UserPlus aria-hidden="true" />
            Add student
          </Link>
        </Button>
      </header>

      <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Students"
          value={String(overview.students)}
          note={`${active} active`}
          icon={Users}
          href="/admin/students"
        />
        <Stat
          label="Blocked"
          value={String(overview.students_blocked)}
          note={overview.students_blocked > 0 ? "Cannot sign in" : "Nobody is blocked"}
          icon={UserRoundX}
          attention={overview.students_blocked > 0}
          href="/admin/students?status=blocked"
        />
        <Stat
          label="Free accounts"
          value={String(overview.general_users)}
          note="Signed up, not enrolled"
          icon={UserRound}
          href="/admin/students/new?from=existing"
        />
        <Stat
          label="Team"
          value={String(overview.staff)}
          note="Admins and trainers"
          icon={Users}
          href="/admin/team"
        />
        <Stat
          label="Waiting for review"
          value={String(overview.submissions_pending)}
          note="Resumes and LinkedIn"
          icon={FileClock}
          attention={overview.submissions_pending > 0}
          href="/admin/reviews?status=pending"
        />
        <Stat
          label="In review"
          value={String(overview.submissions_in_review)}
          note="Started, feedback not sent"
          icon={FileSearch}
          href="/admin/reviews?status=in_review"
        />
        <Stat
          label={`Access ending in ${plural(days, "day")}`}
          value={String(overview.access_expiring_count)}
          note={overview.access_expiring_count > 0 ? "Extend or follow up" : "Nobody soon"}
          icon={CalendarClock}
          attention={overview.access_expiring_count > 0}
          href={`/admin/students?expiring=${days}`}
        />
        <Stat
          label="Security flags"
          value={String(overview.security_flags_open)}
          note={overview.security_flags_open > 0 ? "Open, needs a look" : "All clear"}
          icon={ShieldAlert}
          attention={overview.security_flags_open > 0}
        />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Fees</CardTitle>
          <Link href="/admin/fees" className={seeAll}>
            Open fees
          </Link>
        </CardHeader>
        <CardBody>
          <dl className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-3 sm:gap-3">
            <div className={feeFigure}>
              <dt className="text-muted text-sm font-semibold">Total</dt>
              <dd className="font-display shrink-0 text-lg font-semibold tabular-nums sm:mt-1 sm:text-3xl">
                {formatInr(overview.fees_total)}
              </dd>
            </div>
            <div className={feeFigure}>
              <dt className="text-muted text-sm font-semibold">Collected</dt>
              <dd className="text-success font-display shrink-0 text-lg font-semibold tabular-nums sm:mt-1 sm:text-3xl">
                <Link
                  href="/admin/fees?view=payments"
                  className="touch-target inline-flex items-center justify-end underline-offset-4 hover:underline"
                >
                  {formatInr(overview.fees_collected)}
                </Link>
              </dd>
            </div>
            <div className={feeFigure}>
              <dt className="text-muted text-sm font-semibold">Due</dt>
              <dd className="font-display shrink-0 text-lg font-semibold tabular-nums sm:mt-1 sm:text-3xl">
                <Link
                  href="/admin/fees?state=due"
                  className="touch-target inline-flex items-center justify-end underline-offset-4 hover:underline"
                >
                  {formatInr(overview.fees_pending)}
                </Link>
              </dd>
            </div>
          </dl>
          <Progress
            className="mt-4"
            value={collectedPct}
            label={`${Math.round(collectedPct)}% of fees collected`}
          />
          <p className="text-muted mt-2 text-sm">
            {Math.round(collectedPct)}% collected. Worked out from enrolments and payments.
          </p>
        </CardBody>
      </Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Access ending soon</CardTitle>
            <Link
              href={`/admin/fees?view=expiring${days === 7 ? "" : `&days=${days}`}`}
              className={seeAll}
            >
              See all
            </Link>
          </CardHeader>
          {overview.access_expiring.length === 0 ? (
            <EmptyState
              icon={<CalendarClock aria-hidden="true" />}
              title="Nobody's access ends soon"
              description={`No course access ends in the next ${plural(days, "day")}.`}
              className="py-6"
            />
          ) : (
            <ul className="divide-border mt-2 divide-y">
              {overview.access_expiring.map((item) => (
                <li key={item.enrollment_id}>
                  <Link href={`/admin/students/${item.student_id}`} className={rowLink}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{item.full_name}</span>
                      <span className="text-muted block truncate text-sm">
                        {item.course_title} · until {formatDate(item.access_until)}
                      </span>
                    </span>
                    <DaysLeft days={item.days_left} />
                    <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Highest dues</CardTitle>
            <Link href="/admin/students?fee=due&sort=due" className={seeAll}>
              See all
            </Link>
          </CardHeader>
          {overview.top_pending_dues.length === 0 ? (
            <EmptyState
              icon={<IndianRupee aria-hidden="true" />}
              title="Nothing is due"
              description="Every student has paid in full."
              className="py-6"
            />
          ) : (
            <ul className="divide-border mt-2 divide-y">
              {overview.top_pending_dues.map((item) => (
                <li key={item.student_id}>
                  <Link href={`/admin/students/${item.student_id}`} className={rowLink}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{item.full_name}</span>
                      <span className="text-muted block truncate text-sm">
                        Paid {formatInr(item.total_paid)} of {formatInr(item.total_fee)}
                        {item.next_due_on ? ` · next due ${formatDate(item.next_due_on)}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block font-semibold tabular-nums">
                        {formatInr(item.total_due)}
                      </span>
                      <span className="text-muted block text-xs">due</span>
                    </span>
                    <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Reviews</CardTitle>
          <Link href="/admin/reviews" className={seeAll}>
            Open the queue
          </Link>
        </CardHeader>
        <CardBody>
          <p>
            {toReview === 0 ? (
              "Nothing is waiting. Every resume and LinkedIn profile has feedback."
            ) : (
              <>
                <Link
                  href="/admin/reviews?status=pending"
                  className="font-semibold underline underline-offset-4"
                >
                  {overview.submissions_pending} waiting
                </Link>{" "}
                and{" "}
                <Link
                  href="/admin/reviews?status=in_review"
                  className="font-semibold underline underline-offset-4"
                >
                  {overview.submissions_in_review} in review
                </Link>
                . The oldest come first in the queue.
              </>
            )}
          </p>
        </CardBody>
      </Card>

      {overview.course_fees.length > 0 ? (
        <section aria-labelledby="course-fees" className="flex flex-col gap-3">
          <h2 id="course-fees" className="text-lg font-semibold">
            Fees by course
          </h2>
          <CourseFeeTable rows={overview.course_fees} />
        </section>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Newest students</CardTitle>
          <Link href="/admin/students" className={seeAll}>
            See all
          </Link>
        </CardHeader>
        {recent.length === 0 ? (
          <EmptyState
            icon={<Users aria-hidden="true" />}
            title="No students yet"
            description="Add your first student. They get a temporary password and must change it when they first sign in."
            action={
              <Button asChild>
                <Link href="/admin/students/new">Add student</Link>
              </Button>
            }
          />
        ) : (
          <ul className="divide-border mt-2 divide-y">
            {recent.map((student) => (
              <li key={student.id}>
                <Link href={`/admin/students/${student.id}`} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 truncate font-semibold">{student.full_name}</span>
                      <StatusBadge student={student} />
                    </span>
                    <span className="text-muted mt-0.5 block truncate text-sm">
                      {student.email}
                      <span className="hidden sm:inline">
                        {" "}
                        · Joined {formatDate(student.created_at)}
                      </span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    {isPositiveAmount(student.total_due) ? (
                      <>
                        <span className="block font-semibold tabular-nums">
                          {formatInr(student.total_due)}
                        </span>
                        <span className="text-muted block text-xs">due</span>
                      </>
                    ) : (
                      <span className="text-success block font-semibold">Paid</span>
                    )}
                  </span>
                  <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Link
        href="/admin/features"
        className="border-border bg-surface shadow-card hover:border-border-strong flex items-center gap-4 rounded-lg border p-4"
      >
        <SlidersHorizontal className="text-accent size-6 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Who can use what</span>
          <span className="text-muted block text-sm">
            Open a feature to everyone, to enrolled students, to certain courses, or mark it coming
            soon.
          </span>
        </span>
        <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
      </Link>
    </div>
  );
}
