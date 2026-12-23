import type { QueryClient } from "@tanstack/react-query";

/**
 * The one query client of this browser tab, once a page that loads data in
 * the browser has made it. Pages that only show what the server rendered
 * never make one, and so never load the data-fetching library.
 *
 * It is set in the browser only (see `QueryProvider`), never on the server,
 * where a shared client would leak one person's data into another's page.
 * This module imports nothing at run time, so the frame can ask for the
 * client (to empty it on sign-out) without loading the library either.
 */
let current: QueryClient | null = null;

export function tabQueryClient(): QueryClient | null {
  return current;
}

export function rememberTabQueryClient(client: QueryClient): void {
  current = client;
}
