"use client";

import { useCallback } from "react";

import { useUrlState } from "@/lib/use-url-state";

/**
 * Filter state that lives in the address bar, so a filtered list can be
 * shared, bookmarked and stepped through with the back button. A choice is
 * shown at once and the address follows (see `useUrlState`).
 *
 * `parse` must accept anything (the address can be edited by hand) and
 * `serialize` must leave defaults out, so a plain list has a plain address.
 */
export function useUrlFilters<T extends object>(
  parse: (params: URLSearchParams) => T,
  serialize: (filters: T) => URLSearchParams,
): [T, (patch: Partial<T>, options?: { replace?: boolean }) => void] {
  const [filters, set] = useUrlState(parse, serialize);
  const update = useCallback(
    (patch: Partial<T>, options?: { replace?: boolean }) => set({ ...filters, ...patch }, options),
    [filters, set],
  );
  return [filters, update];
}
