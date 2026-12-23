"use client";

import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { moveId, moveToIndex, type Direction } from "./reorder";

interface ReorderListProps<T> {
  /** Names the list for screen readers: "Modules", "Lessons, Basic". */
  label: string;
  items: readonly T[];
  getId: (item: T) => string;
  /** The item's name, used in button labels and announcements. */
  getName: (item: T) => string;
  /** Called with the complete list of ids in their new order. */
  onReorder: (ids: string[]) => void;
  disabled?: boolean;
  children: (item: T, index: number) => ReactNode;
  className?: string;
  itemClassName?: string;
}

const moveButton =
  "touch-target text-muted hover:bg-surface-2 hover:text-text inline-flex h-8 w-9 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-35";

/**
 * A list whose order can be changed with "move up" and "move down" buttons.
 * With a move button focused, the Arrow Up and Arrow Down keys move the item
 * too, and focus stays on it. On wide screens the grip can also be dragged;
 * dragging is an extra, never the only way.
 */
export function ReorderList<T>({
  label,
  items,
  getId,
  getName,
  onReorder,
  disabled,
  children,
  className,
  itemClassName,
}: ReorderListProps<T>) {
  const list = useRef<HTMLOListElement>(null);
  const refocus = useRef<{ id: string; direction: Direction } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const ids = items.map(getId);
  const order = ids.join(",");

  // Reordering moves the row in the page, which can drop keyboard focus. Put it back.
  useEffect(() => {
    const target = refocus.current;
    if (!target || !list.current) return;
    refocus.current = null;
    const buttons = [...list.current.querySelectorAll<HTMLButtonElement>("button[data-move]")];
    const mine = buttons.filter((b) => b.dataset.item === target.id);
    const wanted = mine.find((b) => b.dataset.move === target.direction && !b.disabled);
    (wanted ?? mine.find((b) => !b.disabled))?.focus();
  }, [order]);

  const commit = (next: string[] | null, id: string, direction: Direction | null) => {
    if (!next || disabled) return;
    const item = items.find((candidate) => getId(candidate) === id);
    if (direction) refocus.current = { id, direction };
    setAnnouncement(
      `${item ? getName(item) : "Item"} moved to position ${next.indexOf(id) + 1} of ${next.length}.`,
    );
    onReorder(next);
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const direction: Direction = event.key === "ArrowUp" ? "up" : "down";
    commit(moveId(ids, id, direction), id, direction);
  };

  const single = items.length < 2;

  return (
    <>
      <ol ref={list} aria-label={label} className={cn("flex flex-col", className)}>
        {items.map((item, index) => {
          const id = getId(item);
          const name = getName(item);
          return (
            <li
              key={id}
              className={cn(
                "flex items-start gap-1.5",
                dragging === id && "opacity-50",
                over === id && dragging !== id && "outline-accent rounded-md outline-2",
                itemClassName,
              )}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(id);
              }}
              onDrop={(event) => {
                if (!dragging) return;
                event.preventDefault();
                commit(moveToIndex(ids, dragging, index), dragging, null);
                setDragging(null);
                setOver(null);
              }}
            >
              {single ? null : (
                <div className="flex shrink-0 items-center">
                  <span
                    draggable={!disabled}
                    aria-hidden="true"
                    title="Drag to reorder"
                    className="text-muted hidden h-16 w-5 cursor-grab items-center justify-center md:flex"
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", name);
                      setDragging(id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  >
                    <GripVertical className="size-4" />
                  </span>
                  <div className="flex flex-col">
                    <button
                      type="button"
                      data-move="up"
                      data-item={id}
                      className={moveButton}
                      disabled={disabled || index === 0}
                      aria-label={`Move ${name} up`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      onClick={() => commit(moveId(ids, id, "up"), id, "up")}
                      onKeyDown={(event) => onKey(event, id)}
                    >
                      <ArrowUp className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      data-move="down"
                      data-item={id}
                      className={moveButton}
                      disabled={disabled || index === items.length - 1}
                      aria-label={`Move ${name} down`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      onClick={() => commit(moveId(ids, id, "down"), id, "down")}
                      onKeyDown={(event) => onKey(event, id)}
                    >
                      <ArrowDown className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
              <div className="min-w-0 flex-1">{children(item, index)}</div>
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
