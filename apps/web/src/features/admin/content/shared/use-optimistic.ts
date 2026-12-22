"use client";

import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";

import { useToast } from "@/components/ui/toast";

import { messageOf } from "./api-errors";

interface OptimisticOptions<TData, TVars, TResult> {
  /** The cached query that the screen is drawn from. */
  queryKey: QueryKey;
  mutationFn: (vars: TVars) => Promise<TResult>;
  /** What the cached data looks like once the change has worked. */
  apply: (data: TData, vars: TVars) => TData;
  /** Toast on success. Leave out for changes that are obvious on screen. */
  done?: (vars: TVars, result: TResult) => string | null;
  /** Toast on failure. Defaults to the API's message. */
  failed?: (error: unknown, vars: TVars) => string;
  /** Other cached queries that this change makes stale. */
  alsoInvalidate?: QueryKey[];
  /** Runs after the server has accepted the change. */
  onDone?: (result: TResult, vars: TVars) => void;
}

/**
 * A change that shows at once and is undone if the server refuses it: the
 * screen goes back to how it was and a toast says why.
 */
export function useOptimistic<TData, TVars, TResult = unknown>({
  queryKey,
  mutationFn,
  apply,
  done,
  failed,
  alsoInvalidate,
  onDone,
}: OptimisticOptions<TData, TVars, TResult>) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn,
    onMutate: async (vars: TVars) => {
      await client.cancelQueries({ queryKey });
      const before = client.getQueryData<TData>(queryKey);
      if (before !== undefined) client.setQueryData<TData>(queryKey, apply(before, vars));
      return { before };
    },
    onError: (error, vars, context) => {
      if (context?.before !== undefined) client.setQueryData<TData>(queryKey, context.before);
      toast.error(failed ? failed(error, vars) : messageOf(error));
    },
    onSuccess: (result, vars) => {
      const message = done?.(vars, result);
      if (message) toast.success(message);
      onDone?.(result, vars);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey });
      for (const key of alsoInvalidate ?? []) void client.invalidateQueries({ queryKey: key });
    },
  });
}
