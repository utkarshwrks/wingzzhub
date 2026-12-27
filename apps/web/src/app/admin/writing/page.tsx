import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { WritingScreen } from "@/features/admin/weekly/writing-screen";

export const metadata: Metadata = { title: "Writing prompts" };

export default async function Page() {
  const me = await requireStaff();
  return <WritingScreen canDelete={me.role === "admin"} />;
}
