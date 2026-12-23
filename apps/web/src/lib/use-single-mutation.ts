"use client";

import {
  useMutation,
  type MutateOptions,
  type UseMutationOptions,
  type UseMutationResult,
} from "@tanstack/react-query";
import { useCallback, useRef } from "react";

/**
 * `useMutation` that sends one request at a time.
 *
 * A button's `disabled` only takes effect after React has drawn again, so two
 * quick taps both reach `mutate` and two requests go out; the second is then
 * refused by the API and the screen shows an error next to its own success.
 * Here the guard is a ref, set in the same tick as the first tap, so a second
 * tap while the first request is on its way does nothing at all.
 *
 * `flightKey` is for one mutation shared by many rows (a mark on each question
 * of a list): requests with different keys may run together, the same key may
 * not. Pass a function that does not change between renders.
 */
export function useSingleMutation<
  TData = unknown,
  TError = Error,
  TVariables = void,
  TContext = unknown,
>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
  flightKey?: (variables: TVariables) => string,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const mutation = useMutation(options);
  const flights = useRef(new Map<string, Promise<TData>>());
  const send = mutation.mutateAsync;

  const mutateAsync = useCallback(
    (variables: TVariables, each?: MutateOptions<TData, TError, TVariables, TContext>) => {
      const key = flightKey ? flightKey(variables) : "";
      const running = flights.current.get(key);
      if (running) return running;
      const started = send(variables, each).finally(() => {
        flights.current.delete(key);
      });
      flights.current.set(key, started);
      return started;
    },
    [send, flightKey],
  );

  const mutate = useCallback(
    (variables: TVariables, each?: MutateOptions<TData, TError, TVariables, TContext>) => {
      // Failures reach the screen through `onError` and the mutation's state.
      mutateAsync(variables, each).catch(() => undefined);
    },
    [mutateAsync],
  );

  return { ...mutation, mutate, mutateAsync } as UseMutationResult<
    TData,
    TError,
    TVariables,
    TContext
  >;
}

/**
 * The same guard for work that is not a mutation (a form's submit handler):
 * `run(work)` does the work unless an earlier call is still going, in which
 * case it does nothing and resolves to undefined.
 */
export function useSingleFlight(): <T>(work: () => Promise<T>) => Promise<T | undefined> {
  const busy = useRef(false);
  return useCallback(async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busy.current) return undefined;
    busy.current = true;
    try {
      return await work();
    } finally {
      busy.current = false;
    }
  }, []);
}
