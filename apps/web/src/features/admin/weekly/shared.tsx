"use client";

import { Pencil, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { DialogClose } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api/errors";

import { applyFieldErrors, messageOf } from "../content/shared/api-errors";
import { isHttpsUrl } from "../content/shared/url";

/** A textarea of "one per line" as a list: trimmed, blank lines dropped. */
export function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** "Drama, Comedy" as a list. */
export function commaList(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A message when a list is the wrong length or holds an entry that is too long. */
export function listProblem(
  items: readonly string[],
  { min = 0, max, maxLength, one }: { min?: number; max: number; maxLength: number; one: string },
): string | null {
  if (items.length < min) return `Add at least ${min} ${one}s.`;
  if (items.length > max) return `Keep it to ${max} ${one}s.`;
  if (items.some((item) => item.length > maxLength)) {
    return `Keep each ${one} under ${maxLength} characters.`;
  }
  if (new Set(items.map((item) => item.toLowerCase())).size !== items.length) {
    return `Each ${one} can appear once.`;
  }
  return null;
}

/** An optional link field: empty, or a full https address. */
export function isOptionalHttps(value: string): boolean {
  return value.trim() === "" || isHttpsUrl(value.trim());
}

/**
 * Runs a form's save and puts what the API refused where the person can see
 * it: beside the field when the API names one, above the form otherwise.
 */
export async function saveForm<T extends FieldValues>(
  run: () => Promise<unknown>,
  setError: UseFormSetError<T>,
  setProblem: (message: string | null) => void,
  fields: Partial<Record<string, Path<T>>>,
): Promise<void> {
  setProblem(null);
  try {
    await run();
  } catch (error) {
    const placed = applyFieldErrors(error, setError, fields);
    if (!placed) setProblem(messageOf(error));
  }
}

export function FormButtons({ saving, label }: { saving: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <DialogClose asChild>
        <Button variant="secondary">Cancel</Button>
      </DialogClose>
      <Button type="submit" loading={saving}>
        {label}
      </Button>
    </div>
  );
}

export function EditButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="secondary" aria-label={`Edit ${name}`} onClick={onClick}>
      <Pencil aria-hidden="true" />
      Edit
    </Button>
  );
}

/** Deleting is for admins: trainers never see the button, and the API refuses them anyway. */
export function DeleteButton({
  name,
  what,
  onDelete,
  canDelete,
  note,
}: {
  name: string;
  what: string;
  onDelete: () => Promise<unknown>;
  canDelete: boolean;
  note?: string;
}) {
  if (!canDelete) return null;
  return (
    <ConfirmButton
      size="sm"
      variant="ghost"
      aria-label={`Delete ${name}`}
      title={`Delete this ${what}?`}
      description={`${name} will be removed for good. ${note ?? "This cannot be undone."}`}
      confirmLabel={`Delete ${what}`}
      onConfirm={onDelete}
    >
      <Trash2 aria-hidden="true" />
      Delete
    </ConfirmButton>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="border-border bg-surface rounded-lg border p-4">{children}</div>;
}

/** What a refused paste said, line by line, in the API's own words. */
export function pasteProblems(error: unknown): { summary: string; lines: string[] } {
  const summary = messageOf(error);
  if (!(error instanceof ApiError)) return { summary, lines: [] };
  return {
    summary,
    lines: error.details.slice(0, 50).map((detail) => {
      const where = detail.field
        ? `${detail.field[0]!.toUpperCase()}${detail.field.slice(1)}: `
        : "";
      return `${where}${detail.message}`;
    }),
  };
}

export function PasteProblems({ problem }: { problem: { summary: string; lines: string[] } }) {
  return (
    <Alert tone="danger" title={problem.summary}>
      {problem.lines.length > 0 ? (
        <ul className="mt-1 list-disc pl-5 text-sm">
          {problem.lines.map((line, index) => (
            <li key={index} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}
