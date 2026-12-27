import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { GdTopicsScreen } from "@/features/admin/weekly/gd-topics-screen";

export const metadata: Metadata = { title: "GD topics" };

export default async function Page() {
  const me = await requireStaff();
  return <GdTopicsScreen canDelete={me.role === "admin"} />;
}
