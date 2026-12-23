import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";

import { buttonVariants } from "./button";

interface PaginationProps {
  /** 1-based current page. */
  page: number;
  pageSize: number;
  total: number;
  /** Server pages: build the link for a page. */
  href?: (page: number) => string;
  /** Client lists: called with the new page. */
  onPage?: (page: number) => void;
}

/** Previous / next with "Showing 26–50 of 128". Works as links or as buttons. */
export function Pagination({ page, pageSize, total, href, onPage }: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const classes = buttonVariants({ variant: "secondary", size: "sm" });

  const control = (target: number, label: string, icon: "prev" | "next") => {
    const disabled = target < 1 || target > pages;
    const content = (
      <>
        {icon === "prev" ? <ChevronLeft aria-hidden="true" /> : null}
        {label}
        {icon === "next" ? <ChevronRight aria-hidden="true" /> : null}
      </>
    );
    if (disabled) {
      return (
        <span aria-disabled="true" className={cn(classes, "opacity-50")}>
          {content}
        </span>
      );
    }
    if (href) {
      return (
        <Link href={href(target)} className={classes} rel={icon}>
          {content}
        </Link>
      );
    }
    return (
      <button type="button" className={classes} onClick={() => onPage?.(target)}>
        {content}
      </button>
    );
  };

  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 pt-1">
      {control(page - 1, "Previous", "prev")}
      <p className="text-muted text-sm tabular-nums" aria-live="polite">
        {from}–{to} of {total}
      </p>
      {control(page + 1, "Next", "next")}
    </nav>
  );
}
