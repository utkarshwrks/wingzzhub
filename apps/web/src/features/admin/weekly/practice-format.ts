import type { components } from "@/lib/api/schema";

type Question = components["schemas"]["StaffPracticeQuestion"];
export type PracticeKind = components["schemas"]["StaffPracticeSet"]["kind"];
export type PracticeTrack = components["schemas"]["StaffPracticeSet"]["track"];

export const KIND_LABEL: Record<PracticeKind, string> = {
  rc: "Reading comprehension",
  parajumble: "Parajumbles",
};
export const TRACK_LABEL: Record<PracticeTrack, string> = {
  general: "General (notice board)",
  cat: "CAT corner",
};
export const QUESTION_RANGE: Record<PracticeKind, [number, number]> = {
  rc: [3, 8],
  parajumble: [5, 20],
};

export const PASTE_HELP: Record<PracticeKind, string> = {
  rc: [
    "Q: What does the author suggest?",
    "A) First option",
    "B) Second option",
    "C) Third option",
    "D) Fourth option",
    "Answer: B",
    "Explanation: Why B is right (optional)",
  ].join("\n"),
  parajumble: [
    "1. The first sentence, in the correct order.",
    "2. The second sentence.",
    "3. The third sentence.",
    "4. The fourth sentence.",
    "Explanation: Why this order (optional)",
  ].join("\n"),
};

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * A set's questions as the text the paste box reads, so they can be edited
 * in place and saved back. Blocks are separated by a blank line.
 */
export function questionsAsText(kind: PracticeKind, questions: readonly Question[]): string {
  return questions
    .map((question) => {
      const explanation = question.explanation
        ? [`Explanation: ${oneLine(question.explanation)}`]
        : [];
      if (kind === "rc") {
        return [
          `Q: ${oneLine(question.prompt)}`,
          ...question.options.map((option, index) => `${"ABCD"[index]}) ${oneLine(option)}`),
          `Answer: ${"ABCD"[question.correct_index ?? 0]}`,
          ...explanation,
        ].join("\n");
      }
      return [
        ...(question.sentences ?? []).map(
          (sentence, index) => `${index + 1}. ${oneLine(sentence)}`,
        ),
        ...explanation,
      ].join("\n");
    })
    .join("\n\n");
}

/** "12 attempts by 9 students · average 64%". */
export function statsLine(set: {
  attempt_count: number;
  students_attempted: number;
  average_percent?: number | null;
}): string {
  if (set.attempt_count === 0) return "No attempts yet";
  const attempts = `${set.attempt_count} ${set.attempt_count === 1 ? "attempt" : "attempts"}`;
  const students = `${set.students_attempted} ${set.students_attempted === 1 ? "student" : "students"}`;
  const average =
    set.average_percent === null || set.average_percent === undefined
      ? ""
      : ` · average ${set.average_percent}%`;
  return `${attempts} by ${students}${average}`;
}
