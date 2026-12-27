import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { NoticeBoardScreen } from "@/features/admin/weekly/notice-board-screen";

export const metadata: Metadata = { title: "Notice board" };

export default async function Page() {
  const me = await requireStaff();
  return <NoticeBoardScreen canDelete={me.role === "admin"} />;
}
