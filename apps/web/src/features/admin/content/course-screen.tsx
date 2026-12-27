"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Layers, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import {
  CatalogFormDialog,
  catalogCreateBody,
  catalogUpdateBody,
  courseUpdateBody,
  type CatalogValues,
} from "./catalog-form";
import {
  LEVELS,
  contentKeys,
  lessonsOfLevel,
  type CourseTree,
  type Lesson,
  type Level,
  type ModuleNode,
} from "./data";
import { DeleteCourseDialog } from "./delete-course";
import { applyFieldErrors, messageOf } from "./shared/api-errors";
import { SelectField, TextField } from "./shared/fields";
import { formatDuration, plural } from "./shared/format";
import { PublishButton } from "./shared/publish";
import { sortByIds } from "./shared/reorder";
import { ReorderList } from "./shared/reorder-list";
import { useOptimistic } from "./shared/use-optimistic";
import {
  courseVisibility,
  lessonVisibility,
  moduleVisibility,
  visibleLessonCount,
} from "./visibility";

const mapModule = (
  tree: CourseTree,
  moduleId: string,
  change: (courseModule: ModuleNode) => ModuleNode,
): CourseTree => ({
  ...tree,
  modules: tree.modules.map((m) => (m.id === moduleId ? change(m) : m)),
});

/** One course: its modules, and each module's lessons grouped by level. */
export function CourseScreen({ courseId }: { courseId: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const key = contentKeys.course(courseId);
  const [editingCourse, setEditingCourse] = useState(false);
  const [deletingCourse, setDeletingCourse] = useState(false);
  const [moduleForm, setModuleForm] = useState<{ module: ModuleNode | null } | null>(null);
  const [addLessonTo, setAddLessonTo] = useState<ModuleNode | null>(null);

  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/courses/{course_id}", { params: { path: { course_id: courseId } } }),
      ),
  });
  const stale = [contentKeys.courses];
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: contentKeys.courses }),
    ]);

  const publishCourse = useOptimistic<CourseTree, boolean>({
    queryKey: key,
    alsoInvalidate: stale,
    mutationFn: (next) =>
      unwrap(
        api.PATCH("/api/v1/admin/courses/{course_id}", {
          params: { path: { course_id: courseId } },
          body: { is_published: next },
        }),
      ),
    apply: (tree, next) => ({ ...tree, is_published: next }),
    done: (next) => (next ? "The course is published." : "The course is now a draft."),
  });

  const publishModule = useOptimistic<CourseTree, { id: string; next: boolean }>({
    queryKey: key,
    alsoInvalidate: stale,
    mutationFn: ({ id, next }) =>
      unwrap(
        api.PATCH("/api/v1/admin/modules/{module_id}", {
          params: { path: { module_id: id } },
          body: { is_published: next },
        }),
      ),
    apply: (tree, { id, next }) => mapModule(tree, id, (m) => ({ ...m, is_published: next })),
    done: ({ next }) => (next ? "The module is published." : "The module is now a draft."),
  });

  const publishLesson = useOptimistic<CourseTree, { lesson: Lesson; next: boolean }>({
    queryKey: key,
    alsoInvalidate: stale,
    mutationFn: ({ lesson, next }) =>
      unwrap(
        api.PATCH("/api/v1/admin/lessons/{lesson_id}", {
          params: { path: { lesson_id: lesson.id } },
          body: { is_published: next },
        }),
      ),
    apply: (tree, { lesson, next }) =>
      mapModule(tree, lesson.module_id, (m) => ({
        ...m,
        lessons: m.lessons.map((l) => (l.id === lesson.id ? { ...l, is_published: next } : l)),
      })),
    done: ({ next }) => (next ? "The lesson is published." : "The lesson is now a draft."),
  });

  const reorderModules = useOptimistic<CourseTree, string[]>({
    queryKey: key,
    mutationFn: (ids) =>
      unwrap(
        api.POST("/api/v1/admin/courses/{course_id}/modules/reorder", {
          params: { path: { course_id: courseId } },
          body: { ids },
        }),
      ),
    apply: (tree, ids) => ({ ...tree, modules: sortByIds(tree.modules, ids, (m) => m.id) }),
    failed: () => "The new order could not be saved. The old order is back.",
  });

  const reorderLessons = useOptimistic<CourseTree, { moduleId: string; ids: string[] }>({
    queryKey: key,
    // The complete, ordered list of the level's lessons.
    mutationFn: ({ moduleId, ids }) =>
      unwrap(
        api.POST("/api/v1/admin/modules/{module_id}/lessons/reorder", {
          params: { path: { module_id: moduleId } },
          body: { ids },
        }),
      ),
    apply: (tree, { moduleId, ids }) =>
      mapModule(tree, moduleId, (m) => ({ ...m, lessons: sortByIds(m.lessons, ids, (l) => l.id) })),
    failed: () => "The new order could not be saved. The old order is back.",
  });

  const removeModule = async (courseModule: ModuleNode) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/admin/modules/{module_id}", {
          params: { path: { module_id: courseModule.id } },
        }),
      );
      await refresh();
      toast.success(`${courseModule.title} was deleted.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  const removeLesson = async (lesson: Lesson) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/admin/lessons/{lesson_id}", {
          params: { path: { lesson_id: lesson.id } },
        }),
      );
      client.removeQueries({ queryKey: contentKeys.lesson(lesson.id) });
      await refresh();
      toast.success(`${lesson.title} was deleted.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  const saveCourse = async (values: CatalogValues) => {
    await unwrap(
      api.PATCH("/api/v1/admin/courses/{course_id}", {
        params: { path: { course_id: courseId } },
        body: courseUpdateBody(values),
      }),
    );
    await refresh();
    toast.success("Course saved.");
    setEditingCourse(false);
  };

  const saveModule = async (values: CatalogValues) => {
    const editing = moduleForm?.module ?? null;
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/admin/modules/{module_id}", {
          params: { path: { module_id: editing.id } },
          body: catalogUpdateBody(values),
        }),
      );
    } else {
      await unwrap(
        api.POST("/api/v1/admin/courses/{course_id}/modules", {
          params: { path: { course_id: courseId } },
          body: catalogCreateBody(values),
        }),
      );
    }
    await refresh();
    toast.success(editing ? "Module saved." : `${values.title} was added as a draft.`);
    setModuleForm(null);
  };

  return (
    <QueryState query={query} what="course">
      {(course) => {
        const visibility = courseVisibility(course.is_published);
        const counts = visibleLessonCount(course);
        return (
          <div className="flex flex-col gap-5">
            <PageHeader
              back={{ href: "/admin/content", label: "All courses" }}
              title={course.icon ? `${course.icon} ${course.title}` : course.title}
              description={course.description || undefined}
              actions={
                <>
                  <PublishButton
                    published={course.is_published}
                    name="course"
                    onToggle={(next) => publishCourse.mutate(next)}
                  />
                  <Button size="sm" variant="secondary" onClick={() => setEditingCourse(true)}>
                    <Pencil aria-hidden="true" />
                    Edit course
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setDeletingCourse(true)}>
                    <Trash2 aria-hidden="true" />
                    Delete course
                  </Button>
                </>
              }
            />

            <Alert
              tone={visibility.visible ? "success" : "warning"}
              title={visibility.visible ? "This course is published" : "This course is a draft"}
              live={false}
            >
              {visibility.reason}{" "}
              {counts.total > 0
                ? `Right now students can open ${counts.visible} of ${plural(counts.total, "lesson")}.`
                : null}
            </Alert>

            <section aria-labelledby="modules-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="modules-heading" className="text-xl font-semibold">
                  Modules
                </h2>
                <Button onClick={() => setModuleForm({ module: null })}>
                  <Plus aria-hidden="true" />
                  Add module
                </Button>
              </div>

              {course.modules.length === 0 ? (
                <EmptyState
                  icon={<Layers aria-hidden="true" />}
                  title="No modules yet"
                  description="A module groups lessons on one topic. Add the first one."
                />
              ) : (
                <ReorderList
                  label="Modules"
                  items={course.modules}
                  getId={(m) => m.id}
                  getName={(m) => m.title}
                  onReorder={(ids) => reorderModules.mutate(ids)}
                  className="gap-4"
                >
                  {(courseModule) => (
                    <ModuleCard
                      course={course}
                      courseModule={courseModule}
                      onPublish={(next) => publishModule.mutate({ id: courseModule.id, next })}
                      onEdit={() => setModuleForm({ module: courseModule })}
                      onDelete={() => removeModule(courseModule)}
                      onAddLesson={() => setAddLessonTo(courseModule)}
                      onPublishLesson={(lesson, next) => publishLesson.mutate({ lesson, next })}
                      onDeleteLesson={removeLesson}
                      onReorderLessons={(ids) =>
                        reorderLessons.mutate({ moduleId: courseModule.id, ids })
                      }
                    />
                  )}
                </ReorderList>
              )}
            </section>

            <CatalogFormDialog
              what="course"
              open={editingCourse}
              onOpenChange={setEditingCourse}
              initial={course}
              onSubmit={saveCourse}
            />
            <CatalogFormDialog
              what="module"
              open={moduleForm !== null}
              onOpenChange={(open) => (open ? undefined : setModuleForm(null))}
              initial={moduleForm?.module ?? undefined}
              onSubmit={saveModule}
            />
            <DeleteCourseDialog
              course={
                deletingCourse
                  ? {
                      id: course.id,
                      title: course.title,
                      is_published: course.is_published,
                      module_count: course.modules.length,
                      lesson_count: counts.total,
                    }
                  : null
              }
              onClose={() => setDeletingCourse(false)}
              onDeleted={() => router.replace("/admin/content")}
            />
            <AddLessonDialog
              courseModule={addLessonTo}
              onClose={() => setAddLessonTo(null)}
              onCreated={async (lesson) => {
                await refresh();
                toast.success(`${lesson.title} was added as a draft.`);
                router.push(`/admin/content/lessons/${lesson.id}`);
              }}
            />
          </div>
        );
      }}
    </QueryState>
  );
}

function ModuleCard({
  course,
  courseModule,
  onPublish,
  onEdit,
  onDelete,
  onAddLesson,
  onPublishLesson,
  onDeleteLesson,
  onReorderLessons,
}: {
  course: CourseTree;
  courseModule: ModuleNode;
  onPublish: (next: boolean) => void;
  onEdit: () => void;
  onDelete: () => Promise<unknown>;
  onAddLesson: () => void;
  onPublishLesson: (lesson: Lesson, next: boolean) => void;
  onDeleteLesson: (lesson: Lesson) => Promise<unknown>;
  onReorderLessons: (ids: string[]) => void;
}) {
  const visibility = moduleVisibility({
    course: course.is_published,
    module: courseModule.is_published,
  });
  const files = courseModule.lessons.reduce((sum, lesson) => sum + lesson.assets.length, 0);
  const headingId = `module-${courseModule.id}`;

  return (
    <section
      aria-labelledby={headingId}
      className="border-border bg-surface shadow-card rounded-lg border"
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={headingId} tabIndex={-1} className="min-w-0 text-lg font-semibold break-words">
            {courseModule.icon ? `${courseModule.icon} ` : null}
            {courseModule.title}
          </h3>
          <Badge
            tone={
              visibility.visible ? "success" : courseModule.is_published ? "warning" : "neutral"
            }
          >
            {visibility.label}
          </Badge>
        </div>
        {courseModule.description ? (
          <p className="text-muted text-sm">{courseModule.description}</p>
        ) : null}
        {visibility.visible ? null : <p className="text-muted text-sm">{visibility.reason}</p>}
        <div className="flex flex-wrap gap-2">
          <PublishButton
            published={courseModule.is_published}
            name={courseModule.title}
            onToggle={onPublish}
          />
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Edit ${courseModule.title}`}
            onClick={onEdit}
          >
            <Pencil aria-hidden="true" />
            Edit
          </Button>
          <ConfirmButton
            size="sm"
            variant="secondary"
            aria-label={`Delete ${courseModule.title}`}
            title={`Delete ${courseModule.title}?`}
            description={`This deletes the module with its ${plural(courseModule.lessons.length, "lesson")} and their ${plural(files, "file or link", "files and links")}. Files are removed from storage. This cannot be undone.`}
            confirmLabel="Delete module"
            onConfirm={onDelete}
          >
            <Trash2 aria-hidden="true" />
            Delete
          </ConfirmButton>
        </div>
      </div>

      <div className="border-border flex flex-col gap-4 border-t p-4">
        {courseModule.lessons.length === 0 ? (
          <p className="text-muted text-sm">No lessons in this module yet.</p>
        ) : (
          LEVELS.map((level) => {
            const lessons = lessonsOfLevel(courseModule, level.value);
            if (lessons.length === 0) return null;
            return (
              <div key={level.value} className="flex flex-col gap-1">
                <h4 className="text-muted text-sm font-semibold tracking-wide uppercase">
                  {level.label} · {plural(lessons.length, "lesson")}
                </h4>
                <ReorderList
                  label={`${level.label} lessons of ${courseModule.title}`}
                  items={lessons}
                  getId={(lesson) => lesson.id}
                  getName={(lesson) => lesson.title}
                  onReorder={onReorderLessons}
                  className="divide-border divide-y"
                  itemClassName="py-2"
                >
                  {(lesson) => (
                    <LessonRow
                      lesson={lesson}
                      coursePublished={course.is_published}
                      modulePublished={courseModule.is_published}
                      onPublish={(next) => onPublishLesson(lesson, next)}
                      onDelete={() => onDeleteLesson(lesson)}
                      // The row is gone after deleting: focus goes to the module's heading.
                      focusAfterDelete={() => document.getElementById(headingId)}
                    />
                  )}
                </ReorderList>
              </div>
            );
          })
        )}
        <div>
          <Button size="sm" variant="secondary" onClick={onAddLesson}>
            <Plus aria-hidden="true" />
            Add lesson
          </Button>
        </div>
      </div>
    </section>
  );
}

function LessonRow({
  lesson,
  coursePublished,
  modulePublished,
  onPublish,
  onDelete,
  focusAfterDelete,
}: {
  lesson: Lesson;
  coursePublished: boolean;
  modulePublished: boolean;
  onPublish: (next: boolean) => void;
  onDelete: () => Promise<unknown>;
  focusAfterDelete: () => HTMLElement | null;
}) {
  const visibility = lessonVisibility({
    course: coursePublished,
    module: modulePublished,
    lesson: lesson.is_published,
  });
  const meta = [
    plural(lesson.assets.length, "file or link", "files and links"),
    lesson.duration_seconds != null ? formatDuration(lesson.duration_seconds) : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/admin/content/lessons/${lesson.id}`}
            className="font-medium break-words underline-offset-4 hover:underline"
          >
            {lesson.title}
          </Link>
          <Badge
            tone={visibility.visible ? "success" : lesson.is_published ? "warning" : "neutral"}
            title={visibility.reason}
          >
            {visibility.label}
          </Badge>
        </div>
        <p className="text-muted text-sm">{meta.join(" · ")}</p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <PublishButton published={lesson.is_published} name={lesson.title} onToggle={onPublish} />
        <Button asChild size="sm" variant="secondary">
          <Link href={`/admin/content/lessons/${lesson.id}`} aria-label={`Edit ${lesson.title}`}>
            <FileText aria-hidden="true" />
            Edit
          </Link>
        </Button>
        <ConfirmButton
          size="sm"
          variant="secondary"
          aria-label={`Delete ${lesson.title}`}
          title={`Delete ${lesson.title}?`}
          description={`This deletes the lesson with its notes and its ${plural(lesson.assets.length, "file or link", "files and links")}. Files are removed from storage. This cannot be undone.`}
          confirmLabel="Delete lesson"
          onConfirm={onDelete}
          returnFocusTo={focusAfterDelete}
        >
          <Trash2 aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Delete</span>
        </ConfirmButton>
      </div>
    </div>
  );
}

export const newLessonSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter a title.")
    .max(200, "Keep the title under 200 characters."),
  level: z.enum(["basic", "intermediate", "advanced"]),
});

type NewLessonValues = z.infer<typeof newLessonSchema>;

function AddLessonDialog({
  courseModule,
  onClose,
  onCreated,
}: {
  courseModule: ModuleNode | null;
  onClose: () => void;
  onCreated: (lesson: { id: string; title: string }) => Promise<void>;
}) {
  return (
    <Dialog open={courseModule !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {courseModule ? (
        <DialogContent
          title="New lesson"
          description={`In ${courseModule.title}. It starts as a draft; you add the notes and files next.`}
        >
          <AddLessonForm moduleId={courseModule.id} onCreated={onCreated} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function AddLessonForm({
  moduleId,
  onCreated,
}: {
  moduleId: string;
  onCreated: (lesson: { id: string; title: string }) => Promise<void>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<NewLessonValues>({
    resolver: zodResolver(newLessonSchema),
    defaultValues: { title: "", level: "basic" satisfies Level },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const lesson = await unwrap(
        api.POST("/api/v1/admin/modules/{module_id}/lessons", {
          params: { path: { module_id: moduleId } },
          body: { ...values, summary: "", body: "", is_published: false },
        }),
      );
      await onCreated(lesson);
    } catch (error) {
      if (!applyFieldErrors(error, setError, { title: "title", level: "level" })) {
        setProblem(messageOf(error));
      }
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="new-lesson-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <SelectField
        id="new-lesson-level"
        label="Level"
        hint="Lessons are grouped by level inside the module."
        error={errors.level?.message}
        {...register("level")}
      >
        {LEVELS.map((level) => (
          <option key={level.value} value={level.value}>
            {level.label}
          </option>
        ))}
      </SelectField>
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          Create and open
        </Button>
      </div>
    </form>
  );
}
