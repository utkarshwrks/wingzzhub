"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, GraduationCap, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import {
  CatalogFormDialog,
  catalogCreateBody,
  catalogUpdateBody,
  type CatalogValues,
} from "./catalog-form";
import { CleanupUploads } from "./cleanup-uploads";
import { contentKeys, type CourseCard } from "./data";
import { DeleteCourseDialog } from "./delete-course";
import { plural } from "./shared/format";
import { PublishBadge, PublishButton } from "./shared/publish";
import { sortByIds } from "./shared/reorder";
import { ReorderList } from "./shared/reorder-list";
import { useOptimistic } from "./shared/use-optimistic";

export function CoursesScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CourseCard | null>(null);
  const [deleting, setDeleting] = useState<CourseCard | null>(null);

  const query = useQuery({
    queryKey: contentKeys.courses,
    queryFn: () => unwrap(api.GET("/api/v1/admin/courses")),
  });

  const publish = useOptimistic<CourseCard[], { course: CourseCard; next: boolean }>({
    queryKey: contentKeys.courses,
    mutationFn: ({ course, next }) =>
      unwrap(
        api.PATCH("/api/v1/admin/courses/{course_id}", {
          params: { path: { course_id: course.id } },
          body: { is_published: next },
        }),
      ),
    apply: (courses, { course, next }) =>
      courses.map((c) => (c.id === course.id ? { ...c, is_published: next } : c)),
    done: ({ course, next }) =>
      next
        ? `${course.title} is published. Students can see it.`
        : `${course.title} is now a draft. Students no longer see it.`,
  });

  const reorder = useOptimistic<CourseCard[], string[]>({
    queryKey: contentKeys.courses,
    mutationFn: (ids) => unwrap(api.POST("/api/v1/admin/courses/reorder", { body: { ids } })),
    apply: (courses, ids) => sortByIds(courses, ids, (c) => c.id),
    failed: () => "The new order could not be saved. The old order is back.",
  });

  const create = async (values: CatalogValues) => {
    const course = await unwrap(
      api.POST("/api/v1/admin/courses", { body: catalogCreateBody(values) }),
    );
    await client.invalidateQueries({ queryKey: contentKeys.courses });
    toast.success(`${course.title} was created as a draft.`);
    setCreating(false);
  };

  const update = async (values: CatalogValues) => {
    if (!editing) return;
    await unwrap(
      api.PATCH("/api/v1/admin/courses/{course_id}", {
        params: { path: { course_id: editing.id } },
        body: catalogUpdateBody(values),
      }),
    );
    await Promise.all([
      client.invalidateQueries({ queryKey: contentKeys.courses }),
      client.invalidateQueries({ queryKey: contentKeys.course(editing.id) }),
    ]);
    toast.success("Course saved.");
    setEditing(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Content"
        description="Courses, their modules and lessons. Drafts are visible only here."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            New course
          </Button>
        }
      />

      <QueryState
        query={query}
        what="courses"
        isEmpty={(courses) => courses.length === 0}
        empty={
          <EmptyState
            icon={<GraduationCap aria-hidden="true" />}
            title="No courses yet"
            description="Create the first course, then add its modules and lessons."
            action={<Button onClick={() => setCreating(true)}>New course</Button>}
          />
        }
      >
        {(courses) => (
          <section aria-labelledby="courses-heading" className="flex flex-col gap-2">
            <h2 id="courses-heading" className="sr-only">
              Courses
            </h2>
            {courses.length > 1 ? (
              <p className="text-muted text-sm">
                Students see courses in this order. Use the arrows to change it.
              </p>
            ) : null}
            <ReorderList
              label="Courses"
              items={courses}
              getId={(course) => course.id}
              getName={(course) => course.title}
              onReorder={(ids) => reorder.mutate(ids)}
              className="gap-3"
            >
              {(course) => (
                <div className="border-border bg-surface rounded-lg border p-4">
                  <Link
                    href={`/admin/content/${course.id}`}
                    className="group flex items-start gap-3"
                  >
                    {course.icon ? (
                      <span aria-hidden="true" className="text-2xl leading-none">
                        {course.icon}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold break-words group-hover:underline">
                          {course.title}
                        </span>
                        <PublishBadge published={course.is_published} />
                      </span>
                      <span className="text-muted mt-1 block text-sm">
                        {plural(course.module_count, "module")} ·{" "}
                        {plural(course.lesson_count, "lesson")} · {course.published_lesson_count}{" "}
                        published
                      </span>
                      {!course.is_published && course.published_lesson_count > 0 ? (
                        <span className="text-warning mt-1 block text-sm">
                          The course is a draft, so students cannot see its published lessons.
                        </span>
                      ) : null}
                    </span>
                    <ChevronRight
                      className="text-muted mt-0.5 size-5 shrink-0"
                      aria-hidden="true"
                    />
                  </Link>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <PublishButton
                      published={course.is_published}
                      name={course.title}
                      onToggle={(next) => publish.mutate({ course, next })}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Edit ${course.title}`}
                      onClick={() => setEditing(course)}
                    >
                      <Pencil aria-hidden="true" />
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Delete ${course.title}`}
                      onClick={() => setDeleting(course)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete
                    </Button>
                  </div>
                </div>
              )}
            </ReorderList>
          </section>
        )}
      </QueryState>

      <CleanupUploads />

      <CatalogFormDialog
        what="course"
        open={creating}
        onOpenChange={setCreating}
        onSubmit={create}
      />
      <CatalogFormDialog
        what="course"
        open={editing !== null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
        initial={editing ?? undefined}
        onSubmit={update}
      />
      <DeleteCourseDialog course={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
