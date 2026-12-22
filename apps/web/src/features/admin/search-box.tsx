"use client";

import { Search } from "lucide-react";
import { useEffect, useState } from "react";

import { Input } from "@/components/ui/field";
import { cn } from "@/lib/utils";

/**
 * A search field that reports what was typed after a short pause, so a list
 * is not reloaded on every keystroke. `value` is the search currently applied,
 * held in the screen's own state (search text for people is never put in the
 * address bar); when that changes from outside, for example with "Clear
 * filters", the field follows it.
 */
export function SearchBox({
  id,
  label,
  placeholder,
  value,
  onSearch,
  delay = 300,
  className,
}: {
  id: string;
  label: string;
  placeholder?: string;
  value: string;
  onSearch: (text: string) => void;
  delay?: number;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const [applied, setApplied] = useState(value);
  if (value !== applied) {
    setApplied(value);
    setText(value);
  }

  useEffect(() => {
    const wanted = text.trim();
    if (wanted === applied) return;
    const timer = window.setTimeout(() => {
      setApplied(wanted);
      onSearch(wanted);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [text, applied, delay, onSearch]);

  return (
    <div role="search" className={cn("relative", className)}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        className="text-muted pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
      <Input
        id={id}
        type="search"
        value={text}
        maxLength={80}
        placeholder={placeholder}
        autoComplete="off"
        className="pl-9"
        onChange={(event) => setText(event.target.value)}
      />
    </div>
  );
}
