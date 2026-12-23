import { cn } from "@/lib/utils";

export function Progress({
  value,
  label,
  className,
}: {
  value: number;
  label: string;
  className?: string;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={cn(
        "bg-surface-2 ring-border h-2 w-full overflow-hidden rounded-full ring-1 ring-inset",
        className,
      )}
    >
      <div
        className="from-accent to-sun-2 h-full rounded-full bg-linear-to-r"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
