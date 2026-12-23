import type { components } from "@/lib/api/schema";

/**
 * The kinds of library item, and the helpers that read the `kind` in the
 * address. This file has no "use client" on purpose: the server page calls
 * `isLibraryKind`, and a server file can only render what a client file
 * exports, never call it.
 */
export type LibraryItem = components["schemas"]["AdminLibraryItem"];
export type LibraryKind = LibraryItem["kind"];

export const LIBRARY_KINDS: { value: LibraryKind; label: string; one: string }[] = [
  { value: "newsletter", label: "Newsletters", one: "newsletter" },
  { value: "article", label: "Articles", one: "article" },
  { value: "youtube", label: "YouTube", one: "YouTube channel" },
  { value: "novel", label: "Novels", one: "novel" },
];

export function isLibraryKind(value: string | undefined): value is LibraryKind {
  return LIBRARY_KINDS.some((kind) => kind.value === value);
}

export const libraryHref = (kind: LibraryKind) =>
  kind === "newsletter" ? "/admin/library" : `/admin/library?kind=${kind}`;
