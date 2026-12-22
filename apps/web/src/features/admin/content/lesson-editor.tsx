"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { LEVELS, contentKeys, type Asset, type LessonDetail } from "./data";
import { LessonAssets } from "./lesson-assets";
import { LessonUploads } from "./lesson-uploads";
import { applyFieldErrors, messageOf } from "./shared/api-errors";
import { SelectField, TextField, TextareaField } from "./shared/fields";
import { durationToInput, parseDurationInput } from "./shared/format";
import { PublishButton } from "./shared/publish";
import { useOptimistic } from "./shared/use-optimistic";
import { useUnsavedGuard } from "./shared/use-unsaved-guard";
import { lessonVisibility } from "./visibility";

const BODY_LIMIT = 100_000;

/** Shape and friendly messages only. The API validates everything again. */
export const lessonSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter a title.")
    .max(200, "Keep the title under 200 characters."),
  level: z.enum(["basic", "intermediate", "advanced"]),
  summary: z.string().trim().max(1000, "Keep the summary under 1,000 characters."),
  duration: z
    .string()
    .refine(
      (value) => parseDurationInput(value) !== undefined,
      "Enter minutes, or minutes:seconds, for example 12 or 12:30.",
    ),
  body: z.string().max(BODY_LIMIT, "Notes can be up to 100,000 characters."),
});

export type LessonValues = z.infer<typeof lessonSchema>;

const valuesOf = (lesson: LessonDetail): LessonValues => ({
  title: lesson.title,
  level: lesson.level,
  summary: lesson.summary,
  duration: durationToInput(lesson.duration_seconds),
  body: lesson.body,
});

export function LessonEditor({ lessonId }: { lessonId: string }) {
  const query = useQuery({
    queryKey: contentKeys.lesson(lessonId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/lessons/{lesson_id}", { params: { path: { lesson_id: lessonId } } }),
      ),
    // The editor owns this copy while it is open (a background reload must
    // never replace what is being typed), and loads a fresh one every visit.
    staleTime: Infinity,
    gcTime: 0,
  });
  // Once loaded, the editor stays up even if a later reload fails: unsaved text is never dropped.
  if (query.data) return <Editor key={query.data.id} lesson={query.data} />;
  return (
    <QueryState query={query} what="lesson">
      {(lesson) => <Editor key={lesson.id} lesson={lesson} />}
    </QueryState>
  );
}

function Editor({ lesson }: { lesson: LessonDetail }) {
  const client = useQueryClient();
  const toast = useToast();
  const key = contentKeys.lesson(lesson.id);
  const courseKey = contentKeys.course(lesson.course_id);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // The course is only needed to say truthfully what students can see.
  const course = useQuery({
    queryKey: courseKey,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/courses/{course_id}", {
          params: { path: { course_id: lesson.course_id } },
        }),
      ),
  });
  const courseModule = course.data?.modules.find((m) => m.id === lesson.module_id);

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<LessonValues>({
    resolver: zodResolver(lessonSchema),
    defaultValues: valuesOf(lesson),
  });
  const bodyLength = useWatch({ control, name: "body" }).length;

  useUnsavedGuard(
    isDirty || uploading,
    uploading
      ? "A file is still uploading. If you leave now the upload stops. Leave this page?"
      : "This lesson has changes that are not saved. Leave without saving?",
  );

  // Ctrl+S / Cmd+S saves, as in any editor.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        formRef.current?.requestSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const publish = useOptimistic<LessonDetail, boolean>({
    queryKey: key,
    alsoInvalidate: [courseKey, contentKeys.courses],
    mutationFn: (next) =>
      unwrap(
        api.PATCH("/api/v1/admin/lessons/{lesson_id}", {
          params: { path: { lesson_id: lesson.id } },
          body: { is_published: next },
        }),
      ),
    apply: (current, next) => ({ ...current, is_published: next }),
    done: (next) => (next ? "The lesson is published." : "The lesson is now a draft."),
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const saved = await unwrap(
        api.PATCH("/api/v1/admin/lessons/{lesson_id}", {
          params: { path: { lesson_id: lesson.id } },
          body: {
            title: values.title,
            level: values.level,
            summary: values.summary,
            body: values.body,
            duration_seconds: parseDurationInput(values.duration) ?? null,
          },
        }),
      );
      client.setQueryData<LessonDetail>(key, (current) => ({
        ...saved,
        // Keep the publish state and files as shown: they are saved on their own.
        is_published: current?.is_published ?? saved.is_published,
        assets: current?.assets ?? saved.assets,
      }));
      void client.invalidateQueries({ queryKey: courseKey });
      reset(valuesOf(saved));
      toast.success("Lesson saved.");
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        title: "title",
        level: "level",
        summary: "summary",
        body: "body",
        duration_seconds: "duration",
      });
      setProblem(placed ? "Some fields need a change. Nothing was saved." : messageOf(error));
    }
  });

  const lessonId = lesson.id;
  const courseId = lesson.course_id;
  const onAttached = useCallback(
    (asset: Asset) => {
      client.setQueryData<LessonDetail>(contentKeys.lesson(lessonId), (current) =>
        current && !current.assets.some((a) => a.id === asset.id)
          ? { ...current, assets: [...current.assets, asset] }
          : current,
      );
      void client.invalidateQueries({ queryKey: contentKeys.course(courseId) });
      toast.success(`${asset.title} was added to the lesson.`);
    },
    [client, toast, lessonId, courseId],
  );

  const visibility = lessonVisibility({
    course: course.data?.is_published ?? true,
    module: courseModule?.is_published ?? true,
    lesson: lesson.is_published,
  });
  const contextKnown = Boolean(course.data && courseModule);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={{
          href: `/admin/content/${lesson.course_id}`,
          label: course.data ? course.data.title : "Back to the course",
        }}
        title={lesson.title}
        description={courseModule ? `Lesson in ${courseModule.title}` : "Lesson"}
        actions={
          <PublishButton
            published={lesson.is_published}
            name="lesson"
            onToggle={(next) => publish.mutate(next)}
          />
        }
      />

      <Alert
        tone={
          visibility.visible && contextKnown ? "success" : lesson.is_published ? "warning" : "info"
        }
        title={contextKnown || !lesson.is_published ? visibility.label : "Published"}
        live={false}
      >
        {contextKnown || !lesson.is_published
          ? visibility.reason
          : "This lesson is published. Students see it only if its module and its course are published too; that could not be checked just now."}
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Lesson</CardTitle>
          {isDirty ? (
            <span className="text-warning text-sm font-medium" role="status">
              Unsaved changes
            </span>
          ) : null}
        </CardHeader>
        <CardBody>
          <form
            ref={formRef}
            onSubmit={(event) => void submit(event)}
            noValidate
            className="flex flex-col gap-4"
          >
            {problem ? <Alert tone="danger">{problem}</Alert> : null}
            <TextField
              id="lesson-title"
              label="Title"
              autoComplete="off"
              error={errors.title?.message}
              {...register("title")}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                id="lesson-level"
                label="Level"
                error={errors.level?.message}
                {...register("level")}
              >
                {LEVELS.map((level) => (
                  <option key={level.value} value={level.value}>
                    {level.label}
                  </option>
                ))}
              </SelectField>
              <TextField
                id="lesson-duration"
                label="Length"
                optional
                hint="Minutes, or minutes:seconds. For example 12 or 12:30."
                inputMode="numeric"
                autoComplete="off"
                error={errors.duration?.message}
                {...register("duration")}
              />
            </div>
            <TextareaField
              id="lesson-summary"
              label="Summary"
              optional
              hint="One or two lines shown in the lesson list."
              rows={2}
              error={errors.summary?.message}
              {...register("summary")}
            />
            <TextareaField
              id="lesson-body"
              label="Notes"
              optional
              hint={`Plain text, shown to students exactly as typed. ${bodyLength.toLocaleString("en-IN")} of ${BODY_LIMIT.toLocaleString("en-IN")} characters.`}
              rows={18}
              className="min-h-80"
              error={errors.body?.message}
              {...register("body")}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
                Save lesson
              </Button>
              {isDirty ? (
                <Button variant="ghost" disabled={isSubmitting} onClick={() => reset()}>
                  Discard changes
                </Button>
              ) : (
                <span className="text-muted text-sm">All changes are saved.</span>
              )}
            </div>
          </form>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Files and links</CardTitle>
        </CardHeader>
        <CardBody className="flex flex-col gap-6">
          <LessonAssets lesson={lesson} />
          <div className="border-border border-t pt-5">
            <LessonUploads
              lessonId={lesson.id}
              onAttached={onAttached}
              onBusyChange={setUploading}
            />
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
