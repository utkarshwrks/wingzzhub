import { cn, initials } from "@/lib/utils";

export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-accent-soft text-on-accent-soft ring-accent/25 inline-flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold tracking-wide ring-1",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
