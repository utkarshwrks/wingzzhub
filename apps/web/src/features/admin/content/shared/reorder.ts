/** Pure list-order helpers. Every reorder screen sends the complete id list they produce. */
export type Direction = "up" | "down";

/** The ids with `id` moved one place. Null when it cannot move (at the edge, or not in the list). */
export function moveId(ids: readonly string[], id: string, direction: Direction): string[] | null {
  const from = ids.indexOf(id);
  if (from === -1) return null;
  return moveToIndex(ids, id, direction === "up" ? from - 1 : from + 1);
}

/** The ids with `id` placed at `index`. Null when nothing would change or the index is outside the list. */
export function moveToIndex(ids: readonly string[], id: string, index: number): string[] | null {
  const from = ids.indexOf(id);
  if (from === -1 || index < 0 || index >= ids.length || index === from) return null;
  const next = ids.filter((other) => other !== id);
  next.splice(index, 0, id);
  return next;
}

/** `items` in the order of `ids`. Items that are not listed keep their order, after the listed ones. */
export function sortByIds<T>(
  items: readonly T[],
  ids: readonly string[],
  getId: (item: T) => string,
): T[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  const listed = items.filter((item) => place.has(getId(item)));
  const rest = items.filter((item) => !place.has(getId(item)));
  listed.sort((a, b) => (place.get(getId(a)) ?? 0) - (place.get(getId(b)) ?? 0));
  return [...listed, ...rest];
}
