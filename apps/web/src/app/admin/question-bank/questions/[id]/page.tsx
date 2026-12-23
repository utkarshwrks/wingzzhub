import type { Metadata } from "next";

import { LoadProblem } from "@/components/ui/state";
import { UUID_PATTERN } from "@/features/admin/format";
import { DeleteQuestionControl } from "@/features/admin/question-bank/admin-only/delete-controls";
import { BackToBank } from "@/features/admin/question-bank/back-link";
import { QuestionDetailScreen } from "@/features/admin/question-bank/question-detail";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Question" };

/** Open to admins and trainers. Only an admin is given the delete button. */
export default async function StaffQuestionPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireStaff();
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return <LoadProblem kind="not_found" what="question" action={<BackToBank tab="questions" />} />;
  }
  // Decided here, on the server: a trainer's page is sent without the control.
  return (
    <QuestionDetailScreen
      id={id}
      adminActions={me.role === "admin" ? <DeleteQuestionControl id={id} /> : null}
    />
  );
}
