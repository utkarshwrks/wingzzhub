"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ClipboardCheck, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { contentKeys, levelLabel } from "../content/data";
import { formatDateTime } from "../content/shared/format";
import { LocalZoneNote } from "../content/shared/local-zone";
import { QUIZ_STATES, quizKeys, type Quiz, type QuizState } from "./data";
import { QuizFormDialog } from "./quiz-form";

export const QUIZ_PAGE_SIZE = 25;

export interface QuizFilters {
  q?: string;
  state?: QuizState;
  courseId?: string;
  page: number;
}

/** The address of the list for a set of filters, so a filtered page can be shared and refreshed. */
export function quizListHref(filters: QuizFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.state) params.set("state", filters.state);
  if (filters.courseId) params.set("course", filters.courseId);
  if (filters.page > 1) params.set("page", String(filters.page));
  const query = params.toString();
  return query ? `/admin/quizzes?${query}` : "/admin/quizzes";
}

const columns: Column<Quiz>[] = [
  {
    id: "title",
    header: "Quiz",
    primary: true,
    cell: (quiz) => (
      <Link href={`/admin/quizzes/${quiz.id}`} className="underline-offset-4 hover:underline">
        {quiz.title}
      </Link>
    ),
  },
  {
    id: "state",
    header: "State",
    cell: (quiz) => (
      <Badge tone={QUIZ_STATES[quiz.state].tone}>{QUIZ_STATES[quiz.state].label}</Badge>
    ),
  },
  { id: "course", header: "Course", cell: (quiz) => quiz.course_title },
  { id: "level", header: "For", cell: (quiz) => levelLabel(quiz.level) },
  { id: "opens", header: "Opens", cell: (quiz) => formatDateTime(quiz.starts_at) },
  { id: "closes", header: "Closes", cell: (quiz) => formatDateTime(quiz.ends_at) },
  { id: "minutes", header: "Minutes", align: "right", cell: (quiz) => quiz.duration_minutes },
  { id: "questions", header: "Questions", align: "right", cell: (quiz) => quiz.question_count },
  {
    id: "attempts",
    header: "Submitted / started",
    align: "right",
    cell: (quiz) => `${quiz.submitted_count} / ${quiz.attempt_count}`,
  },
];

export function QuizzesScreen({ filters }: { filters: QuizFilters }) {
  const router = useRouter();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const filtered = Boolean(filters.q || filters.state || filters.courseId);

  const query = useQuery({
    queryKey: quizKeys.list({ ...filters }),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/quizzes", {
          params: {
            query: {
              q: filters.q,
              state: filters.state,
              course_id: filters.courseId,
              limit: QUIZ_PAGE_SIZE,
              offset: (filters.page - 1) * QUIZ_PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const courses = useQuery({
    queryKey: contentKeys.courses,
    queryFn: () => unwrap(api.GET("/api/v1/admin/courses")),
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Quizzes"
        description={
          query.data
            ? `${query.data.page.total} quiz${query.data.page.total === 1 ? "" : "zes"}${filtered ? " match" : ""}`
            : undefined
        }
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            New quiz
          </Button>
        }
      />

      <form
        method="get"
        action="/admin/quizzes"
        role="search"
        className="flex flex-col gap-2 md:flex-row"
      >
        <label htmlFor="quiz-q" className="sr-only">
          Search by title
        </label>
        <Input
          id="quiz-q"
          name="q"
          type="search"
          maxLength={80}
          defaultValue={filters.q}
          placeholder="Search by title"
        />
        <label htmlFor="quiz-filter-course" className="sr-only">
          Course
        </label>
        <Select
          key={courses.data ? "loaded" : "loading"}
          id="quiz-filter-course"
          name="course"
          defaultValue={filters.courseId ?? ""}
          className="md:w-56"
        >
          <option value="">All courses</option>
          {(courses.data ?? []).map((course) => (
            <option key={course.id} value={course.id}>
              {course.title}
            </option>
          ))}
        </Select>
        <label htmlFor="quiz-filter-state" className="sr-only">
          State
        </label>
        <Select
          id="quiz-filter-state"
          name="state"
          defaultValue={filters.state ?? ""}
          className="md:w-44"
        >
          <option value="">Any state</option>
          {Object.entries(QUIZ_STATES).map(([value, state]) => (
            <option key={value} value={value}>
              {state.label}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          <Search aria-hidden="true" />
          Search
        </Button>
      </form>

      <QueryState
        query={query}
        what="quizzes"
        isEmpty={(data) => data.page.total === 0}
        empty={
          <EmptyState
            icon={<ClipboardCheck aria-hidden="true" />}
            title={filtered ? "No quizzes match" : "No quizzes yet"}
            description={
              filtered
                ? "Try a different search or clear the filters."
                : "Create the first quiz, add its questions, then publish it."
            }
            action={
              filtered ? (
                <Button asChild variant="secondary">
                  <Link href="/admin/quizzes">Clear filters</Link>
                </Button>
              ) : (
                <Button onClick={() => setCreating(true)}>New quiz</Button>
              )
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-3" aria-busy={query.isPlaceholderData || undefined}>
            <LocalZoneNote />
            {data.items.length === 0 ? (
              <EmptyState
                title="Nothing on this page"
                action={
                  <Button asChild variant="secondary">
                    <Link href={quizListHref({ ...filters, page: 1 })}>Go to the first page</Link>
                  </Button>
                }
              />
            ) : null}
            <DataTable
              caption="Quizzes"
              columns={columns}
              rows={data.items}
              rowKey={(quiz) => quiz.id}
              actions={(quiz) => (
                <Button asChild size="sm" variant="secondary">
                  <Link href={`/admin/quizzes/${quiz.id}`} aria-label={`Manage ${quiz.title}`}>
                    Manage
                  </Link>
                </Button>
              )}
            />
            <Pagination
              page={filters.page}
              pageSize={QUIZ_PAGE_SIZE}
              total={data.page.total}
              href={(page) => quizListHref({ ...filters, page })}
            />
          </div>
        )}
      </QueryState>

      <QuizFormDialog
        open={creating}
        onOpenChange={setCreating}
        onSaved={(quiz) => {
          toast.success(`${quiz.title} was created as a draft. Add its questions next.`);
          router.push(`/admin/quizzes/${quiz.id}`);
        }}
      />
    </div>
  );
}
