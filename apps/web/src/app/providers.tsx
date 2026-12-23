"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { leaveIfDeviceError } from "@/features/home/access";
import { ApiError } from "@/lib/api/errors";
import { rememberTabQueryClient, tabQueryClient } from "@/lib/tab-query-client";

/**
 * The query client every screen that loads data in the browser shares.
 *
 * Any call, a list loading as much as a button, can be answered 403
 * `device_not_current` when the account was opened on another device. That is
 * dealt with here once, for all of them: this device is signed out with the
 * "opened on another device" message, never shown as a generic error.
 */
export function makeQueryClient(onDeviceError: (error: unknown) => unknown = leaveIfDeviceError) {
  return new QueryClient({
    queryCache: new QueryCache({ onError: (error) => void onDeviceError(error) }),
    mutationCache: new MutationCache({ onError: (error) => void onDeviceError(error) }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Retry only failures that can get better (network, server); never
        // "not found" or "not allowed".
        retry: (count, error) => count < 2 && error instanceof ApiError && error.retryable,
      },
      mutations: { retry: false },
    },
  });
}

function tabClient(): QueryClient {
  // On the server every render gets its own client: nothing is shared
  // between two people's pages.
  if (typeof window === "undefined") return makeQueryClient();
  // In the browser one client lasts as long as the tab, whichever page made
  // it, so what one screen loaded is still there when the next one opens.
  const existing = tabQueryClient();
  if (existing) return existing;
  const made = makeQueryClient();
  rememberTabQueryClient(made);
  return made;
}

/**
 * Wraps a page (or an area) whose screens load data in the browser. Pages
 * that show only what the server rendered do not use it, and so do not make
 * the phone download the data-fetching library.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(tabClient);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
