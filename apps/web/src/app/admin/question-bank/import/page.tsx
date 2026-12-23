import type { Metadata } from "next";

import { ImportScreen } from "@/features/admin/question-bank/import-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Import the question bank" };

/** Admins only: a trainer who types this address gets the ordinary "not found" page. */
export default async function ImportQuestionBankPage() {
  await requireAdmin();
  return <ImportScreen />;
}
