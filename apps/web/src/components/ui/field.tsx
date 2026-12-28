import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

const controlClasses =
  "h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-base text-text shadow-[inset_0_1px_2px_rgb(0_0_0/0.04)] transition-colors placeholder:text-muted hover:border-text focus:border-accent disabled:cursor-not-allowed disabled:bg-surface-2 disabled:opacity-60 disabled:hover:border-border-strong aria-[invalid=true]:border-danger";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(controlClasses, className)} {...props} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  // A long option ends in an ellipsis instead of being cut off mid-letter.
  return <select className={cn(controlClasses, "truncate pr-8", className)} {...props} />;
}

interface FieldProps {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  optional?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Label + control + hint + error, wired together for screen readers. Give the
 * control `id`, and `aria-describedby={fieldDescribedBy(id, hint, error)}`.
 */
export function Field({ id, label, hint, error, optional, children, className }: FieldProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-text text-sm font-semibold">
        {label}
        {optional ? <span className="text-muted font-normal"> (optional)</span> : null}
      </label>
      {children}
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-muted text-sm">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-danger text-sm font-medium">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function fieldDescribedBy(id: string, hint?: string, error?: string): string | undefined {
  if (error) return `${id}-error`;
  if (hint) return `${id}-hint`;
  return undefined;
}

export function Textarea({
  className,
  ...props
}: import("react").TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(controlClasses, "h-auto min-h-28 py-2.5 leading-relaxed", className)}
      {...props}
    />
  );
}

/** A checkbox with its label, sized for touch. */
export function Checkbox({
  label,
  description,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string; description?: string }) {
  return (
    <label className={cn("flex min-h-11 cursor-pointer items-start gap-3 py-2", className)}>
      <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-(--accent)" {...props} />
      <span>
        <span className="block font-medium">{label}</span>
        {description ? <span className="text-muted block text-sm">{description}</span> : null}
      </span>
    </label>
  );
}
