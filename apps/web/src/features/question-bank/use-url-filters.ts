"use client";

import { useUrlState } from "@/lib/use-url-state";

import { parseBankFilters, serializeBankFilters, type BankFilters } from "./filters";

/**
 * The question filters, kept in the address bar: a filtered list can be
 * bookmarked, shared and stepped through with the back button. A choice shows
 * at once; the address follows without a trip to the server.
 */
export function useBankFilters(): [BankFilters, (next: BankFilters) => void] {
  return useUrlState(parseBankFilters, serializeBankFilters);
}
