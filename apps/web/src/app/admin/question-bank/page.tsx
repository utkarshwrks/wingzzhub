import type { Metadata } from "next";

import { BankScreen } from "@/features/admin/question-bank/bank-screen";
import { BANK_TABS } from "@/features/admin/question-bank/data";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Question bank" };

/** Open to admins and trainers. Only an admin is shown the import link. */
export default async function QuestionBankAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const me = await requireStaff();
  const { tab: asked } = await searchParams;
  const tab = BANK_TABS.find((candidate) => candidate === asked) ?? "questions";
  return <BankScreen tab={tab} isAdmin={me.role === "admin"} />;
}
