import type { components } from "@/lib/api/schema";

/**
 * What the server sends with the AI practice page so it arrives already
 * drawn. Kept apart from the screens: the server page reads it too, and it
 * can only read plain values from a file that is not browser-only.
 */

/** How many sessions the history first shows; the server sends the same number with the page. */
export const HISTORY_PAGE = 20;

/** What the server already had when it sent the page. Either part may be missing. */
export interface LandingSeed {
  status?: components["schemas"]["AiStatus"];
  sessions?: components["schemas"]["SessionPage"];
}
