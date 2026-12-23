"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, fieldDescribedBy, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { isLockedError, leaveIfDeviceError, NOT_IN_COURSE } from "../home/access";

import { linkedInSchema, type LinkedInValues } from "@/lib/linkedin-url";

const HINT = "For example https://www.linkedin.com/in/your-name";

/** How many submissions of one kind may wait for review at a time. The API enforces it. */
export const PENDING_LIMIT = 3;

/**
 * The refusal for one submission too many. The API's own text gives no
 * number; if it ever does, that number is used.
 */
export function pendingLimitMessage(apiMessage: string): string {
  const reported = /\b(\d{1,2})\b/.exec(apiMessage)?.[1];
  return `You already have ${reported ?? PENDING_LIMIT} submissions waiting for review. You can send another once a trainer has reviewed one.`;
}

/** What to say when the API refuses a submission. */
export function submissionProblem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "too_many_pending") return pendingLimitMessage(error.message);
    if (isLockedError(error)) {
      return error.code === "not_enrolled"
        ? "Reviews are for enrolled students. Contact WINGZ Academy to enrol."
        : NOT_IN_COURSE;
    }
    if (error.kind === "rate_limited") return "Too many tries. Please wait a minute and try again.";
    if (!error.retryable) return error.message;
  }
  return "We could not send that. Check your connection and try again.";
}

export function LinkedInForm() {
  const router = useRouter();
  const toast = useToast();
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<LinkedInValues>({
    resolver: zodResolver(linkedInSchema),
    defaultValues: { url: "" },
    mode: "onTouched",
  });

  const send = useMutation({
    mutationFn: (values: LinkedInValues) =>
      unwrap(api.POST("/api/v1/reviews/linkedin", { body: { url: values.url } })),
    onSuccess: () => {
      reset();
      toast.success("Sent. A trainer will review your profile.");
      router.refresh();
    },
    onError: (error) => {
      if (leaveIfDeviceError(error)) return;
      // Field problems found by the API are shown on the field itself.
      if (error instanceof ApiError) {
        const field = error.details.find((d) => d.field === "url");
        if (field) setError("url", { message: field.message }, { shouldFocus: true });
      }
    },
  });

  const fieldError = errors.url?.message;
  const formError = send.isError && !fieldError ? submissionProblem(send.error) : null;

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit((values) => send.mutate(values))(event)}
      className="flex flex-col gap-4"
    >
      {formError ? <Alert tone="danger">{formError}</Alert> : null}
      <Field id="linkedin-url" label="Your LinkedIn profile link" hint={HINT} error={fieldError}>
        <Input
          id="linkedin-url"
          type="url"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://www.linkedin.com/in/…"
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldDescribedBy("linkedin-url", HINT, fieldError)}
          {...register("url")}
        />
      </Field>
      <div>
        <Button type="submit" loading={send.isPending}>
          <Send aria-hidden="true" />
          Send for review
        </Button>
      </div>
    </form>
  );
}
