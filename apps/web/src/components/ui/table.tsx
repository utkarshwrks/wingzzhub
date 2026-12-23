import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface Column<T> {
  /** Stable id for the column. */
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  align?: "left" | "right";
  /** Shown as the card's title on phones. Exactly one column should set this. */
  primary?: boolean;
  /** Left out of the phone card (still in the table on wider screens). */
  desktopOnly?: boolean;
  className?: string;
}

interface DataTableProps<T> {
  /** Read out by screen readers as the table's name. */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Extra classes for one row, e.g. to highlight the caller's own row. */
  rowClassName?: (row: T) => string | undefined;
  /** Extra controls for a row (buttons, links), shown last. */
  actions?: (row: T) => ReactNode;
  className?: string;
}

/**
 * Moves keyboard focus to a row of a DataTable, e.g. the first row that
 * "Load more" added. The table is in the page twice (cards for phones, a real
 * table for wider screens); the copy that is shown gets the focus.
 */
export function focusTableRow(key: string, root: ParentNode = document): boolean {
  const copies = Array.from(root.querySelectorAll<HTMLElement>("[data-row-key]")).filter(
    (el) => el.dataset.rowKey === key,
  );
  const target = copies.find((el) => el.getClientRects().length > 0) ?? copies[0];
  target?.focus();
  return Boolean(target);
}

/**
 * A table that works on a phone. From 768px up it is a real table. Below
 * that, each row becomes a card with label/value pairs, so nothing scrolls
 * sideways and nothing is cut off.
 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  rowClassName,
  actions,
  className,
}: DataTableProps<T>) {
  const primary = columns.find((c) => c.primary) ?? columns[0];
  const rest = columns.filter((c) => c !== primary && !c.desktopOnly);

  return (
    <div className={className}>
      <ul aria-label={caption} className="flex flex-col gap-3 md:hidden">
        {rows.map((row) => (
          <li
            key={rowKey(row)}
            data-row-key={rowKey(row)}
            tabIndex={-1}
            className={cn(
              "border-border bg-surface shadow-card rounded-xl border p-4",
              rowClassName?.(row),
            )}
          >
            {/* A link in the card's title is the way into the row: give it a full-height target. */}
            <div className="min-w-0 font-semibold break-words [&_a]:inline-flex [&_a]:min-h-11 [&_a]:min-w-11 [&_a]:items-center">
              {primary?.cell(row)}
            </div>
            <dl className="border-border mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-3 text-sm">
              {rest.map((column) => (
                <div key={column.id} className="contents">
                  <dt className="text-muted">{column.header}</dt>
                  <dd className="min-w-0 text-right break-words">{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
            {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions(row)}</div> : null}
          </li>
        ))}
      </ul>

      <div className="border-border bg-surface shadow-card hidden overflow-x-auto rounded-xl border md:block">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-border bg-surface-2/60 text-muted border-b text-left text-xs tracking-wider uppercase">
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cn(
                    "px-4 py-3 font-semibold whitespace-nowrap",
                    column.align === "right" && "text-right",
                  )}
                >
                  {column.header}
                </th>
              ))}
              {actions ? (
                <th scope="col" className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {rows.map((row) => (
              <tr
                key={rowKey(row)}
                data-row-key={rowKey(row)}
                tabIndex={-1}
                className={cn("hover:bg-surface-2 transition-colors", rowClassName?.(row))}
              >
                {columns.map((column) => (
                  <td
                    key={column.id}
                    className={cn(
                      "px-4 py-3 align-middle",
                      column.align === "right" && "text-right tabular-nums",
                      column.primary && "font-semibold",
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
                {actions ? (
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    <div className="inline-flex gap-2">{actions(row)}</div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
