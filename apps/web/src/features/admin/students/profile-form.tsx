"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { errorMessage, fieldErrors, otherErrors } from "../format";
import type { Schemas } from "../queries";

type StudentDetail = Schemas["StudentDetail"];

const PHONE_HINT = "Shown in the watermark on course pages.";

/** Shape and friendly messages only. The API validates everything again. */
export const profileSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(1, "Enter the student's full name.")
    .max(120, "Use 120 characters or fewer."),
  phone: z
    .string()
    .trim()
    .refine(
      (v) => v === "" || /^[0-9+ -]{7,20}$/.test(v),
      "Use 7 to 20 digits. Spaces, + and - are allowed.",
    ),
});

type Values = z.infer<typeof profileSchema>;

export function ProfileForm({
  student,
  onSaved,
}: {
  student: StudentDetail;
  onSaved: (student: StudentDetail) => void;
}) {
  const toast = useToast();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(profileSchema),
    defaultValues: { full_name: student.full_name, phone: student.phone ?? "" },
  });

  const save = useMutation({
    mutationFn: (values: Values) =>
      unwrap(
        api.PATCH("/api/v1/admin/students/{student_id}", {
          params: { path: { student_id: student.id } },
          // An empty phone is sent as null, which clears it.
          body: { full_name: values.full_name, phone: values.phone || null },
        }),
      ),
    onSuccess: (saved) => {
      reset({ full_name: saved.full_name, phone: saved.phone ?? "" });
      toast.success("Details saved.");
      onSaved(saved);
    },
  });

  const fromApi = fieldErrors(save.error);
  const nameError = errors.full_name?.message ?? fromApi.full_name;
  const phoneError = errors.phone?.message ?? fromApi.phone;
  const rest = otherErrors(save.error, ["full_name", "phone"]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardBody>
        <form
          onSubmit={handleSubmit((values) => save.mutate(values))}
          className="flex flex-col gap-4"
          noValidate
        >
          {save.isError ? (
            <Alert tone="danger" title="Could not save">
              {errorMessage(save.error)}
              {rest.length > 0 ? (
                <ul className="mt-1 list-disc pl-5">
                  {rest.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              ) : null}
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="profile-name" label="Full name" error={nameError}>
              <Input
                id="profile-name"
                autoComplete="off"
                aria-invalid={Boolean(nameError)}
                aria-describedby={fieldDescribedBy("profile-name", undefined, nameError)}
                {...register("full_name")}
              />
            </Field>
            <Field id="profile-phone" label="Phone" optional hint={PHONE_HINT} error={phoneError}>
              <Input
                id="profile-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                aria-invalid={Boolean(phoneError)}
                aria-describedby={fieldDescribedBy("profile-phone", PHONE_HINT, phoneError)}
                {...register("phone")}
              />
            </Field>
          </div>
          <p className="text-muted text-sm">
            Email: <span className="text-text break-all">{student.email}</span>. The email is the
            sign-in name and cannot be changed here.
          </p>
          <div>
            <Button type="submit" loading={save.isPending} disabled={!isDirty}>
              Save details
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
