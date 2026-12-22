"use client";

import { useMutation } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { leaveIfDeviceError } from "../home/access";

function record(lessonId: string, completed: boolean) {
  return unwrap(
    api.POST("/api/v1/lessons/{lesson_id}/progress", {
      params: { path: { lesson_id: lessonId } },
      body: { completed },
    }),
  );
}

/**
 * Tells the API the lesson was opened (once), and lets the student mark it
 * complete. The course percentage shown afterwards is the API's own figure.
 */
export function LessonProgress({
  lessonId,
  started,
  completed,
}: {
  lessonId: string;
  started: boolean;
  completed: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const opened = useRef(false);

  useEffect(() => {
    if (started || completed || opened.current) return;
    opened.current = true;
    // Best effort: a missed "started" mark is harmless and is set again by
    // playing a file or completing the lesson.
    record(lessonId, false).catch((error: unknown) => void leaveIfDeviceError(error));
  }, [lessonId, started, completed]);

  const complete = useMutation({
    mutationFn: () => record(lessonId, true),
    onSuccess: (result) => {
      toast.success(`Lesson complete. You have finished ${result.course.percent}% of the course.`);
      router.refresh();
    },
    onError: (error) => {
      if (leaveIfDeviceError(error)) return;
      toast.error(
        error instanceof ApiError && !error.retryable
          ? error.message
          : "We could not save that. Check your connection and try again.",
      );
    },
  });

  if (completed || complete.isSuccess) {
    return (
      <p className="text-success flex min-h-11 items-center gap-2 font-semibold">
        <CircleCheck className="size-5" aria-hidden="true" />
        Completed
      </p>
    );
  }
  return (
    <Button loading={complete.isPending} onClick={() => complete.mutate()}>
      <CircleCheck aria-hidden="true" />
      Mark as complete
    </Button>
  );
}
