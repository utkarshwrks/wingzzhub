"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

/**
 * Filter state that lives in the address bar, so a filtered list can be
 * shared, bookmarked and stepped through with the back button.
 *
 * `parse` must accept anything (the address can be edited by hand) and
 * `serialize` must leave defaults out, so a plain list has a plain address.
 */
export function useUrlFilters<T extends object>(
  parse: (params: URLSearchParams) => T,
  serialize: (filters: T) => URLSearchParams,
): [T, (patch: Partial<T>, options?: { replace?: boolean }) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();

  const filters = useMemo(() => parse(new URLSearchParams(query)), [parse, query]);

  const update = useCallback(
    (patch: Partial<T>, options?: { replace?: boolean }) => {
      const next = serialize({ ...parse(new URLSearchParams(query)), ...patch }).toString();
      if (next === serialize(parse(new URLSearchParams(query))).toString()) return;
      const href = next ? `${pathname}?${next}` : pathname;
      // Typing in a search box replaces the entry; choosing a filter or a page
      // adds one, so "back" returns to the previous view.
      if (options?.replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [parse, serialize, query, pathname, router],
  );

  return [filters, update];
}
