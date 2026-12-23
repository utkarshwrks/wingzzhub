"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

/** Shape and friendly messages only. The API validates everything again. */
const schema = z.object({
  full_name: z.string().trim().min(2, "Enter the student's full name.").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  phone: z
    .string()
    .trim()
    .max(20)
    .refine((v) => v === "" || /^[+\d][\d\s-]{6,19}$/.test(v), "Enter a valid phone number."),
  courses: z
    .record(
      z.string(),
      z.object({
        selected: z.boolean(),
        fee: z.string().trim(),
        access_until: z.string(),
      }),
    )
    .refine((v) => Object.values(v).some((c) => c.selected), "Choose at least one course.")
    .refine(
      (v) => Object.values(v).every((c) => !c.selected || /^\d{1,8}(\.\d{1,2})?$/.test(c.fee)),
      "Enter the fee for each chosen course, in rupees.",
    ),
});

type Values = z.infer<typeof schema>;

export function AddStudentForm({ courses }: { courses: { id: string; title: string }[] }) {
  // One key per form fill: a double tap or a retry on a bad connection cannot
  // create the student twice.
  const idempotencyKey = useRef(crypto.randomUUID());
  const [copied, setCopied] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    reset,
    trigger,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      full_name: "",
      email: "",
      phone: "",
      courses: Object.fromEntries(
        courses.map((c) => [c.id, { selected: false, fee: "", access_until: "" }]),
      ),
    },
  });

  const create = useMutation({
    // The answer carries a one-time password: it is dropped from the request
    // cache the moment this view lets go of it, not kept for minutes.
    gcTime: 0,
    mutationFn: (values: Values) =>
      unwrap(
        api.POST("/api/v1/admin/students", {
          params: { header: { "Idempotency-Key": idempotencyKey.current } },
          body: {
            full_name: values.full_name,
            email: values.email,
            phone: values.phone || null,
            enrollments: Object.entries(values.courses)
              .filter(([, c]) => c.selected)
              .map(([course_id, c]) => ({
                course_id,
                fee_amount: c.fee,
                access_until: c.access_until || null,
              })),
          },
        }),
      ),
  });

  const selected = useWatch({ control, name: "courses" });
  // The message under the courses is about the whole list, so it is checked
  // again whenever any course changes: ticking a course clears "Choose at
  // least one course." at once instead of leaving it there until the next try.
  const recheckCourses = () => {
    if (errors.courses) void trigger("courses");
  };
  const coursesMessage = errors.courses?.root?.message ?? errors.courses?.message;
  const coursesError = typeof coursesMessage === "string" ? coursesMessage : undefined;

  if (create.isSuccess) {
    const { email, temporary_password: password } = create.data;
    return (
      <Card>
        <CardBody className="flex flex-col gap-4">
          <Alert tone="success" title="Student added">
            {email} can now sign in.
          </Alert>
          {password ? (
            <>
              <div>
                <p className="text-sm font-medium">Temporary password</p>
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="border-border-strong bg-surface-2 flex h-11 flex-1 items-center rounded-md border px-3 font-mono text-base select-all">
                    {password}
                  </code>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void navigator.clipboard.writeText(password).then(() => setCopied(true));
                    }}
                  >
                    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
              <Alert tone="warning" live={false}>
                This password is shown only once and is not saved anywhere. Share it with the
                student now.
              </Alert>
            </>
          ) : (
            <Alert tone="info" live={false}>
              This student was already created a moment ago. The temporary password was shown then
              and is not stored. If it was lost, reset the password from the student page.
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                idempotencyKey.current = crypto.randomUUID();
                setCopied(false);
                reset();
                create.reset();
              }}
            >
              Add another
            </Button>
            <Button asChild variant="secondary">
              <Link href={`/admin/students/${create.data.id}`}>Open student</Link>
            </Button>
          </div>
        </CardBody>
      </Card>
    );
  }

  const failure = create.error instanceof ApiError ? create.error : null;

  return (
    <form
      onSubmit={handleSubmit((values) => create.mutate(values))}
      className="flex flex-col gap-5"
      noValidate
    >
      {failure ? (
        <Alert tone="danger" title={failure.retryable ? "Could not save" : undefined}>
          {failure.message}
          {failure.details.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {failure.details.map((d, i) => (
                <li key={i}>{d.message}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}

      <Field id="full_name" label="Full name" error={errors.full_name?.message}>
        <Input
          id="full_name"
          autoComplete="off"
          aria-invalid={Boolean(errors.full_name)}
          aria-describedby={fieldDescribedBy("full_name", undefined, errors.full_name?.message)}
          {...register("full_name")}
        />
      </Field>
      <Field id="email" label="Email" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={Boolean(errors.email)}
          aria-describedby={fieldDescribedBy("email", undefined, errors.email?.message)}
          {...register("email")}
        />
      </Field>
      <Field
        id="phone"
        label="Phone"
        optional
        hint="Shown in the watermark on course pages."
        error={errors.phone?.message}
      >
        <Input
          id="phone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          aria-invalid={Boolean(errors.phone)}
          aria-describedby={fieldDescribedBy(
            "phone",
            "Shown in the watermark on course pages.",
            errors.phone?.message,
          )}
          {...register("phone")}
        />
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-medium">Courses</legend>
        {courses.map((course) => {
          const on = selected?.[course.id]?.selected;
          return (
            <div key={course.id} className="border-border bg-surface rounded-md border">
              <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3">
                <input
                  type="checkbox"
                  className="size-5 accent-(--accent)"
                  {...register(`courses.${course.id}.selected`, { onChange: recheckCourses })}
                />
                <span className="font-medium">{course.title}</span>
              </label>
              {on ? (
                <div className="border-border grid grid-cols-1 gap-3 border-t p-3 sm:grid-cols-2">
                  <Field id={`fee-${course.id}`} label="Fee (₹)">
                    <Input
                      id={`fee-${course.id}`}
                      inputMode="decimal"
                      placeholder="12000"
                      {...register(`courses.${course.id}.fee`, { onChange: recheckCourses })}
                    />
                  </Field>
                  <Field id={`until-${course.id}`} label="Access until" optional>
                    <Input
                      id={`until-${course.id}`}
                      type="date"
                      {...register(`courses.${course.id}.access_until`)}
                    />
                  </Field>
                </div>
              ) : null}
            </div>
          );
        })}
        {coursesError ? (
          <p role="alert" className="text-danger text-sm font-medium">
            {coursesError}
          </p>
        ) : null}
      </fieldset>

      <Button type="submit" size="lg" loading={create.isPending}>
        Add student
      </Button>
    </form>
  );
}
