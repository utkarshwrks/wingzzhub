"use client";

import { CircleCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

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

  // One plain request, so this page does not need the data-fetching library.
  // `sending` is set in the same tick as the tap: a second tap before the
  // button has been drawn as busy must not send a second request.
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const sending = useRef(false);

  async function complete() {
    if (sending.current) return;
    sending.current = true;
    setState("saving");
    try {
      const result = await record(lessonId, true);
      setState("saved");
      toast.success(`Lesson complete. You have finished ${result.course.percent}% of the course.`);
      router.refresh();
    } catch (error) {
      setState("idle");
      if (leaveIfDeviceError(error)) return;
      toast.error(
        error instanceof ApiError && !error.retryable
          ? error.message
          : "We could not save that. Check your connection and try again.",
      );
    } finally {
      sending.current = false;
    }
  }

  if (completed || state === "saved") {
    return (
      <p className="text-success flex min-h-11 items-center gap-2 font-semibold">
        <CircleCheck className="size-5" aria-hidden="true" />
        Completed
      </p>
    );
  }
  return (
    <Button loading={state === "saving"} onClick={() => void complete()}>
      <CircleCheck aria-hidden="true" />
      Mark as complete
    </Button>
  );
}
