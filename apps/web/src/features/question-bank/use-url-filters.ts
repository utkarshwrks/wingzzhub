"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

import { parseBankFilters, serializeBankFilters, type BankFilters } from "./filters";

/**
 * The question filters, kept in the address bar: a filtered list can be
 * bookmarked, shared and stepped through with the back button.
 */
export function useBankFilters(): [BankFilters, (next: BankFilters) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams().toString();

  const filters = useMemo(() => parseBankFilters(new URLSearchParams(query)), [query]);

  const update = useCallback(
    (next: BankFilters) => {
      const wanted = serializeBankFilters(next).toString();
      const now = serializeBankFilters(parseBankFilters(new URLSearchParams(query))).toString();
      if (wanted === now) return;
      router.push(wanted ? `${pathname}?${wanted}` : pathname, { scroll: false });
    },
    [query, pathname, router],
  );

  return [filters, update];
}
