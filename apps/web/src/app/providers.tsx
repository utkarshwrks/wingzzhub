"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { ToastProvider } from "@/components/ui/toast";
import { leaveIfDeviceError } from "@/features/home/access";
import { ApiError } from "@/lib/api/errors";

/**
 * The query client every screen shares.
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

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => makeQueryClient());
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
