import { CloudOff, Lock, SearchX } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import type { ApiErrorKind } from "@/lib/api/errors";
import { cn, pointTo } from "@/lib/utils";

const isMany = (what: string) => pointTo(what).startsWith("these ");

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden="true" className={cn("skeleton rounded-md", className)} style={style} />;
}

interface StateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  /**
   * "h1" when this is the whole page (a section that is closed or coming
   * soon), so the page still has its one top heading. Inside a page, "h2".
   */
  heading?: "h1" | "h2";
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  heading: Heading = "h2",
}: StateProps) {
  return (
    <div className={cn("flex flex-col items-center gap-2 px-4 py-10 text-center", className)}>
      {icon ? (
        <div className="bg-accent-soft text-on-accent-soft ring-accent/15 mb-2 flex size-14 items-center justify-center rounded-full ring-8 [&_svg]:size-6">
          {icon}
        </div>
      ) : null}
      <Heading className="font-display text-xl font-semibold">{title}</Heading>
      {description ? (
        <p className="text-muted max-w-sm text-sm text-pretty">{description}</p>
      ) : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

/**
 * One place that decides how a failed load is shown. "Not found" and "could
 * not load" are different screens with different next steps.
 */
export function LoadProblem({
  kind,
  what,
  action,
}: {
  kind: ApiErrorKind;
  what: string;
  action?: ReactNode;
}) {
  if (kind === "not_found") {
    return (
      <EmptyState
        icon={<SearchX aria-hidden="true" />}
        title={`We could not find ${pointTo(what, true)}`}
        description={`${isMany(what) ? "They" : "It"} may have been removed, or the link may be wrong.`}
        action={action}
      />
    );
  }
  if (kind === "forbidden") {
    return (
      <EmptyState
        icon={<Lock aria-hidden="true" />}
        title={`You do not have access to ${pointTo(what)}`}
        description="If you think this is a mistake, please contact WINGZ Academy."
        action={action}
      />
    );
  }
  return (
    <EmptyState
      icon={<CloudOff aria-hidden="true" />}
      title={`We could not load ${pointTo(what)}`}
      description="This is a problem on our side or with your connection. Nothing is lost. Please try again."
      action={action}
    />
  );
}
