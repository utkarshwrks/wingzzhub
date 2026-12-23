"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { api, unwrap } from "@/lib/api/client";

import { LEVELS, contentKeys } from "../content/data";
import { applyFieldErrors, codeOf, messageOf } from "../content/shared/api-errors";
import { SelectField, TextField } from "../content/shared/fields";
import { isoToLocalInput, localInputToIso } from "../content/shared/format";
import { useLocalZone } from "../content/shared/local-zone";
import type { Quiz } from "./data";

const moment = (message: string) =>
  z.string().refine((value) => localInputToIso(value) !== null, message);

/** Shape and friendly messages only. The API validates everything again. */
export const quizSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Enter a title.")
      .max(200, "Keep the title under 200 characters."),
    course_id: z.string().min(1, "Choose a course."),
    level: z.enum(["all", "basic", "intermediate", "advanced"]),
    starts_at: moment("Choose the date and time the quiz opens."),
    ends_at: moment("Choose the date and time the quiz closes."),
    duration_minutes: z.string().refine((value) => {
      const minutes = Number(value);
      return /^\d{1,3}$/.test(value.trim()) && minutes >= 1 && minutes <= 180;
    }, "Enter a whole number of minutes, from 1 to 180."),
  })
  .refine(
    (values) => {
      const opens = localInputToIso(values.starts_at);
      const closes = localInputToIso(values.ends_at);
      return !opens || !closes || new Date(closes).getTime() > new Date(opens).getTime();
    },
    { path: ["ends_at"], message: "The closing time must be after the opening time." },
  );

export type QuizValues = z.infer<typeof quizSchema>;

/** The request body for the form's values: local times become ISO timestamps with this device's offset. */
export function quizBody(values: QuizValues) {
  return {
    title: values.title,
    course_id: values.course_id,
    level: values.level === "all" ? null : values.level,
    starts_at: localInputToIso(values.starts_at) ?? "",
    ends_at: localInputToIso(values.ends_at) ?? "",
    duration_minutes: Number(values.duration_minutes),
  };
}

export function QuizFormDialog({
  open,
  onOpenChange,
  quiz,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present when editing. */
  quiz?: Quiz;
  onSaved: (quiz: Quiz) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={quiz ? "Edit quiz" : "New quiz"}
        description={
          quiz ? undefined : "A new quiz is a draft. Add its questions, then publish it."
        }
        className="sm:max-w-lg"
      >
        <QuizForm quiz={quiz} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  );
}

function QuizForm({ quiz, onSaved }: { quiz?: Quiz; onSaved: (quiz: Quiz) => void }) {
  const zone = useLocalZone();
  const [problem, setProblem] = useState<string | null>(null);
  const courses = useQuery({
    queryKey: contentKeys.courses,
    queryFn: () => unwrap(api.GET("/api/v1/admin/courses")),
  });
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<QuizValues>({
    resolver: zodResolver(quizSchema),
    defaultValues: {
      title: quiz?.title ?? "",
      course_id: quiz?.course_id ?? "",
      level: quiz ? (quiz.level ?? "all") : "all",
      starts_at: isoToLocalInput(quiz?.starts_at),
      ends_at: isoToLocalInput(quiz?.ends_at),
      duration_minutes: quiz ? String(quiz.duration_minutes) : "15",
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    const body = quizBody(values);
    try {
      const saved = quiz
        ? await unwrap(
            api.PATCH("/api/v1/admin/quizzes/{quiz_id}", {
              params: { path: { quiz_id: quiz.id } },
              body: {
                ...body,
                // The course is only sent when it changes: moving a quiz that has attempts is refused.
                course_id: body.course_id === quiz.course_id ? undefined : body.course_id,
              },
            }),
          )
        : await unwrap(api.POST("/api/v1/admin/quizzes", { body }));
      onSaved(saved);
    } catch (error) {
      if (codeOf(error) === "quiz_has_attempts") {
        setError("course_id", {
          type: "server",
          message: "Students have already started this quiz, so it cannot move to another course.",
        });
        return;
      }
      const placed = applyFieldErrors(error, setError, {
        title: "title",
        course_id: "course_id",
        level: "level",
        starts_at: "starts_at",
        ends_at: "ends_at",
        duration_minutes: "duration_minutes",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  const timeHint = zone ? `Your time zone: ${zone}` : "In your device's time zone.";
  // The quiz's own course stays selectable even if the course list could not be loaded.
  const options = courses.data ?? [];
  const missingOwn = quiz && !options.some((course) => course.id === quiz.course_id);

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {courses.isError ? (
        <Alert tone="danger">
          The list of courses could not be loaded.{" "}
          <button type="button" className="underline" onClick={() => void courses.refetch()}>
            Try again
          </button>
        </Alert>
      ) : null}
      <TextField
        id="quiz-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField
          id="quiz-course"
          label="Course"
          disabled={courses.isPending}
          error={errors.course_id?.message}
          {...register("course_id")}
        >
          <option value="">{courses.isPending ? "Loading courses…" : "Choose a course"}</option>
          {missingOwn ? <option value={quiz.course_id}>{quiz.course_title}</option> : null}
          {options.map((course) => (
            <option key={course.id} value={course.id}>
              {course.title}
              {course.is_published ? "" : " (draft)"}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="quiz-level"
          label="For"
          hint="Which students of the course get this quiz."
          error={errors.level?.message}
          {...register("level")}
        >
          <option value="all">All levels</option>
          {LEVELS.map((level) => (
            <option key={level.value} value={level.value}>
              {level.label} only
            </option>
          ))}
        </SelectField>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          id="quiz-opens"
          label="Opens"
          type="datetime-local"
          hint={timeHint}
          error={errors.starts_at?.message}
          {...register("starts_at")}
        />
        <TextField
          id="quiz-closes"
          label="Closes"
          type="datetime-local"
          hint={timeHint}
          error={errors.ends_at?.message}
          {...register("ends_at")}
        />
      </div>
      <TextField
        id="quiz-duration"
        label="Time allowed (minutes)"
        hint="How long each student gets once they start. 1 to 180."
        inputMode="numeric"
        autoComplete="off"
        fieldClassName="max-w-64"
        error={errors.duration_minutes?.message}
        {...register("duration_minutes")}
      />
      {quiz && quiz.attempt_count > 0 ? (
        <Alert tone="info" live={false}>
          Changing the times or the time allowed does not move the deadline of an attempt that has
          already started.
        </Alert>
      ) : null}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          {quiz ? "Save changes" : "Create quiz"}
        </Button>
      </div>
    </form>
  );
}
