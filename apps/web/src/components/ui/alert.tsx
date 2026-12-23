import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const tones = {
  danger: {
    classes: "border-danger/40 bg-danger-soft",
    icon: CircleAlert,
    iconClass: "text-danger",
  },
  warning: {
    classes: "border-warning/40 bg-warning-soft",
    icon: TriangleAlert,
    iconClass: "text-warning",
  },
  success: {
    classes: "border-success/40 bg-success-soft",
    icon: CircleCheck,
    iconClass: "text-success",
  },
  info: { classes: "border-info/40 bg-info-soft", icon: Info, iconClass: "text-info" },
} as const;

interface AlertProps {
  tone?: keyof typeof tones;
  title?: string;
  children?: ReactNode;
  className?: string;
  /** Errors interrupt screen readers; other tones wait their turn. */
  live?: boolean;
}

export function Alert({ tone = "info", title, children, className, live = true }: AlertProps) {
  const { classes, icon: Icon, iconClass } = tones[tone];
  return (
    <div
      role={live ? (tone === "danger" ? "alert" : "status") : undefined}
      className={cn("text-text flex gap-3 rounded-lg border p-3.5 text-sm", classes, className)}
    >
      <Icon className={cn("mt-0.5 size-5 shrink-0", iconClass)} aria-hidden="true" />
      <div className="min-w-0">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={title ? "mt-0.5" : undefined}>{children}</div> : null}
      </div>
    </div>
  );
}
