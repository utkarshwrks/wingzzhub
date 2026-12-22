import { describe, expect, it } from "vitest";

import {
  isLibraryKind,
  itemsOfKind,
  libraryHref,
  libraryItemSchema,
  withSectionOrder,
  type LibraryItem,
} from "@/features/admin/library/library-screen";
import { moveId } from "@/features/admin/content/shared/reorder";

const item = (id: string, kind: LibraryItem["kind"], sort_order: number): LibraryItem => ({
  id,
  kind,
  title: `Item ${id}`,
  url: "https://example.com/",
  author: null,
  description: null,
  sort_order,
  is_published: true,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const items = [
  item("n2", "newsletter", 2),
  item("a1", "article", 1),
  item("n1", "newsletter", 1),
  item("n3", "newsletter", 3),
];

describe("library sections", () => {
  it("lists one section in its saved order", () => {
    expect(itemsOfKind(items, "newsletter").map((i) => i.id)).toEqual(["n1", "n2", "n3"]);
    expect(itemsOfKind(items, "novel")).toEqual([]);
  });

  it("reorders within a section and leaves the other sections alone", () => {
    const ids = moveId(["n1", "n2", "n3"], "n3", "up")!;
    expect(ids).toEqual(["n1", "n3", "n2"]);
    const next = withSectionOrder(items, "newsletter", ids);
    expect(itemsOfKind(next, "newsletter").map((i) => [i.id, i.sort_order])).toEqual([
      ["n1", 1],
      ["n3", 2],
      ["n2", 3],
    ]);
    expect(itemsOfKind(next, "article")).toEqual([items[1]]);
    expect(next).toHaveLength(items.length);
  });

  it("keeps the section in the address", () => {
    expect(libraryHref("newsletter")).toBe("/admin/library");
    expect(libraryHref("youtube")).toBe("/admin/library?kind=youtube");
    expect(isLibraryKind("novel")).toBe(true);
    expect(isLibraryKind("podcast")).toBe(false);
    expect(isLibraryKind(undefined)).toBe(false);
  });
});

describe("library item form", () => {
  const values = {
    title: "The Hindu",
    url: "https://www.thehindu.com/",
    author: "",
    description: "",
  };
  const messages = (input: object) =>
    libraryItemSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

  it("accepts a title and an https link, with the rest optional", () => {
    expect(messages(values)).toEqual([]);
  });

  it("refuses links that are not plain https", () => {
    for (const url of ["", "thehindu.com", "http://www.thehindu.com/", "javascript:alert(1)"]) {
      expect(messages({ ...values, url })).toEqual(["Enter a full link that starts with https://"]);
    }
  });

  it("needs a title and keeps text within the server's limits", () => {
    expect(messages({ ...values, title: "  " })).toEqual(["Enter a title."]);
    expect(messages({ ...values, author: "x".repeat(121) })).toHaveLength(1);
    expect(messages({ ...values, description: "x".repeat(1001) })).toHaveLength(1);
  });
});
