import Link from "next/link";

import { cn } from "@/lib/utils";

export interface FilterOption {
  label: string;
  href: string;
  active: boolean;
}

/** A row of filter links: the choice is in the address, so it survives a reload. */
export function FilterLinks({ label, options }: { label: string; options: FilterOption[] }) {
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto px-4">
      <ul className="flex min-w-max gap-2">
        {options.map((option) => (
          <li key={option.href}>
            <Link
              href={option.href}
              aria-current={option.active ? "true" : undefined}
              className={cn(
                "border-border-strong bg-surface flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold",
                option.active && "border-accent bg-accent-soft text-on-accent-soft",
              )}
            >
              {option.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** "/cat?kind=rc&level=basic", leaving out what is not set. */
export function hrefWith(
  path: string,
  params: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export function pageParam(value: string | string[] | undefined): number {
  const page = typeof value === "string" ? Number.parseInt(value, 10) : 1;
  return Number.isSafeInteger(page) && page >= 1 && page <= 10_000 ? page : 1;
}

export function oneOf<T extends string>(
  value: string | string[] | undefined,
  allowed: readonly T[],
): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}
