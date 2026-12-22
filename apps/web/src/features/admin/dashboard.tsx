import {
  ChevronRight,
  FileClock,
  ShieldAlert,
  SlidersHorizontal,
  UserPlus,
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
import { cn, formatDate, formatRupees } from "@/lib/utils";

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
      <span className="flex items-center justify-between gap-2">
        <span className="text-muted text-sm font-medium">{label}</span>
        <Icon
          className={cn("size-5", attention ? "text-danger" : "text-muted")}
          aria-hidden="true"
        />
      </span>
      <span className="mt-2 block text-2xl font-bold tabular-nums sm:text-3xl">{value}</span>
      {note ? <span className="text-muted mt-1 block text-sm">{note}</span> : null}
    </>
  );
  const classes = "block h-full rounded-lg border border-border bg-surface p-4 shadow-card";
  return href ? (
    <Link href={href} className={cn(classes, "hover:border-border-strong")}>
      {body}
    </Link>
  ) : (
    <div className={classes}>{body}</div>
  );
}

function StatusBadge({ student }: { student: StudentSummary }) {
  if (student.status === "blocked") return <Badge tone="danger">Blocked</Badge>;
  if (student.must_change_password) return <Badge tone="info">Not logged in yet</Badge>;
  return <Badge tone="success">Active</Badge>;
}

/** Admin dashboard. Pure presentation: every number comes from the API. */
export function AdminDashboard({
  overview,
  recent,
}: {
  overview: Overview;
  recent: StudentSummary[];
}) {
  const total = Number(overview.fees_total);
  const collected = Number(overview.fees_collected);
  const collectedPct = total > 0 ? (collected / total) * 100 : 0;

  return (
    <div className="flex flex-col gap-6">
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
          note={`${overview.general_users} free account${overview.general_users === 1 ? "" : "s"}`}
          icon={Users}
          href="/admin/students"
        />
        <Stat
          label="Blocked"
          value={String(overview.students_blocked)}
          icon={UserRoundX}
          attention={overview.students_blocked > 0}
          href="/admin/students?status=blocked"
        />
        <Stat
          label="To review"
          value={String(overview.submissions_pending)}
          note="Resumes and LinkedIn"
          icon={FileClock}
        />
        <Stat
          label="Security flags"
          value={String(overview.security_flags_open)}
          note={overview.security_flags_open > 0 ? "Needs a look" : "All clear"}
          icon={ShieldAlert}
          attention={overview.security_flags_open > 0}
        />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Fees</CardTitle>
          <span className="text-muted text-sm">Worked out from enrolments and payments</span>
        </CardHeader>
        <CardBody>
          <dl className="grid grid-cols-3 gap-3">
            <div>
              <dt className="text-muted text-sm">Total</dt>
              <dd className="text-base font-bold tabular-nums sm:text-xl">
                {formatRupees(overview.fees_total)}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-sm">Collected</dt>
              <dd className="text-success text-base font-bold tabular-nums sm:text-xl">
                {formatRupees(overview.fees_collected)}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-sm">Pending</dt>
              <dd className="text-base font-bold tabular-nums sm:text-xl">
                {formatRupees(overview.fees_pending)}
              </dd>
            </div>
          </dl>
          <Progress
            className="mt-4"
            value={collectedPct}
            label={`${Math.round(collectedPct)}% of fees collected`}
          />
          <p className="text-muted mt-2 text-sm">{Math.round(collectedPct)}% collected</p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Newest students</CardTitle>
          <Link
            href="/admin/students"
            className="text-accent inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
          >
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
                <Link
                  href={`/admin/students/${student.id}`}
                  className="hover:bg-surface-2 flex items-center gap-3 px-4 py-3 sm:px-5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold">{student.full_name}</span>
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
                    <span
                      className={cn(
                        "block font-semibold tabular-nums",
                        Number(student.total_due) > 0 ? "text-text" : "text-success",
                      )}
                    >
                      {Number(student.total_due) > 0 ? formatRupees(student.total_due) : "Paid"}
                    </span>
                    {Number(student.total_due) > 0 ? (
                      <span className="text-muted block text-xs">due</span>
                    ) : null}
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
        <SlidersHorizontal className="text-accent size-6" aria-hidden="true" />
        <span className="flex-1">
          <span className="block font-semibold">Who can use what</span>
          <span className="text-muted block text-sm">
            Open a feature to everyone, to enrolled students, to certain courses, or mark it coming
            soon.
          </span>
        </span>
        <ChevronRight className="text-muted size-5" aria-hidden="true" />
      </Link>
    </div>
  );
}
