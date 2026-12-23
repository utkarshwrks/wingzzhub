"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * State that lives in the address bar (filters, a page number), so a view can
 * be bookmarked, shared and stepped through with the back button.
 *
 * A choice is shown at once: it is kept here first and the address is changed
 * after, with `history.pushState`, which Next.js follows without asking the
 * server for the page again. Binding a control only to the address made it
 * feel dead: the control snapped back to its old value until a navigation
 * that could take seconds had finished.
 *
 * `parse` must accept anything (the address can be edited by hand) and
 * `serialize` must leave defaults out, so a plain view has a plain address.
 */
export function useUrlState<T>(
  parse: (params: URLSearchParams) => T,
  serialize: (value: T) => URLSearchParams,
): [T, (next: T, options?: { replace?: boolean }) => void] {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const fromUrl = useMemo(() => parse(new URLSearchParams(query)), [parse, query]);
  const urlKey = serialize(fromUrl).toString();

  // What was just chosen, until the address says the same.
  const [chosen, setChosen] = useState<{ value: T; key: string } | null>(null);
  if (chosen && chosen.key === urlKey) setChosen(null);

  // Back and forward move the address without us: follow it.
  useEffect(() => {
    const follow = () => setChosen(null);
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);

  const value = chosen && chosen.key !== urlKey ? chosen.value : fromUrl;
  const shownKey = chosen && chosen.key !== urlKey ? chosen.key : urlKey;

  const set = useCallback(
    (next: T, options?: { replace?: boolean }) => {
      const key = serialize(next).toString();
      if (key === shownKey) return;
      setChosen({ value: parse(new URLSearchParams(key)), key });
      const href = key ? `${pathname}?${key}` : pathname;
      // Typing in a search box replaces the entry; choosing a filter or a page
      // adds one, so "back" returns to the previous view.
      if (options?.replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    },
    [parse, serialize, pathname, shownKey],
  );

  return [value, set];
}
