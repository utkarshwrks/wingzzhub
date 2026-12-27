/** "2026-12-21" plus a number of days, as the same kind of text. */
export function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface Picked {
  id: string;
  label: string;
  note?: string;
  is_published: boolean;
}

export const BOARD_LIMITS = {
  topics: { min: 1, max: 5, one: "GD topic" },
  sets: { min: 1, max: 5, one: "reading set" },
  words: { min: 10, max: 30, one: "word" },
} as const;

/** Why a board cannot be published yet, checked before asking the API. Null when it can. */
export function boardProblem(picked: {
  topics: readonly Picked[];
  sets: readonly Picked[];
  words: readonly Picked[];
}): string | null {
  for (const part of ["topics", "sets", "words"] as const) {
    const { min, max, one } = BOARD_LIMITS[part];
    const count = picked[part].length;
    if (count < min || count > max) return `A board needs ${min} to ${max} ${one}s.`;
    const draft = picked[part].find((item) => !item.is_published);
    if (draft) return `"${draft.label}" is a draft. Publish it first, or take it off the board.`;
  }
  return null;
}

export function sameIds(a: readonly Picked[], b: readonly { id: string }[]): boolean {
  return a.length === b.length && a.every((item, index) => item.id === b[index]!.id);
}
