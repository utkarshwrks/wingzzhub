import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { WordsScreen } from "@/features/admin/weekly/words-screen";

export const metadata: Metadata = { title: "Word bank" };

export default async function Page() {
  const me = await requireStaff();
  return <WordsScreen canDelete={me.role === "admin"} />;
}
