"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";

import { applyFieldErrors, codeOf, messageOf } from "./shared/api-errors";
import { TextField, TextareaField } from "./shared/fields";

/** Shape and friendly messages only. The API validates everything again. */
export const catalogSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter a title.")
    .max(120, "Keep the title under 120 characters."),
  slug: z
    .string()
    .trim()
    .max(80, "Keep the short name under 80 characters.")
    .refine(
      (value) => value === "" || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value),
      "Use small letters, numbers and single hyphens only, for example spoken-english.",
    ),
  description: z.string().trim().max(2000, "Keep the description under 2,000 characters."),
  icon: z.string().trim().max(16, "Use one emoji or a few characters."),
});

export type CatalogValues = z.infer<typeof catalogSchema>;

interface CatalogFormDialogProps {
  /** "course" or "module": the same fields describe both. */
  what: "course" | "module";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present when editing. */
  initial?: { title: string; slug: string; description: string; icon: string | null };
  /** Saves the values. Throw the API's error to have it shown in the form. */
  onSubmit: (values: CatalogValues) => Promise<unknown>;
}

export function CatalogFormDialog({ what, open, onOpenChange, ...form }: CatalogFormDialogProps) {
  const editing = Boolean(form.initial);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={editing ? `Edit ${what}` : `New ${what}`}
        description={
          editing
            ? undefined
            : `A new ${what} starts as a draft. Students do not see it until you publish it.`
        }
      >
        <CatalogForm what={what} {...form} />
      </DialogContent>
    </Dialog>
  );
}

function CatalogForm({
  what,
  initial,
  onSubmit,
}: Pick<CatalogFormDialogProps, "what" | "initial" | "onSubmit">) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CatalogValues>({
    resolver: zodResolver(catalogSchema),
    defaultValues: {
      title: initial?.title ?? "",
      slug: initial?.slug ?? "",
      description: initial?.description ?? "",
      icon: initial?.icon ?? "",
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await onSubmit(values);
    } catch (error) {
      if (codeOf(error) === "slug_taken") {
        setError("slug", { type: "server", message: messageOf(error) }, { shouldFocus: true });
        return;
      }
      const placed = applyFieldErrors(error, setError, {
        title: "title",
        slug: "slug",
        description: "description",
        icon: "icon",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id={`${what}-title`}
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id={`${what}-slug`}
        label="Short name for links"
        optional={!initial}
        hint={
          initial
            ? "Used in web addresses. Changing it changes the address."
            : "Leave empty to make it from the title."
        }
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.slug?.message}
        {...register("slug")}
      />
      <TextareaField
        id={`${what}-description`}
        label="Description"
        optional
        rows={3}
        error={errors.description?.message}
        {...register("description")}
      />
      <TextField
        id={`${what}-icon`}
        label="Icon"
        optional
        hint="One emoji, shown next to the title."
        autoComplete="off"
        fieldClassName="max-w-40"
        error={errors.icon?.message}
        {...register("icon")}
      />
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          {initial ? "Save changes" : `Create ${what}`}
        </Button>
      </div>
    </form>
  );
}

/** The body that creates a course or module: always a draft; an empty short name lets the server make one. */
export function catalogCreateBody(values: CatalogValues) {
  return {
    title: values.title,
    slug: values.slug || null,
    description: values.description,
    icon: values.icon || null,
    is_published: false,
  };
}

/** The body that edits one. The short name is only sent when it has a value. */
export function catalogUpdateBody(values: CatalogValues) {
  return {
    title: values.title,
    description: values.description,
    icon: values.icon || null,
    ...(values.slug ? { slug: values.slug } : {}),
  };
}
