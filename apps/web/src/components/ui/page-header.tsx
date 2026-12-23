import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** The title block at the top of a page: optional back link, title, description, actions. */
export function PageHeader({
  title,
  description,
  back,
  actions,
}: {
  title: string;
  description?: string;
  back?: { href: string; label: string };
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-1.5">
      {back ? (
        <Link
          href={back.href}
          className="text-muted hover:text-accent -ml-0.5 inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold break-words sm:text-3xl">{title}</h1>
          {description ? (
            <p className="text-muted mt-1.5 max-w-2xl text-pretty">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
