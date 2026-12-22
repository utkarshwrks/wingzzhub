"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { Field, Select } from "@/components/ui/field";

export interface PickerQuiz {
  id: string;
  label: string;
}

/** Chooses which quiz's ranking to show. The choice lives in the address. */
export function QuizPicker({ quizzes, selected }: { quizzes: PickerQuiz[]; selected: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Field id="leaderboard-quiz" label="Quiz" className="max-w-md">
      <Select
        id="leaderboard-quiz"
        value={selected}
        aria-busy={pending || undefined}
        onChange={(event) => {
          const id = event.target.value;
          startTransition(() => router.push(`/leaderboard?quiz=${encodeURIComponent(id)}`));
        }}
      >
        {quizzes.map((quiz) => (
          <option key={quiz.id} value={quiz.id}>
            {quiz.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}
