import type { Metadata } from "next";

import { NewQuestionScreen } from "@/features/admin/question-bank/question-detail";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Add a question" };

/** Open to admins and trainers. Whoever adds it, the question is saved as a draft. */
export default async function NewQuestionPage() {
  await requireStaff();
  return <NewQuestionScreen />;
}
