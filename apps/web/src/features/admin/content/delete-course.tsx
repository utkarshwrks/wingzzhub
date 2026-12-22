"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { contentKeys } from "./data";
import { codeOf, messageOf } from "./shared/api-errors";
import { plural } from "./shared/format";

export interface CourseToDelete {
  id: string;
  title: string;
  is_published: boolean;
  module_count: number;
  lesson_count: number;
}

/**
 * Confirms deleting a course and says exactly what goes with it. A course
 * that students or quizzes depend on cannot be deleted; the dialog then
 * explains why and offers to unpublish it instead.
 */
export function DeleteCourseDialog({
  course,
  onClose,
  onDeleted,
}: {
  course: CourseToDelete | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  return (
    <Dialog open={course !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {course ? (
        <DialogContent
          title={`Delete ${course.title}?`}
          description={`This deletes the course with its ${plural(course.module_count, "module")} and ${plural(course.lesson_count, "lesson")}, including every file and link in them. Files are removed from storage. This cannot be undone.`}
        >
          <DeleteCourseBody course={course} onClose={onClose} onDeleted={onDeleted} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function DeleteCourseBody({
  course,
  onClose,
  onDeleted,
}: {
  course: CourseToDelete;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const path = { params: { path: { course_id: course.id } } };

  const settle = (message: string) => {
    void client.invalidateQueries({ queryKey: contentKeys.courses });
    toast.success(message);
    onClose();
  };

  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/admin/courses/{course_id}", path)),
    onSuccess: () => {
      settle(`${course.title} was deleted.`);
      onDeleted?.();
    },
  });
  const unpublish = useMutation({
    mutationFn: () =>
      unwrap(
        api.PATCH("/api/v1/admin/courses/{course_id}", { ...path, body: { is_published: false } }),
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: contentKeys.course(course.id) });
      settle(`${course.title} is now a draft. Students no longer see it.`);
    },
  });

  const inUse = codeOf(remove.error) === "course_in_use";
  const failure = unpublish.error ?? (inUse ? null : remove.error);

  return (
    <div className="flex flex-col gap-4">
      {inUse ? (
        <Alert tone="warning" title="This course cannot be deleted">
          Students are enrolled in it, or quizzes or other records belong to it, and deleting it
          would lose them.{" "}
          {course.is_published
            ? "Unpublish it instead: students stop seeing it and nothing is lost."
            : "It is already a draft, so students cannot see it. Nothing more is needed."}
        </Alert>
      ) : null}
      {failure ? <Alert tone="danger">{messageOf(failure)}</Alert> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">{inUse ? "Close" : "Cancel"}</Button>
        </DialogClose>
        {inUse ? (
          course.is_published ? (
            <Button loading={unpublish.isPending} onClick={() => unpublish.mutate()}>
              Unpublish instead
            </Button>
          ) : null
        ) : (
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete course
          </Button>
        )}
      </div>
    </div>
  );
}
